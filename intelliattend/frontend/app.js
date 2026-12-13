/* IntelliAttend frontend: plain JavaScript, no framework, no build step. */
"use strict";

const API = "/api";
const state = {
  token: localStorage.getItem("ia_token"),
  user: JSON.parse(localStorage.getItem("ia_user") || "null"),
  theme: localStorage.getItem("ia_theme") || "light",
  notifications: JSON.parse(localStorage.getItem("ia_notifications") || "[]"),
};
const $ = (sel, el = document) => el.querySelector(sel);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g,
  (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------------------------------------ helpers */
async function api(method, path, { json, form } = {}) {
  const opts = { method, headers: {} };
  if (state.token) opts.headers.Authorization = "Bearer " + state.token;
  if (json) { opts.headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(json); }
  if (form) opts.body = form;
  let res;
  try { res = await fetch(API + path, opts); }
  catch { throw new Error("Cannot reach the server."); }
  let body;
  try { body = await res.json(); } catch { body = { error: "Unexpected server response." }; }
  if (res.status === 401 && state.token && /expired|Invalid or missing token/i.test(body.error || "")) {
    logout();
  }
  if (!res.ok) throw new Error(body.error || "Request failed.");
  return body;
}

let toastTimer;
function recordNotification(msg, type = "ok") {
  if (!state.user || !msg) return;
  state.notifications.unshift({ id: Date.now() + Math.random(), message: String(msg), type,
    time: new Date().toLocaleString(), read: false });
  state.notifications = state.notifications.slice(0, 30);
  try { localStorage.setItem("ia_notifications", JSON.stringify(state.notifications)); } catch { /* storage may be disabled */ }
  const count = $("#notification-count");
  if (count) { const unread = state.notifications.filter(n => !n.read).length; count.textContent = unread > 9 ? "9+" : String(unread); count.hidden = unread === 0; }
}
function renderNotifications() {
  const panel = $("#notification-panel");
  if (!panel) return;
  const items = state.notifications.slice(0, 8);
  panel.innerHTML = `<div class="notification-head"><strong>Recent activity</strong><button class="link" id="clear-notifications" type="button">Clear</button></div>` +
    (items.length ? items.map(n => `<div class="notification-item ${n.read ? "read" : "unread"}"><span class="notification-dot ${esc(n.type)}"></span><div><p>${esc(n.message)}</p><small>${esc(n.time)}</small></div></div>`).join("") : `<p class="muted notification-empty">You're all caught up.</p>`);
  const clear = $("#clear-notifications", panel);
  if (clear) clear.onclick = () => { state.notifications = []; localStorage.setItem("ia_notifications", "[]"); renderNotifications(); const count = $("#notification-count"); if (count) count.hidden = true; };
}
function toast(msg, type = "ok") {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg; t.className = "toast " + type; t.hidden = false;
  t.setAttribute("role", type === "err" ? "alert" : "status");
  recordNotification(msg, type);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4500);
}
// Run an async action and show success/error toast.
async function act(fn, okMsg) {
  try { const r = await fn(); toast(okMsg ? okMsg(r) : (r?.message || "Done.")); return r; }
  catch (e) { toast(e.message, "err"); return null; }
}

function applyTheme() {
  document.documentElement.dataset.theme = state.theme;
  localStorage.setItem("ia_theme", state.theme);
}
applyTheme();

function logout() {
  localStorage.removeItem("ia_token"); localStorage.removeItem("ia_user");
  state.token = null; state.user = null;
  cleanup(); render();
}

/* ------------------------------------------------- camera + microphone */
const streams = new Set();
const timers = new Set();
function cleanup() {
  streams.forEach((s) => s.getTracks().forEach((t) => t.stop())); streams.clear();
  timers.forEach(clearInterval); timers.clear();
}

async function openCamera(box, facing = "user") {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: facing }, audio: false });
    streams.add(stream);
    const v = $("video", box);
    v.srcObject = stream; await v.play();
    box.hidden = false;
    box.classList.toggle("rear", facing !== "user");
    return v;
  } catch {
    toast("Camera unavailable. Allow camera access (needs https or localhost).", "err");
    return null;
  }
}
function snapshot(video) {
  const c = document.createElement("canvas");
  c.width = video.videoWidth; c.height = video.videoHeight;
  c.getContext("2d").drawImage(video, 0, 0);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.92));
}
const camHTML = (id) => `<div class="cam" id="${id}" hidden><video playsinline muted></video></div>`;

// Record from the microphone and return a 16 kHz-friendly mono WAV blob.
async function recordWav(ms = 3000) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone access is not supported in this browser.");
  let stream, ctx;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!window.MediaRecorder) throw new Error("Audio recording is not supported in this browser.");
    const rec = new MediaRecorder(stream);
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    const stopped = new Promise((resolve, reject) => { rec.onstop = resolve; rec.onerror = () => reject(new Error("Audio recording failed.")); });
    rec.start(); await sleep(ms); if (rec.state !== "inactive") rec.stop(); await stopped;
    if (!chunks.length) throw new Error("No audio was captured. Please try again in a quiet place.");
    const buf = await new Blob(chunks).arrayBuffer();
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    const audio = await ctx.decodeAudioData(buf);
    return encodeWav(audio.getChannelData(0), audio.sampleRate);
  } finally {
    if (stream) stream.getTracks().forEach((track) => track.stop());
    if (ctx && ctx.state !== "closed") await ctx.close().catch(() => {});
  }
}
function encodeWav(samples, sr) {
  const buf = new ArrayBuffer(44 + samples.length * 2), v = new DataView(buf);
  const w = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); w(8, "WAVEfmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * 2, true); v.setUint16(32, 2, true);
  v.setUint16(34, 16, true); w(36, "data"); v.setUint32(40, samples.length * 2, true);
  samples.forEach((s, i) => v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, s)) * 0x7fff, true));
  return new Blob([buf], { type: "audio/wav" });
}
async function recordWithCountdown(btn, label, ms = 3000) {
  const orig = btn.textContent; btn.disabled = true; btn.textContent = "Recording... speak now";
  try { return await recordWav(ms); }
  catch (e) { toast(e?.message || "Microphone unavailable or recording failed.", "err"); return null; }
  finally { btn.disabled = false; btn.textContent = orig; }
}

/* ------------------------------------------------------------ UI bits */
const badge = (t) => `<span class="badge ${esc(t)}">${esc(t)}</span>`;
const metric = (v, l) => `<div class="card metric"><div class="v">${v}</div><div class="l">${l}</div></div>`;
const bars = (items) => items.length
  ? `<div class="bars">${items.map((i) =>
      `<div class="bar" style="height:${Math.max(2, i.pct)}%" title="${esc(i.label)}"><span>${i.pct}%</span></div>`).join("")}</div>`
  : "";
const table = (cols, rows) => `<div class="table-wrap"><table><thead><tr>${
  cols.map((c) => `<th>${esc(c.h)}</th>`).join("")}</tr></thead><tbody>${
  rows.map((r) => `<tr>${cols.map((c) => `<td>${c.f ? c.f(r) : esc(r[c.k])}</td>`).join("")}</tr>`).join("")
  || `<tr><td colspan="${cols.length}" class="muted">No data yet.</td></tr>`}</tbody></table></div>`;

function portal(tabs, initialIndex = 0) {
  cleanup();
  $("#app").innerHTML = `<div class="${esc(state.user.role)}">
    <div class="topbar"><img class="top-logo" src="/assets/logo-horizontal.png" alt="IntelliAttend">
      <div class="topbar-actions"><span class="top-user">${esc(state.user.name)} <span class="muted">(${esc(state.user.role)})</span></span>
      <div class="notification-wrap"><button class="secondary notification-toggle" id="notification-toggle" aria-label="Notifications" aria-expanded="false" aria-controls="notification-panel">Notifications <span id="notification-count" class="notification-count" hidden></span></button><div id="notification-panel" class="notification-panel" hidden></div></div>
      <button class="secondary" id="theme-toggle">${state.theme === "dark" ? "Light mode" : "Dark mode"}</button>
      <button class="secondary" id="logout">Logout</button></div></div>
    <div class="container"><div class="tabs">${tabs.map((t, i) =>
      `<button class="tab" data-i="${i}" style="margin:0">${t.label}</button>`).join("")}</div>
      <div id="tab-body"></div></div></div>`;
  $("#logout").onclick = logout;
  const notificationToggle = $("#notification-toggle");
  notificationToggle.onclick = () => {
    const panel = $("#notification-panel");
    panel.hidden = !panel.hidden;
    notificationToggle.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) {
      state.notifications = state.notifications.map(n => ({ ...n, read: true }));
      try { localStorage.setItem("ia_notifications", JSON.stringify(state.notifications)); } catch { /* ignore */ }
      renderNotifications();
      const count = $("#notification-count"); if (count) count.hidden = true;
    }
  };
  renderNotifications();
  const unreadCount = state.notifications.filter(n => !n.read).length;
  const notificationCount = $("#notification-count");
  if (notificationCount) { notificationCount.textContent = unreadCount > 9 ? "9+" : String(unreadCount); notificationCount.hidden = unreadCount === 0; }
  $("#theme-toggle").onclick = () => {
    state.theme = state.theme === "dark" ? "light" : "dark";
    applyTheme();
    $("#theme-toggle").textContent = state.theme === "dark" ? "Light mode" : "Dark mode";
  };
  const show = (i) => {
    cleanup();
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", +b.dataset.i === i));
    tabs[i].render($("#tab-body"));
  };
  document.querySelectorAll(".tab").forEach((b) => (b.onclick = () => show(+b.dataset.i)));
  show(Math.max(0, Math.min(initialIndex, tabs.length - 1)));
}

/* --------------------------------------------------------------- home */
const ICONS = {
  teacher: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M22 9 12 4 2 9l10 5 10-5z"/><path d="M6 11.5V16c3 2.6 9 2.6 12 0v-4.5"/></svg>`,
  student: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="7" r="3.2"/><path d="M4 20c0-3.3 3.6-5 8-5s8 1.7 8 5"/><path d="M4 20h16"/></svg>`,
};
const ARROW = `<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>`;

function portalCard(role, title, text) {
  const label = role === "teacher" ? "Teacher" : "Student";
  return `<div class="portal-card ${role}">
    <img src="/assets/${role}.jpg" alt="${title}">
    <div class="portal-icon">${ICONS[role]}</div>
    <h3>${title}</h3><p>${text}</p>
    <button class="portal-btn" data-role="${role}"><span>Enter ${label} Portal</span>${ARROW}</button>
  </div>`;
}

function homeView() {
  cleanup();
  $("#app").innerHTML = `
    <div class="home">
      <img class="home-logo" src="/assets/logo-horizontal.png" alt="IntelliAttend - AI Powered Attendance System">
      <h2>Choose your portal to continue</h2>
      <div class="portals">
        ${portalCard("teacher", "Teacher Portal", "Manage classes, take attendance, view reports and student insights.")}
        ${portalCard("student", "Student Portal", "View your attendance, join courses with a QR code and track your progress.")}
      </div>
    </div>`;
  document.querySelectorAll("[data-role]").forEach((b) => (b.onclick = () => authView(b.dataset.role)));
}

/* --------------------------------------------------------------- auth */
function authView(role) {
  cleanup();
  const label = role === "teacher" ? "Teacher" : "Student";
  $("#app").innerHTML = `
    <div class="auth-wrap ${role}">
      <a class="back" id="back">&larr; Back to home</a>
      <img class="auth-logo" src="/assets/logo-horizontal.png" alt="IntelliAttend">
      <div class="card" id="login-card">
        <h3>${label} login</h3>
        <form id="login-form">
          <label>Email</label><input type="email" name="email" required>
          <label>Password</label><input type="password" name="password" required>
          <button style="width:100%">Login</button>
        </form>
        <p class="muted">No account? <button class="link" id="to-reg">Register</button></p>
      </div>
      <div class="card" id="reg-card" hidden>
        <h3>Create ${label.toLowerCase()} account</h3>
        <form id="reg-form">
          <input type="hidden" name="role" value="${role}">
          <label>Full name</label><input name="name" required>
          <label>Email</label><input type="email" name="email" required>
          ${role === "student" ? `<label>Roll number</label><input name="roll_no" required>` : ""}
          <label>Password (min 6 characters)</label><input type="password" name="password" minlength="6" required>
          <label class="consent"><input type="checkbox" name="accepted_terms" required>
            <span>I have read the <a href="/privacy" target="_blank">Privacy Policy</a> and the
            <a href="/terms" target="_blank">Terms and Conditions</a>${role === "student"
              ? " and I consent to my face and voice data being processed as described in them" : ""}.</span></label>
          <button style="width:100%">Create account</button>
        </form>
        <p class="muted">Have an account? <button class="link" id="to-login">Login</button></p>
      </div>
    </div>`;
  const flip = (reg) => { $("#login-card").hidden = reg; $("#reg-card").hidden = !reg; };
  $("#back").onclick = homeView;
  $("#to-reg").onclick = () => flip(true);
  $("#to-login").onclick = () => flip(false);

  $("#login-form").onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    try {
      const r = await api("POST", "/auth/login", { json: d });
      if (r.user.role !== role) {
        const other = r.user.role === "teacher" ? "Teacher" : "Student";
        return toast(`This is a ${r.user.role} account. Please use the ${other} Portal.`, "err");
      }
      state.token = r.token; state.user = r.user; state.profileChecked = false;
      localStorage.setItem("ia_token", r.token); localStorage.setItem("ia_user", JSON.stringify(r.user));
      toast("Welcome back!");
      render();
    } catch (err) { toast(err.message, "err"); }
  };
  $("#reg-form").onsubmit = async (e) => {
    e.preventDefault();
    const d = Object.fromEntries(new FormData(e.target));
    d.accepted_terms = e.target.accepted_terms.checked;
    if (await act(() => api("POST", "/auth/register", { json: d }), () => "Registered. Please log in.")) flip(false);
  };
}

/* ------------------------------------------------------------ teacher */
function teacherView() {
  portal([
    { label: "Overview", render: teacherOverview },
    { label: "Courses & QR", render: teacherCourses },
    { label: "Take Attendance", render: teacherAttendance },
    { label: "Reports", render: teacherReports },
  ]);
}


async function teacherOverview(el) {
  el.innerHTML = `<section class="student-welcome"><div><p class="eyebrow">TEACHER OVERVIEW</p><h2>Welcome back, ${esc(state.user.name.split(" ")[0])}</h2><p>Review your classes, attendance requests, and course performance.</p></div><div class="welcome-mark" aria-hidden="true">IA</div></section><div class="grid" id="teacher-overview-metrics">${metric("…", "Courses")}${metric("…", "Enrolled students")}${metric("…", "Class average")}${metric("…", "At-risk students")}</div><div class="card"><div class="section-heading"><div><p class="eyebrow">YOUR CLASSES</p><h3>Course performance</h3></div><button id="overview-refresh" class="secondary">Refresh</button></div><div id="teacher-overview-courses"><p class="muted">Loading course insights…</p></div></div>`;
  const load = async () => {
    const mount = $("#teacher-overview-courses", el);
    try {
      const courses = await api("GET", "/courses");
      const reports = await Promise.all(courses.map(async c => {
        try { return { course: c, report: await api("GET", `/analytics/course/${c.id}`) }; }
        catch { return { course: c, report: null }; }
      }));
      const students = reports.reduce((n, x) => n + (x.report?.students?.length || 0), 0);
      const totalPct = reports.filter(x => x.report && x.report.students.length).map(x => x.report.class_average);
      const avg = totalPct.length ? Math.round(totalPct.reduce((a,b) => a+b, 0) / totalPct.length) : 0;
      const risk = reports.reduce((n, x) => n + (x.report?.at_risk_count || 0), 0);
      $("#teacher-overview-metrics", el).innerHTML = `${metric(courses.length, "Courses")}${metric(students, "Enrolled student records")}${metric(totalPct.length ? `${avg}%` : "—", "Mean course average")}${metric(risk, "At-risk student records")}`;
      mount.innerHTML = reports.length ? reports.map(({course, report}) => `<div class="overview-course"><div class="overview-course-main"><div class="course-avatar">${esc((course.code || "C").slice(0,2).toUpperCase())}</div><div><strong>${esc(course.code)} · ${esc(course.name)}</strong><p class="muted">${course.students || report?.students?.length || 0} enrolled · ${course.active_session_id ? "Session in progress" : "No live session"}</p></div></div><div class="overview-course-stat"><strong>${report ? `${report.class_average}%` : "—"}</strong><small>class average</small></div><div class="overview-course-stat"><strong>${report ? report.at_risk_count : "—"}</strong><small>at risk</small></div><button class="secondary overview-report" data-course="${course.id}">View report</button></div>`).join("") : `<div class="empty-state"><h3>No courses yet</h3><p>Create your first course to start managing attendance.</p></div>`;
      mount.querySelectorAll(".overview-report").forEach(btn => btn.onclick = () => { document.querySelectorAll(".tab")[3]?.click(); const select = $("#rep-sel"); if (select) { select.value = btn.dataset.course; select.dispatchEvent(new Event("change")); } });
    } catch (e) { mount.innerHTML = `<div class="alert warn">${esc(e.message)}</div>`; }
  };
  $("#overview-refresh", el).onclick = load;
  await load();
}

async function teacherCourses(el) {
  el.innerHTML = `
    <div class="card"><h3>New course</h3>
      <form id="course-form" class="row">
        <input name="name" placeholder="Course name" required>
        <input name="code" placeholder="Course code" required>
        <button class="auto">Create</button>
      </form></div>
    <div id="course-list"></div>`;
  $("#course-form").onsubmit = async (e) => {
    e.preventDefault();
    if (await act(() => api("POST", "/courses", { json: Object.fromEntries(new FormData(e.target)) }),
      () => "Course created.")) teacherCourses(el);
  };
  try {
    const courses = await api("GET", "/courses");
    const qrs = await Promise.all(courses.map((c) => api("GET", `/courses/${c.id}/qr`)));
    $("#course-list").innerHTML = courses.length ? courses.map((c, i) => `
      <div class="card row qr">
        <img alt="QR" src="data:image/png;base64,${qrs[i].qr_png_base64}">
        <div><h3>${esc(c.code)} - ${esc(c.name)}</h3>
          <p>Join code: <span class="code">${esc(qrs[i].join_code)}</span></p>
          <p class="muted">${c.students} student(s) enrolled. Students scan this QR or type the code.</p></div>
      </div>`).join("") : `<p class="muted">No courses yet. Create your first one above.</p>`;
  } catch (e) { toast(e.message, "err"); }
}

async function teacherAttendance(el) {
  let courses;
  try { courses = await api("GET", "/courses"); } catch (e) { return toast(e.message, "err"); }
  if (!courses.length) { el.innerHTML = `<p class="muted">Create a course first.</p>`; return; }
  el.innerHTML = `
    <div class="card"><label>Course</label>
      <select id="course-sel">${courses.map((c) =>
        `<option value="${c.id}">${esc(c.code)} - ${esc(c.name)}</option>`).join("")}</select></div>
    <div id="session-area"></div>`;
  const load = () => sessionArea(courses.find((c) => c.id == $("#course-sel").value), el, courses);
  $("#course-sel").onchange = () => { cleanup(); load(); };
  load();
}

async function sessionArea(course, el, courses) {
  const area = $("#session-area");
  // refresh the course (its active session may have changed)
  course = (await api("GET", "/courses")).find((c) => c.id === course.id);
  const sid = course.active_session_id;
  if (!sid) {
    area.innerHTML = `<div class="card"><p>No live session for this course.</p>
      <button id="start">Start attendance session</button></div>`;
    $("#start").onclick = async () => {
      if (await act(() => api("POST", "/sessions/start", { json: { course_id: course.id } }),
        () => "Session started.")) sessionArea(course, el, courses);
    };
    return;
  }
  area.innerHTML = `
    <div class="alert info">Session #${sid} is live. Students can check in from their portal.</div>
    <div class="card"><h3>Scan the classroom (optional)</h3>
      <p class="muted">Capture or upload a classroom group photo. Face matches are suggestions only; review and approve each student before attendance is confirmed.</p>
      ${camHTML("scan-cam")}
      <div id="scan-candidates"></div>
      <div class="row auto">
        <button id="cam-open" class="secondary">Open camera</button>
        <button id="cam-snap" hidden>Capture and recognise</button>
        <input type="file" id="scan-file" accept="image/*" style="max-width:260px">
      </div></div>
    <div class="card"><div class="row auto" style="justify-content:space-between">
      <h3>Live attendance</h3>
      <span><button class="secondary" id="refresh">Refresh</button>
      <button class="danger" id="end">End session</button></span></div>
      <div class="attendance-tools row"><input id="live-search" type="search" placeholder="Search student or roll number" aria-label="Search attendance records"><select id="live-status" aria-label="Filter by attendance status"><option value="all">All statuses</option><option value="requested">Awaiting review</option><option value="present">Present</option><option value="absent">Absent</option><option value="pending">No record yet</option><option value="rejected">Rejected request</option></select><button class="secondary" id="export-live" type="button">Export CSV</button></div>
      <div id="live"></div></div>`;

  const scan = async (blob) => {
    const fd = new FormData(); fd.append("session_id", sid); fd.append("image", blob, "class.jpg");
    const result = await act(() => api("POST", "/attendance/scan", { form: fd }),
      (r) => `Found ${r.recognised} possible match(es). Please review before approving.`);
    if (!result) return;
    const target = $("#scan-candidates");
    target.innerHTML = `<div class="review-panel"><h3>Review classroom matches</h3>
      <p class="muted">Face matching can be wrong. Confirm each student against the classroom before approving.</p>
      ${result.candidates.length ? result.candidates.map((c) => `
        <div class="review-row">
          <div><strong>${esc(c.student)}</strong><div class="muted">${esc(c.roll_no || "No roll number")} · Match ${Math.round(c.confidence * 100)}% · ${esc(c.status)}</div></div>
          ${c.status === "present" ? `<span class="badge present">Approved</span>` :
            `<button class="approve-match" data-student="${c.student_id}" data-confidence="${c.confidence}">Approve present</button>`}
        </div>`).join("") : `<p class="muted">No faces matched registered students. Try a clearer photo with faces visible.</p>`}
    </div>`;
    target.querySelectorAll(".approve-match").forEach((btn) => {
      btn.onclick = async () => {
        btn.disabled = true;
        const ok = await act(() => api("POST", `/sessions/${sid}/attendance/${btn.dataset.student}/approve`,
          { json: { confidence: Number(btn.dataset.confidence) } }));
        if (ok) { scanCandidatesMarkApproved(btn); liveTable(); }
        else btn.disabled = false;
      };
    });
    liveTable();
  };
  function scanCandidatesMarkApproved(btn) {
    const row = btn.closest(".review-row");
    if (row) {
      const badgeEl = document.createElement("span");
      badgeEl.className = "badge present";
      badgeEl.textContent = "Approved";
      btn.replaceWith(badgeEl);
    }
  }
  const liveTable = async () => {
    try {
      const d = await api("GET", `/sessions/${sid}/attendance`);
      const search = ($("#live-search")?.value || "").trim().toLowerCase();
      const statusFilter = $("#live-status")?.value || "all";
      const filteredRecords = d.records.filter(r => (!search || `${r.student || ""} ${r.roll_no || ""}`.toLowerCase().includes(search)) && (statusFilter === "all" || (statusFilter === "rejected" ? r.method === "teacher_rejected" : r.status === statusFilter)));
      $("#live").innerHTML = `<p class="muted" aria-live="polite">Showing ${filteredRecords.length} of ${d.records.length} attendance records.</p>` + table([
        { h: "Student", k: "student" }, { h: "Roll", k: "roll_no" },
        { h: "Status", f: (r) => badge(r.status) },
        { h: "Confidence", f: (r) => (r.confidence != null ? r.confidence.toFixed(2) : "-") },
        { h: "Method", k: "method" }, { h: "Time", k: "time" },
        { h: "Teacher review", f: (r) => r.status === "requested"
          ? `<button class="approve-request" data-student="${r.student_id}">Approve</button>
             <button class="danger reject-request" data-student="${r.student_id}">Reject</button>`
          : (r.status === "present" ? `<span class="muted">Confirmed</span>` : `<span class="muted">-</span>`) }
      ], filteredRecords);
      $("#live").querySelectorAll(".approve-request").forEach((btn) => {
        btn.onclick = async () => {
          btn.disabled = true;
          const result = await act(() => api("POST", `/sessions/${sid}/attendance/${btn.dataset.student}/approve`));
          if (result) liveTable(); else btn.disabled = false;
        };
      });
      $("#live").querySelectorAll(".reject-request").forEach((btn) => {
        btn.onclick = async () => {
          if (!confirm("Reject this attendance request?")) return;
          btn.disabled = true;
          const result = await act(() => api("POST", `/sessions/${sid}/attendance/${btn.dataset.student}/reject`));
          if (result) liveTable(); else btn.disabled = false;
        };
      });
    } catch (e) { toast(e.message, "err"); }
  };
  let video;
  $("#cam-open").onclick = async () => {
    video = await openCamera($("#scan-cam"), "environment");
    if (video) { $("#cam-snap").hidden = false; }
  };
  $("#cam-snap").onclick = async () => scan(await snapshot(video));
  $("#scan-file").onchange = (e) => e.target.files[0] && scan(e.target.files[0]);
  $("#refresh").onclick = liveTable;
  $("#live-search").oninput = liveTable;
  $("#live-status").onchange = liveTable;
  $("#export-live").onclick = async () => {
    try {
      const d = await api("GET", `/sessions/${sid}/attendance`);
      const search = ($("#live-search")?.value || "").trim().toLowerCase();
      const statusFilter = $("#live-status")?.value || "all";
      const rows = d.records.filter(r => (!search || `${r.student || ""} ${r.roll_no || ""}`.toLowerCase().includes(search)) && (statusFilter === "all" || (statusFilter === "rejected" ? r.method === "teacher_rejected" : r.status === statusFilter)));
      downloadCSV(`session-${sid}-attendance.csv`, [["Student","Roll number","Status","Method","Time","Confidence"], ...rows.map(r => [r.student, r.roll_no || "", r.status, r.method || "", r.time || "", r.confidence ?? ""])]);
      toast("Attendance CSV exported.");
    } catch (e) { toast(e.message, "err"); }
  };
  $("#end").onclick = async () => {
    if (!confirm("End the session? All pending attendance requests must be reviewed first. Students without a record will be marked absent.")) return;
    if (await act(() => api("POST", `/sessions/${sid}/end`),
      (r) => `Session ended. ${r.marked_absent} student(s) marked absent.`)) { cleanup(); sessionArea(course, el, courses); }
  };
  liveTable();
  timers.add(setInterval(liveTable, 5000));
}

function downloadCSV(filename, rows) {
  const csv = rows.map(row => row.map(value => `"${String(value ?? "").replace(/"/g, '""')}"`).join(",")).join("\r\n");
  const blob = new Blob(["\ufeff", csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a"); a.href = url; a.download = filename; a.style.display = "none";
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function teacherReports(el) {
  let courses;
  try { courses = await api("GET", "/courses"); } catch (e) { return toast(e.message, "err"); }
  if (!courses.length) { el.innerHTML = `<p class="muted">No courses yet.</p>`; return; }
  el.innerHTML = `<div class="card"><label>Course</label>
    <select id="rep-sel">${courses.map((c) =>
      `<option value="${c.id}">${esc(c.code)} - ${esc(c.name)}</option>`).join("")}</select></div>
    <div id="report"></div>`;
  const load = async () => {
    try {
      const r = await api("GET", `/analytics/course/${$("#rep-sel").value}`);
      $("#report").innerHTML = `
        <div class="grid">${metric(r.class_average + "%", "Class average")}
          ${metric(r.students.length, "Students")}${metric(r.at_risk_count, "High risk")}</div>
        <div class="card"><div class="row auto" style="justify-content:space-between">
          <h3>Student attendance</h3><button class="secondary" id="csv">Download CSV</button></div>
          <div class="attendance-tools row"><input id="report-search" type="search" placeholder="Search student or roll number" aria-label="Search students in report"><select id="report-risk" aria-label="Filter attendance risk"><option value="all">All risk levels</option><option value="High">High risk</option><option value="Medium">Medium risk</option><option value="Low">Low risk</option></select></div>
          <div id="report-student-table"></div></div>
        ${r.anomalies.length ? `<div class="card"><h3>Flagged for review</h3>
          <p class="muted">Present records with low recognition confidence.</p>${table([
            { h: "Student", k: "student" }, { h: "Session", k: "session_id" },
            { h: "Confidence", k: "confidence" }, { h: "Note", k: "note" }], r.anomalies)}</div>` : ""}`;
      const renderStudentRows = () => {
        const query = ($("#report-search")?.value || "").trim().toLowerCase();
        const risk = $("#report-risk")?.value || "all";
        const rows = r.students.filter(student => (!query || `${student.name || ""} ${student.roll_no || ""}`.toLowerCase().includes(query)) && (risk === "all" || student.risk === risk));
        $("#report-student-table").innerHTML = `<p class="muted" aria-live="polite">Showing ${rows.length} of ${r.students.length} students.</p>` + table([
          { h: "Student", f: (student) => `<button class="link student-detail" data-student="${student.student_id}" style="margin:0">${esc(student.name)}</button>` }, { h: "Roll", k: "roll_no" },
          { h: "Present", f: (student) => `${student.present} / ${student.total}` },
          { h: "Attendance", f: (student) => `${student.percentage}% <div class="hbar"><div style="width:${Math.max(0, Math.min(100, student.percentage))}%"></div></div>` },
          { h: "Risk", f: (student) => badge(student.risk) }, { h: "Trend", k: "trend" }], rows);
        document.querySelectorAll(".student-detail").forEach(button => button.onclick = () => teacherStudentDetail(Number(button.dataset.student), Number($("#rep-sel").value)));
      };
      $("#report-search").oninput = renderStudentRows;
      $("#report-risk").onchange = renderStudentRows;
      $("#csv").onclick = () => {
        const query = ($("#report-search")?.value || "").trim().toLowerCase();
        const risk = $("#report-risk")?.value || "all";
        const rows = r.students.filter(student => (!query || `${student.name || ""} ${student.roll_no || ""}`.toLowerCase().includes(query)) && (risk === "all" || student.risk === risk));
        downloadCSV(`attendance-report-course-${$("#rep-sel").value}.csv`, [["Name", "Roll", "Present", "Total", "Percentage", "Risk", "Trend"],
          ...rows.map(student => [student.name, student.roll_no || "", student.present, student.total, student.percentage, student.risk, student.trend])]);
        toast("Report CSV exported.");
      };
      renderStudentRows();
    } catch (e) { toast(e.message, "err"); }
  };
  $("#rep-sel").onchange = load; load();
}

/* ------------------------------------------------------------ student */
function studentView() {
  portal([
    { label: "My Dashboard", render: studentDashboard },
    { label: "My Profile", render: studentProfile },
    { label: "Mark Attendance", render: studentMark },
    { label: "Join Course", render: studentJoin },
    { label: "Register Face/Voice", render: studentBiometrics },
  ], state.user.profile_complete === false ? 1 : 0);
}

async function secureImage(path, img) {
  if (!path || !img) return;
  try {
    const response = await fetch(path, { headers: { Authorization: "Bearer " + state.token } });
    if (!response.ok) return;
    const blob = await response.blob();
    img.src = URL.createObjectURL(blob);
  } catch { /* profile remains usable if photo cannot load */ }
}

async function wireCertificateLinks(root = document) {
  root.querySelectorAll("[data-certificate]").forEach((button) => {
    button.onclick = async () => {
      try {
        const response = await fetch(`/api/profile/certificates/${button.dataset.certificate}`, {
          headers: { Authorization: "Bearer " + state.token }
        });
        if (!response.ok) throw new Error("Could not open certificate.");
        const url = URL.createObjectURL(await response.blob());
        window.open(url, "_blank", "noopener");
      } catch (e) { toast(e.message, "err"); }
    };
  });
}

async function studentProfile(el) {
  let data;
  try { data = await api("GET", "/student/profile"); }
  catch (e) { el.innerHTML = `<div class="card"><p>${esc(e.message)}</p></div>`; return; }
  const p = data.profile || {};
  const photo = p.photo_url ? `<img id="profile-photo-preview" class="profile-photo" alt="Student profile photo">` :
    `<div class="profile-photo profile-placeholder" id="profile-photo-placeholder">${esc((data.student.name || "S").slice(0,1).toUpperCase())}</div>`;
  el.innerHTML = `
    ${!data.profile_complete ? `<div class="alert info"><strong>Complete your profile.</strong> Add your academic and contact information so your authorized teachers can view it.</div>` : ""}
    <div class="profile-header card"><div class="profile-avatar-wrap">${photo}</div><div><p class="eyebrow">STUDENT PROFILE</p><h2>${esc(data.student.name)}</h2><p class="muted">${esc(data.student.email)} · Roll number: ${esc(data.student.roll_no || "Not set")}</p><p class="muted">Your profile changes are saved to your account.</p></div></div>
    <div class="card"><h3>Personal and academic information</h3>
      <form id="profile-form" enctype="multipart/form-data">
        <div class="profile-form-grid">
          <div><label>Full name (read-only)</label><input value="${esc(data.student.name)}" disabled></div>
          <div><label>Roll number (read-only)</label><input value="${esc(data.student.roll_no || "")}" disabled></div>
          <div><label>Email (read-only)</label><input value="${esc(data.student.email)}" disabled></div>
          <div><label>Phone number</label><input name="phone" value="${esc(p.phone || "")}" placeholder="Contact number"></div>
          <div><label>Semester</label><input name="semester" value="${esc(p.semester || "")}" placeholder="e.g. 7th semester" required></div>
          <div><label>Batch / graduating year</label><input name="batch" value="${esc(p.batch || "")}" placeholder="e.g. 2023–2027" required></div>
          <div><label>Course / degree</label><input name="course_name" value="${esc(p.course_name || "")}" placeholder="e.g. B.Tech CSE" required></div>
          <div><label>Previous-semester average (%)</label><input type="number" name="previous_semester_average" min="0" max="100" step="0.01" value="${p.previous_semester_average ?? ""}" placeholder="e.g. 82.5" required></div>
          <div><label>Father's name</label><input name="father_name" value="${esc(p.father_name || "")}"></div>
          <div><label>Mother's name</label><input name="mother_name" value="${esc(p.mother_name || "")}"></div>
          <div class="profile-full"><label>Address</label><textarea name="address" rows="3" required>${esc(p.address || "")}</textarea></div>
          <div class="profile-full"><label>Profile photo (PNG, JPG or WEBP)</label><input type="file" name="photo" accept="image/png,image/jpeg,image/webp"></div>
        </div>
        <p class="muted">Roll number and enrollment are managed separately and cannot be changed here.</p>
        <button type="submit">Save Profile</button>
      </form>
    </div>
    <div class="card"><h3>Certificates and achievements</h3>
      <form id="certificate-form" class="certificate-form" enctype="multipart/form-data">
        <div><label>Certificate title</label><input name="title" placeholder="e.g. Machine Learning Certificate" required></div>
        <div><label>File (PDF or image, max 8 MB)</label><input type="file" name="certificate" accept=".pdf,.png,.jpg,.jpeg,.webp" required></div>
        <button type="submit">Upload Certificate</button>
      </form>
      <div id="certificate-list">${data.certificates.length ? data.certificates.map(c => `<div class="certificate-row"><div><strong>${esc(c.title)}</strong><p class="muted">${esc(c.filename)} · ${esc((c.uploaded_at || "").slice(0,10))}</p></div><div class="row auto"><button type="button" class="secondary" data-certificate="${c.id}">View</button><button type="button" class="danger delete-certificate" data-id="${c.id}">Delete</button></div></div>`).join("") : `<p class="muted">No certificates uploaded yet.</p>`}</div>
    </div>
    <div class="card"><h3>Attendance history</h3>
      ${table([{h:"Date",f:r=>esc((r.date||"").replace("T"," ").slice(0,16))},{h:"Course",f:r=>`${esc(r.course_code)} · ${esc(r.course)}`},{h:"Status",f:r=>badge(r.status)},{h:"Method",k:"method"}], data.attendance_history || [])}
    </div>`;
  if (p.photo_url) secureImage(p.photo_url, $("#profile-photo-preview", el));
  $("#profile-form", el).onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const saved = await act(() => api("PUT", "/student/profile", { form: fd }), () => "Profile saved successfully.");
    if (saved) {
      state.user.profile_complete = saved.profile_complete;
      localStorage.setItem("ia_user", JSON.stringify(state.user));
      studentProfile(el);
    }
  };
  $("#certificate-form", el).onsubmit = async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const saved = await act(() => api("POST", "/student/profile/certificates", { form: fd }), () => "Certificate uploaded.");
    if (saved) studentProfile(el);
  };
  el.querySelectorAll(".delete-certificate").forEach((b) => b.onclick = async () => {
    if (!confirm("Delete this certificate?")) return;
    if (await act(() => api("DELETE", `/student/profile/certificates/${b.dataset.id}`), () => "Certificate deleted.")) studentProfile(el);
  });
  await wireCertificateLinks(el);
}

async function teacherStudentDetail(studentId, courseId) {
  const el = $("#tab-body");
  try {
    const data = await api("GET", `/teacher/courses/${courseId}/students/${studentId}/profile`);
    const p = data.profile || {};
    el.innerHTML = `<div class="row auto" style="justify-content:space-between"><button class="secondary" id="back-to-reports">← Back to reports</button><span class="muted">${esc(data.course.code)} · ${esc(data.course.name)}</span></div>
      <div class="profile-header card"><div class="profile-avatar-wrap">${p.photo_url ? `<img id="teacher-profile-photo" class="profile-photo" alt="Student profile photo">` : `<div class="profile-photo profile-placeholder">${esc((data.student.name||"S").slice(0,1).toUpperCase())}</div>`}</div><div><p class="eyebrow">STUDENT DETAILS</p><h2>${esc(data.student.name)}</h2><p class="muted">Roll number: ${esc(data.student.roll_no || "Not set")} · ${esc(data.student.email)}</p><p class="muted">${data.profile_complete ? "Profile completed" : "Profile incomplete"}</p></div></div>
      <div class="grid"><div class="card"><h3>Academic records</h3><p><strong>Degree / course</strong><br>${esc(p.course_name || "Not provided")}</p><p><strong>Semester</strong><br>${esc(p.semester || "Not provided")}</p><p><strong>Batch</strong><br>${esc(p.batch || "Not provided")}</p><p><strong>Previous-semester average</strong><br>${p.previous_semester_average == null ? "Not provided" : `${esc(p.previous_semester_average)}%`}</p></div>
      <div class="card"><h3>Personal details</h3><p><strong>Phone</strong><br>${esc(p.phone || "Not provided")}</p><p><strong>Father</strong><br>${esc(p.father_name || "Not provided")}</p><p><strong>Mother</strong><br>${esc(p.mother_name || "Not provided")}</p><p><strong>Address</strong><br>${esc(p.address || "Not provided")}</p></div></div>
      <div class="card"><h3>Certificates</h3>${data.certificates.length ? data.certificates.map(c=>`<div class="certificate-row"><div><strong>${esc(c.title)}</strong><p class="muted">${esc(c.filename)}</p></div><button class="secondary" data-certificate="${c.id}">View certificate</button></div>`).join("") : `<p class="muted">No certificates provided.</p>`}</div>
      <div class="card"><h3>Attendance history for this course</h3>${table([{h:"Date",f:r=>esc((r.date||"").replace("T"," ").slice(0,16))},{h:"Status",f:r=>badge(r.status)},{h:"Method",k:"method"},{h:"Confidence",f:r=>r.confidence == null ? "—" : esc(Number(r.confidence).toFixed(2))}], data.attendance_history || [])}</div>
      <p class="muted">Teacher access is read-only. Student profile, roll number and attendance cannot be edited from this page.</p>`;
    $("#back-to-reports").onclick = () => teacherReports(el);
    if (p.photo_url) secureImage(p.photo_url, $("#teacher-profile-photo", el));
    await wireCertificateLinks(el);
  } catch (e) { toast(e.message, "err"); }
}

/* ------------------------------------------------ attendance calendar UI
   Calendar entries are derived from the attendance history returned by the API. */
function attendanceCalendar(records, mount, initialOffset = 0) {
  let monthOffset = initialOffset;
  let selectedDate = null;
  let courseFilter = "all";
  const dateKey = (value) => String(value || "").slice(0, 10);
  const dayRecords = (key) => records.filter((r) => dateKey(r.date) === key &&
    (courseFilter === "all" || String(r.course_id) === String(courseFilter)));
  const normalizeStatus = (s) => {
    const value = String(s || "").toLowerCase();
    if (value === "present" || value === "approved") return "present";
    if (["requested", "pending", "review"].includes(value)) return "pending";
    if (value === "absent" || value === "rejected") return "absent";
    return "other";
  };
  const dayStatus = (key) => {
    const items = dayRecords(key);
    if (!items.length) return "";
    const statuses = items.map((r) => normalizeStatus(r.status));
    if (statuses.includes("pending")) return "pending";
    if (statuses.includes("absent")) return "absent";
    if (statuses.every((s) => s === "present")) return "present";
    return "other";
  };
  const readableDate = (key) => new Date(`${key}T12:00:00`).toLocaleDateString(undefined,
    { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  const showDetails = (key) => {
    selectedDate = key;
    const box = $("#calendar-day-details", mount);
    if (!box) return;
    const items = dayRecords(key);
    box.innerHTML = `<div class="calendar-detail-date">${esc(readableDate(key))}</div>` +
      (items.length ? `<div class="calendar-detail-list">${items.map((r) => `
        <div class="calendar-detail-row"><div class="calendar-detail-icon ${esc(normalizeStatus(r.status))}">${normalizeStatus(r.status) === "present" ? "✓" : normalizeStatus(r.status) === "absent" ? "–" : "…"}</div>
          <div class="calendar-detail-main"><strong>${esc(r.course_code || r.course_name || "Class session")}</strong><span>${esc(r.course_name || "Attendance record")}</span></div>
          <span class="badge ${esc(normalizeStatus(r.status))}">${esc(r.status || "Recorded")}</span>
        </div>`).join("")}</div>` : `<p class="muted calendar-empty-day">No attendance records for this date.</p>`);
    mount.querySelectorAll(".calendar-day[data-date]").forEach((b) => {
      b.classList.toggle("selected", b.dataset.date === key);
      b.setAttribute("aria-pressed", String(b.dataset.date === key));
    });
  };
  const draw = () => {
    const month = new Date();
    month.setDate(1);
    month.setMonth(month.getMonth() + monthOffset);
    const year = month.getFullYear();
    const monthIndex = month.getMonth();
    const firstWeekday = month.getDay();
    const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
    const start = new Date(year, monthIndex, 1 - firstWeekday);
    const monthLabel = month.toLocaleDateString(undefined, { month: "long", year: "numeric" });
    const filtered = records.filter((r) => courseFilter === "all" || String(r.course_id) === String(courseFilter));
    const monthRecords = filtered.filter((r) => {
      const key = dateKey(r.date); return key && key.slice(0, 7) === `${year}-${String(monthIndex + 1).padStart(2, "0")}`;
    });
    const presentCount = monthRecords.filter((r) => normalizeStatus(r.status) === "present").length;
    const absentCount = monthRecords.filter((r) => normalizeStatus(r.status) === "absent").length;
    const pendingCount = monthRecords.filter((r) => normalizeStatus(r.status) === "pending").length;
    const weekNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
    let cells = weekNames.map((name) => `<div class="calendar-weekday">${name}</div>`).join("");
    for (let i = 0; i < 42; i++) {
      const d = new Date(start); d.setDate(start.getDate() + i);
      const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
      const inMonth = d.getMonth() === monthIndex;
      const status = inMonth ? dayStatus(key) : "";
      const count = inMonth ? dayRecords(key).length : 0;
      cells += `<button type="button" class="calendar-day ${inMonth ? "" : "outside-month"} ${status ? `has-${status}` : ""} ${selectedDate === key ? "selected" : ""}"
        data-date="${key}" ${inMonth ? "" : "disabled"} aria-label="${esc(key)}${status ? `, ${status}` : ""}" aria-pressed="${selectedDate === key}">
        <span class="calendar-day-number">${d.getDate()}</span>${status ? `<span class="calendar-status-dot ${status}"></span>` : ""}${count > 1 ? `<span class="calendar-event-count">${count} classes</span>` : ""}</button>`;
    }
    mount.innerHTML = `<section class="calendar-section card" aria-label="Attendance calendar">
      <div class="calendar-topline"><div><p class="eyebrow">YOUR ATTENDANCE</p><h3>Attendance calendar</h3><p class="muted">A day-by-day view of your recorded classes.</p></div>
        <div class="calendar-filter"><label for="calendar-course-filter">Course</label><select id="calendar-course-filter">${
          `<option value="all">All courses</option>` + [...new Map(records.map(r => [String(r.course_id), {id:r.course_id, label:`${r.course_code || "Course"} · ${r.course_name || ""}`}])).values()].map(c => `<option value="${esc(c.id)}" ${String(c.id) === String(courseFilter) ? "selected" : ""}>${esc(c.label)}</option>`).join("")}</select></div></div>
      <div class="calendar-month-toolbar"><button type="button" class="calendar-nav" id="calendar-prev" aria-label="Previous month">‹</button><h4 id="calendar-month-title">${esc(monthLabel)}</h4><button type="button" class="calendar-nav" id="calendar-next" aria-label="Next month">›</button><button type="button" class="secondary calendar-today" id="calendar-today">Today</button></div>
      <div class="calendar-summary"><div><span class="calendar-summary-dot present"></span><strong>${presentCount}</strong><span>Present</span></div><div><span class="calendar-summary-dot absent"></span><strong>${absentCount}</strong><span>Absent</span></div><div><span class="calendar-summary-dot pending"></span><strong>${pendingCount}</strong><span>Pending</span></div></div>
      <div class="calendar-layout"><div class="calendar-grid" role="grid" aria-label="${esc(monthLabel)}">${cells}</div>
        <aside class="calendar-day-panel"><div class="calendar-panel-heading"><span class="calendar-panel-icon">▦</span><div><strong>Day details</strong><span>Attendance records</span></div></div><div id="calendar-day-details"><p class="muted calendar-empty-day">Select a date to see its attendance.</p></div></aside></div>
      <div class="calendar-legend"><span><i class="present"></i>Present</span><span><i class="absent"></i>Absent</span><span><i class="pending"></i>Pending review</span><span><i class="other"></i>No recorded status</span></div>
    </section>`;
    $("#calendar-prev", mount).onclick = () => { monthOffset--; draw(); };
    $("#calendar-next", mount).onclick = () => { monthOffset++; draw(); };
    $("#calendar-today", mount).onclick = () => { monthOffset = 0; selectedDate = new Date().toISOString().slice(0, 10); draw(); showDetails(selectedDate); };
    $("#calendar-course-filter", mount).onchange = (e) => { courseFilter = e.target.value; draw(); };
    mount.querySelectorAll(".calendar-day[data-date]:not(:disabled)").forEach((b) => b.onclick = () => showDetails(b.dataset.date));
    if (selectedDate && selectedDate.slice(0, 7) === `${year}-${String(monthIndex + 1).padStart(2, "0")}`) showDetails(selectedDate);
    else {
      const firstWithRecords = [...new Set(monthRecords.map((r) => dateKey(r.date)))].sort()[0];
      if (firstWithRecords) showDetails(firstWithRecords);
      else showDetails(`${year}-${String(monthIndex + 1).padStart(2, "0")}-01`);
    }
  };
  draw();
}

async function studentDashboard(el) {
  try {
    const data = await api("GET", "/analytics/student");
    const overallPresent = data.reduce((sum, c) => sum + c.present, 0);
    const overallTotal = data.reduce((sum, c) => sum + c.total_classes, 0);
    const overallPct = overallTotal ? Math.round(overallPresent * 100 / overallTotal) : 0;
    el.innerHTML = `
      <section class="student-welcome">
        <div><p class="eyebrow">STUDENT OVERVIEW</p>
          <h2>Welcome back, ${esc(state.user.name.split(" ")[0])}</h2>
          <p>Keep track of your classes, attendance and progress in one place.</p></div>
        <div class="welcome-mark" aria-hidden="true">IA</div>
      </section>
      <div class="student-summary">
        <div class="summary-tile"><span>Overall attendance</span><strong>${overallPct}%</strong><div class="progress-track"><div style="width:${overallPct}%"></div></div><small class="summary-footnote">${overallPct >= 75 ? "On track with your attendance" : "Keep an eye on your attendance"}</small></div>
        <div class="summary-tile"><span>Classes attended</span><strong>${overallPresent}<small> / ${overallTotal}</small></strong><small class="summary-footnote">Across all enrolled courses</small></div>
        <div class="summary-tile"><span>Enrolled courses</span><strong>${data.length}</strong><small class="summary-footnote">Your current learning spaces</small></div>
      </div>
      ${overallTotal && overallPct < 75 ? `<div class="alert warn attendance-reminder" role="status"><strong>Attendance reminder</strong><p>Your overall attendance is ${overallPct}%. Review the course breakdown below and attend upcoming classes to improve it. This is a guidance reminder, not an official college eligibility decision.</p></div>` : overallTotal ? `<div class="alert info attendance-reminder" role="status"><strong>You're keeping up.</strong><p>Your overall attendance is ${overallPct}%. Keep checking the calendar for recorded class history.</p></div>` : `<div class="alert info attendance-reminder" role="status"><strong>Attendance tracking starts here.</strong><p>Join a course and your calendar will show recorded attendance events as they become available.</p></div>`}
      <div id="student-calendar-mount"></div>
      ${data.length ? `<div class="section-heading"><div><p class="eyebrow">YOUR LEARNING</p><h3>Course progress</h3></div><span class="muted">Attendance updates after sessions are reviewed</span></div>
      ${data.map((c) => `
        <article class="card course-progress">
          <div class="course-heading"><div class="course-avatar">${esc((c.course_code || c.course_name || "C").slice(0, 2).toUpperCase())}</div>
            <div class="course-title"><h3>${esc(c.course_code)} · ${esc(c.course_name)}</h3><p class="muted">${c.present} of ${c.total_classes} classes attended</p></div>
            <div class="course-percent">${c.percentage}%<span>attendance</span></div></div>
          <div class="progress-track"><div style="width:${Math.max(0, Math.min(100, c.percentage))}%"></div></div>
          <div class="grid course-metrics">${metric(c.present, "Present")}${metric(c.absent, "Not present")}${metric(badge(c.risk), "Attendance risk")}${metric(esc(c.trend), "Trend")}</div>
          <div class="alert info">${esc(c.recommendation)}</div>
          ${c.warnings.map((w) => `<div class="alert warn">${esc(w)}</div>`).join("")}
          ${c.weekly.length ? `<h3 class="subheading">Weekly attendance</h3>${bars(c.weekly.map((w) => ({ label: w.week, pct: w.percentage })))}` : ""}
          <details><summary>View attendance history</summary>${table([
            { h: "Date", k: "date" }, { h: "Status", f: (r) => badge(r.status) },
            { h: "Confidence", f: (r) => (r.confidence != null ? r.confidence.toFixed(2) : "-") }],
            c.history.slice().reverse())}</details>
        </article>`).join("")}` :
        `<div class="card empty-state"><h3>No courses yet</h3><p>Join a course with the code or QR shared by your teacher to see attendance and progress here.</p><button id="go-join">Join a course</button></div>`}`;
    const calendarRecords = data.flatMap((course) => (course.history || []).map((r) => ({
      ...r, course_id: course.course_id, course_code: course.course_code,
      course_name: course.course_name,
    })));
    const calendarMount = $("#student-calendar-mount", el);
    if (calendarMount) attendanceCalendar(calendarRecords, calendarMount);
    const joinButton = $("#go-join");
    if (joinButton) joinButton.onclick = () => document.querySelectorAll(".tab")[3]?.click();
  } catch (e) { toast(e.message, "err"); }
}

async function studentMark(el) {
  let sessions;
  try { sessions = await api("GET", "/student/active-sessions"); } catch (e) { return toast(e.message, "err"); }
  if (!sessions.length) { el.innerHTML = `<div class="card"><p>No live class right now.</p></div>`; return; }
  el.innerHTML = `<div class="card"><label>Live class</label>
    <select id="sess">${sessions.map((s) =>
      `<option value="${s.session_id}">${esc(s.code)} - ${esc(s.course)}</option>`).join("")}</select>
    ${camHTML("mark-cam")}
    <div class="row auto">
      <button id="cam-open" class="secondary">Open camera</button>
      <button id="rec" class="secondary">Record "Present" (optional)</button>
      <button id="mark" disabled>Request attendance</button></div>
    <p class="muted" id="voice-note"></p>
    <div class="alert info">Your check-in will be sent to your teacher for approval. You cannot mark yourself present directly.</div></div>`;
  let video, audio = null;
  $("#cam-open").onclick = async () => { video = await openCamera($("#mark-cam")); $("#mark").disabled = !video; };
  $("#rec").onclick = async () => {
    audio = await recordWithCountdown($("#rec"), "Record");
    if (audio) $("#voice-note").textContent = "Voice recorded and ready to submit for verification.";
  };
  $("#mark").onclick = async () => {
    const fd = new FormData();
    fd.append("session_id", $("#sess").value);
    fd.append("image", await snapshot(video), "face.jpg");
    if (audio) fd.append("audio", audio, "voice.wav");
    $("#mark").disabled = true;
    const result = await act(() => api("POST", "/attendance/mark", { form: fd }));
    if (result) {
      $("#mark").textContent = result.status === "present" ? "Already approved" : "Request submitted";
      $("#voice-note").textContent = result.status === "present"
        ? "Your teacher has already approved this session."
        : "Waiting for teacher approval. You cannot change this status yourself.";
      $("#mark").disabled = true;
    } else {
      $("#mark").disabled = false;
    }
  };
}

function studentJoin(el) {
  el.innerHTML = `<div class="card"><h3>Join a course</h3>
    <p class="muted">Scan the QR your teacher shows, upload a QR image, or type the join code.</p>
    ${camHTML("qr-cam")}
    <div class="row auto">
      <button id="cam-open" class="secondary">Open camera to scan QR</button>
      <button id="cam-snap" hidden>Scan QR</button>
      <input type="file" id="qr-file" accept="image/*" style="max-width:260px"></div>
    <label>Or enter join code</label>
    <div class="row auto"><input id="code" placeholder="A1B2C3" style="width:180px">
      <button id="join-code">Join</button></div></div>`;
  const join = (fd) => act(() => api("POST", "/courses/join", { form: fd }));
  let video;
  $("#cam-open").onclick = async () => {
    video = await openCamera($("#qr-cam"), "environment");
    if (video) $("#cam-snap").hidden = false;
  };
  $("#cam-snap").onclick = async () => {
    const fd = new FormData(); fd.append("qr_image", await snapshot(video), "qr.jpg"); join(fd);
  };
  $("#qr-file").onchange = (e) => {
    if (!e.target.files[0]) return;
    const fd = new FormData(); fd.append("qr_image", e.target.files[0]); join(fd);
  };
  $("#join-code").onclick = () => { const fd = new FormData(); fd.append("join_code", $("#code").value); join(fd); };
}

async function studentBiometrics(el) {
  let st = { face: false, voice: false };
  try { st = await api("GET", "/biometrics/status"); } catch (e) { toast(e.message, "err"); }
  el.innerHTML = `<div class="card"><h3>Biometric registration</h3>
    <div class="status-list">
      <div>Face: <span class="badge ${st.face ? "Low" : "High"}">${st.face ? "Registered" : "Not registered"}</span></div>
      <div>Voice: <span class="badge ${st.voice ? "Low" : "High"}">${st.voice ? "Registered" : "Not registered"}</span></div>
    </div>
    <div class="alert info">Use a well-lit place, face the camera directly, and record in a quiet room. Review your browser's camera/microphone permission prompt if capture fails.</div>
    <p class="muted">Biometric data is sensitive. Use this feature only with appropriate consent and approval for your institution's deployment. Follow the project's configured storage and retention policy.</p>
    ${camHTML("face-cam")}
    <div class="row auto">
      <button id="cam-open" class="secondary">Open camera</button>
      <button id="save-face" disabled>Capture and save face</button></div>
    <hr style="border:0;border-top:1px solid var(--line);margin:1.2rem 0">
    <p class="muted">Record yourself saying "Present" clearly for about 3 seconds. Avoid background noise; if the browser asks, allow microphone access.</p>
    <button id="save-voice">Record and save voice</button></div>`;
  let video;
  $("#cam-open").onclick = async () => { video = await openCamera($("#face-cam")); $("#save-face").disabled = !video; };
  $("#save-face").onclick = async () => {
    const fd = new FormData(); fd.append("image", await snapshot(video), "face.jpg");
    if (await act(() => api("POST", "/biometrics/face", { form: fd }))) studentBiometrics(el);
  };
  $("#save-voice").onclick = async () => {
    const wav = await recordWithCountdown($("#save-voice"), "Record");
    if (!wav) return;
    const fd = new FormData(); fd.append("audio", wav, "voice.wav");
    if (await act(() => api("POST", "/biometrics/voice", { form: fd }),
      () => "Voice recorded successfully!")) studentBiometrics(el);
  };
}

/* ------------------------------------------------------------- router */
function render() {
  if (!state.token || !state.user) return homeView();
  if (state.user.role === "teacher") return teacherView();
  if (!state.profileChecked) {
    state.profileChecked = true;
    api("GET", "/student/profile").then((profile) => {
      state.user.profile_complete = profile.profile_complete;
      localStorage.setItem("ia_user", JSON.stringify(state.user));
      studentView();
    }).catch(() => studentView());
    return;
  }
  studentView();
}
render();
