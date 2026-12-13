"""IntelliAttend Flask backend (REST API)."""
import base64
import json
import os
import uuid
import mimetypes
from functools import wraps

from flask import Flask, g, jsonify, render_template, request, send_from_directory, send_file
from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from werkzeug.security import check_password_hash, generate_password_hash
from werkzeug.utils import secure_filename

from . import config
from .models import (Attendance, Biometric, ClassSession, Course, Enrollment,
                     SessionLocal, StudentProfile, StudentCertificate, User, init_db)
from .services import analytics, attendance_engine, face_service, qr_service, voice_service

FRONTEND_DIR = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "frontend")
# The HTML/CSS/JS frontend is served by Flask itself (single process, no CORS needed).
app = Flask(__name__, static_folder=FRONTEND_DIR, static_url_path="")
serializer = URLSafeTimedSerializer(config.SECRET_KEY)
PRIVATE_UPLOAD_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "private_uploads")
os.makedirs(PRIVATE_UPLOAD_DIR, exist_ok=True)
app.config["MAX_CONTENT_LENGTH"] = 8 * 1024 * 1024  # 8 MB per request
ALLOWED_PROFILE_EXTENSIONS = {"png", "jpg", "jpeg", "webp", "pdf"}
init_db()


# ----------------------------------------------------------------- helpers
@app.before_request
def open_db():
    g.db = SessionLocal()


@app.teardown_request
def close_db(_exc):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def err(message, code=400):
    return jsonify({"error": message}), code


def auth_required(role=None):
    def decorator(fn):
        @wraps(fn)
        def wrapper(*args, **kwargs):
            header = request.headers.get("Authorization", "")
            token = header.removeprefix("Bearer ").strip()
            try:
                data = serializer.loads(token, max_age=config.TOKEN_MAX_AGE_SECONDS)
            except SignatureExpired:
                return err("Session expired, please log in again.", 401)
            except BadSignature:
                return err("Invalid or missing token.", 401)
            user = g.db.get(User, data["uid"])
            if not user:
                return err("User not found.", 401)
            if role and user.role != role:
                return err(f"This action requires the {role} role.", 403)
            g.user = user
            return fn(*args, **kwargs)
        return wrapper
    return decorator


def own_course(course_id):
    course = g.db.get(Course, course_id)
    if not course or course.teacher_id != g.user.id:
        return None
    return course


def _file_bytes(field):
    f = request.files.get(field)
    return f.read() if f else None


# -------------------------------------------------------------------- auth
@app.get("/")
def index():
    return send_from_directory(FRONTEND_DIR, "index.html")


def _legal_values():
    unset = lambda name: f"[set {name} in .env]"
    return {
        "operator_name": config.OPERATOR_NAME or unset("OPERATOR_NAME"),
        "contact_email": config.CONTACT_EMAIL or unset("CONTACT_EMAIL"),
        "governing_law": config.GOVERNING_LAW or unset("GOVERNING_LAW"),
        "effective_date": config.EFFECTIVE_DATE or unset("EFFECTIVE_DATE"),
        "retention_period": config.RETENTION_PERIOD or unset("RETENTION_PERIOD"),
        "token_hours": round(config.TOKEN_MAX_AGE_SECONDS / 3600),
    }


@app.get("/privacy")
def privacy_page():
    return render_template("privacy.html", **_legal_values())


@app.get("/terms")
def terms_page():
    return render_template("terms.html", **_legal_values())


@app.get("/favicon.ico")
def favicon():
    return send_from_directory(os.path.join(FRONTEND_DIR, "assets"), "favicon.ico")


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.post("/api/auth/register")
def register():
    d = request.get_json(force=True, silent=True) or {}
    name, email, pw, role = (d.get("name", "").strip(), d.get("email", "").strip().lower(),
                             d.get("password", ""), d.get("role", ""))
    roll_no = (d.get("roll_no") or "").strip()
    if not (name and email and len(pw) >= 6 and role in ("teacher", "student")):
        return err("Name, email, role and a password of 6+ characters are required.")
    if role == "student" and not roll_no:
        return err("Roll number is required for student registration.")
    if d.get("accepted_terms") is not True:
        return err("You must accept the Privacy Policy and Terms and Conditions to register.")
    if g.db.query(User).filter_by(email=email).first():
        return err("Email already registered.", 409)
    user = User(name=name, email=email, password_hash=generate_password_hash(pw),
                role=role, roll_no=roll_no or None)
    g.db.add(user)
    g.db.commit()
    return jsonify({"message": "Registered successfully."}), 201


@app.post("/api/auth/login")
def login():
    d = request.get_json(force=True, silent=True) or {}
    user = g.db.query(User).filter_by(email=d.get("email", "").strip().lower()).first()
    if not user or not check_password_hash(user.password_hash, d.get("password", "")):
        return err("Invalid email or password.", 401)
    token = serializer.dumps({"uid": user.id})
    return {"token": token, "user": {"id": user.id, "name": user.name,
                                      "role": user.role, "roll_no": user.roll_no}}


# ------------------------------------------------------------ student profile
PROFILE_FIELDS = (
    "semester", "batch", "course_name", "previous_semester_average",
    "father_name", "mother_name", "phone", "address",
)


def _profile_row(student_id):
    profile = g.db.query(StudentProfile).filter_by(student_id=student_id).first()
    if not profile:
        profile = StudentProfile(student_id=student_id)
        g.db.add(profile)
        g.db.flush()
    return profile


def _profile_complete(profile):
    return bool(profile and profile.semester and profile.batch and profile.course_name
                and profile.previous_semester_average is not None and profile.address)


def _certificate_json(cert):
    return {"id": cert.id, "title": cert.title, "filename": cert.original_name,
            "mime_type": cert.mime_type, "uploaded_at": cert.uploaded_at.isoformat() if cert.uploaded_at else None,
            "url": f"/api/profile/certificates/{cert.id}"}


def _attendance_history(student_id, course_id=None):
    query = (g.db.query(Attendance, ClassSession, Course)
             .join(ClassSession, ClassSession.id == Attendance.session_id)
             .join(Course, Course.id == ClassSession.course_id)
             .filter(Attendance.student_id == student_id))
    if course_id is not None:
        query = query.filter(Course.id == course_id)
    rows = query.order_by(ClassSession.started_at.desc()).all()
    return [{"course_id": c.id, "course": c.name, "course_code": c.code,
             "session_id": session.id,
             "date": (session.started_at.isoformat() if session.started_at else ""),
             "status": record.status, "confidence": record.confidence,
             "method": record.method}
            for record, session, c in rows]


def _profile_json(student, profile, course_id=None):
    certificates = (g.db.query(StudentCertificate).filter_by(student_id=student.id)
                   .order_by(StudentCertificate.uploaded_at.desc()).all())
    return {
        "student": {"id": student.id, "name": student.name, "email": student.email,
                    "roll_no": student.roll_no, "created_at": student.created_at.isoformat() if student.created_at else None},
        "profile": {field: getattr(profile, field) for field in PROFILE_FIELDS} | {
            "photo_url": "/api/student/photo" if profile.photo_filename else None,
            "updated_at": profile.updated_at.isoformat() if profile.updated_at else None},
        "profile_complete": _profile_complete(profile),
        "certificates": [_certificate_json(cert) for cert in certificates],
        "attendance_history": _attendance_history(student.id, course_id),
    }


@app.get("/api/student/profile")
@auth_required("student")
def get_student_profile():
    profile = _profile_row(g.user.id)
    g.db.commit()
    return _profile_json(g.user, profile)


@app.put("/api/student/profile")
@auth_required("student")
def update_student_profile():
    profile = _profile_row(g.user.id)
    data = request.form if request.form else (request.get_json(silent=True) or {})
    for field in PROFILE_FIELDS:
        if field not in data:
            continue
        value = (data.get(field) or "").strip()
        if field == "previous_semester_average":
            if value == "":
                profile.previous_semester_average = None
            else:
                try:
                    number = float(value)
                except (TypeError, ValueError):
                    return err("Previous-semester average must be a number from 0 to 100.")
                if not 0 <= number <= 100:
                    return err("Previous-semester average must be between 0 and 100.")
                profile.previous_semester_average = number
        else:
            setattr(profile, field, value or None)

    photo = request.files.get("photo")
    if photo and photo.filename:
        original = secure_filename(photo.filename)
        ext = original.rsplit(".", 1)[-1].lower() if "." in original else ""
        if ext not in {"png", "jpg", "jpeg", "webp"}:
            return err("Profile photo must be PNG, JPG, JPEG or WEBP.")
        stored = f"student_{g.user.id}_{uuid.uuid4().hex}.{ext}"
        photo.save(os.path.join(PRIVATE_UPLOAD_DIR, stored))
        old = profile.photo_filename
        profile.photo_filename = stored
        if old:
            try: os.remove(os.path.join(PRIVATE_UPLOAD_DIR, secure_filename(old)))
            except OSError: pass
    g.db.commit()
    return {"message": "Profile saved successfully.", **_profile_json(g.user, profile)}


@app.post("/api/student/profile/certificates")
@auth_required("student")
def upload_student_certificate():
    file = request.files.get("certificate")
    title = (request.form.get("title") or "").strip()
    if not file or not file.filename or not title:
        return err("Certificate title and file are required.")
    original = secure_filename(file.filename)
    ext = original.rsplit(".", 1)[-1].lower() if "." in original else ""
    if ext not in ALLOWED_PROFILE_EXTENSIONS:
        return err("Certificate must be a PDF or an image (PNG, JPG, JPEG, WEBP).")
    stored = f"student_{g.user.id}_{uuid.uuid4().hex}.{ext}"
    file.save(os.path.join(PRIVATE_UPLOAD_DIR, stored))
    cert = StudentCertificate(student_id=g.user.id, title=title[:160], original_name=original[:255],
                             stored_name=stored, mime_type=(mimetypes.guess_type(original)[0] or "application/octet-stream"))
    g.db.add(cert)
    g.db.commit()
    return {"message": "Certificate uploaded.", "certificate": _certificate_json(cert)}, 201


@app.delete("/api/student/profile/certificates/<int:certificate_id>")
@auth_required("student")
def delete_student_certificate(certificate_id):
    cert = g.db.query(StudentCertificate).filter_by(id=certificate_id, student_id=g.user.id).first()
    if not cert:
        return err("Certificate not found.", 404)
    try: os.remove(os.path.join(PRIVATE_UPLOAD_DIR, secure_filename(cert.stored_name)))
    except OSError: pass
    g.db.delete(cert)
    g.db.commit()
    return {"message": "Certificate deleted."}


@app.get("/api/student/photo")
@auth_required("student")
def get_own_profile_photo():
    profile = g.db.query(StudentProfile).filter_by(student_id=g.user.id).first()
    if not profile or not profile.photo_filename:
        return err("Profile photo not found.", 404)
    return send_file(os.path.join(PRIVATE_UPLOAD_DIR, secure_filename(profile.photo_filename)))


@app.get("/api/teacher/courses/<int:course_id>/students/<int:student_id>/profile")
@auth_required("teacher")
def teacher_student_profile(course_id, student_id):
    course = own_course(course_id)
    if not course:
        return err("Course not found.", 404)
    enrollment = g.db.query(Enrollment).filter_by(course_id=course_id, student_id=student_id).first()
    student = g.db.get(User, student_id)
    if not enrollment or not student or student.role != "student":
        return err("Student is not enrolled in this course.", 404)
    profile = _profile_row(student_id)
    g.db.commit()
    data = _profile_json(student, profile, course_id=course_id)
    data["profile"]["photo_url"] = f"/api/teacher/courses/{course_id}/students/{student_id}/photo" if profile.photo_filename else None
    data["course"] = {"id": course.id, "name": course.name, "code": course.code}
    return data


@app.get("/api/teacher/courses/<int:course_id>/students/<int:student_id>/photo")
@auth_required("teacher")
def teacher_student_photo(course_id, student_id):
    if not own_course(course_id) or not g.db.query(Enrollment).filter_by(course_id=course_id, student_id=student_id).first():
        return err("Student is not enrolled in your course.", 403)
    profile = g.db.query(StudentProfile).filter_by(student_id=student_id).first()
    if not profile or not profile.photo_filename:
        return err("Profile photo not found.", 404)
    return send_file(os.path.join(PRIVATE_UPLOAD_DIR, secure_filename(profile.photo_filename)))


@app.get("/api/profile/certificates/<int:certificate_id>")
@auth_required()
def download_profile_certificate(certificate_id):
    cert = g.db.get(StudentCertificate, certificate_id)
    if not cert:
        return err("Certificate not found.", 404)
    allowed = g.user.id == cert.student_id
    if g.user.role == "teacher":
        allowed = bool(g.db.query(Enrollment).join(Course, Course.id == Enrollment.course_id)
                       .filter(Enrollment.student_id == cert.student_id, Course.teacher_id == g.user.id).first())
    if not allowed:
        return err("You do not have permission to view this certificate.", 403)
    path = os.path.join(PRIVATE_UPLOAD_DIR, secure_filename(cert.stored_name))
    if not os.path.isfile(path):
        return err("Certificate file is missing.", 404)
    return send_file(path, mimetype=cert.mime_type, as_attachment=False, download_name=cert.original_name)


# ----------------------------------------------------------------- courses
@app.post("/api/courses")
@auth_required("teacher")
def create_course():
    d = request.get_json(force=True, silent=True) or {}
    if not (d.get("name") and d.get("code")):
        return err("Course name and code are required.")
    course = Course(name=d["name"], code=d["code"], teacher_id=g.user.id,
                    join_code=qr_service.new_join_code())
    g.db.add(course)
    g.db.commit()
    return jsonify(_course_json(course)), 201


def _course_json(c):
    n = g.db.query(Enrollment).filter_by(course_id=c.id).count()
    active = g.db.query(ClassSession).filter_by(course_id=c.id, is_active=True).first()
    return {"id": c.id, "name": c.name, "code": c.code, "join_code": c.join_code,
            "students": n, "active_session_id": active.id if active else None}


@app.get("/api/courses")
@auth_required()
def list_courses():
    if g.user.role == "teacher":
        courses = g.db.query(Course).filter_by(teacher_id=g.user.id).all()
    else:
        courses = (g.db.query(Course).join(Enrollment, Enrollment.course_id == Course.id)
                   .filter(Enrollment.student_id == g.user.id).all())
    return jsonify([_course_json(c) for c in courses])


@app.get("/api/courses/<int:course_id>/qr")
@auth_required("teacher")
def course_qr(course_id):
    course = own_course(course_id)
    if not course:
        return err("Course not found.", 404)
    png = qr_service.make_qr_png(course.join_code)
    return {"join_code": course.join_code, "qr_png_base64": base64.b64encode(png).decode()}


@app.post("/api/courses/join")
@auth_required("student")
def join_course():
    code = (request.form.get("join_code") or "").strip().upper()
    qr_img = _file_bytes("qr_image")
    if qr_img:
        try:
            code = qr_service.decode_qr(qr_img).upper()
        except ValueError as e:
            return err(str(e))
    course = g.db.query(Course).filter_by(join_code=code).first()
    if not course:
        return err("Invalid join code.", 404)
    if g.db.query(Enrollment).filter_by(course_id=course.id, student_id=g.user.id).first():
        return err("You are already enrolled in this course.", 409)
    g.db.add(Enrollment(course_id=course.id, student_id=g.user.id))
    g.db.commit()
    return {"message": f"Joined {course.name} ({course.code})."}


# -------------------------------------------------------------- biometrics
@app.get("/api/biometrics/status")
@auth_required("student")
def biometric_status():
    b = g.db.query(Biometric).filter_by(student_id=g.user.id).first()
    return {"face": bool(b and b.face_embedding), "voice": bool(b and b.voice_embedding)}


def _bio_row():
    b = g.db.query(Biometric).filter_by(student_id=g.user.id).first()
    if not b:
        b = Biometric(student_id=g.user.id)
        g.db.add(b)
    return b


@app.post("/api/biometrics/face")
@auth_required("student")
def register_face():
    img = _file_bytes("image")
    if not img:
        return err("Image is required.")
    try:
        emb = face_service.encode_single_face(img)
    except (ValueError, RuntimeError) as e:
        return err(str(e))
    _bio_row().face_embedding = json.dumps(emb)
    g.db.commit()
    return {"message": "Face registered."}


@app.post("/api/biometrics/voice")
@auth_required("student")
def register_voice():
    audio = _file_bytes("audio")
    if not audio:
        return err("Audio is required.")
    try:
        emb = voice_service.embed_audio(audio)
    except (ValueError, RuntimeError) as e:
        return err(str(e))
    _bio_row().voice_embedding = json.dumps(emb)
    g.db.commit()
    return {"message": "Voice registered."}


# ---------------------------------------------------------------- sessions
@app.post("/api/sessions/start")
@auth_required("teacher")
def start_session():
    d = request.get_json(force=True, silent=True) or {}
    course = own_course(d.get("course_id"))
    if not course:
        return err("Course not found.", 404)
    if g.db.query(ClassSession).filter_by(course_id=course.id, is_active=True).first():
        return err("A session is already active for this course.", 409)
    s = ClassSession(course_id=course.id)
    g.db.add(s)
    g.db.commit()
    return {"session_id": s.id, "started_at": s.started_at.isoformat()}, 201


@app.post("/api/sessions/<int:session_id>/end")
@auth_required("teacher")
def end_session(session_id):
    s = g.db.get(ClassSession, session_id)
    if not s or not own_course(s.course_id):
        return err("Session not found.", 404)
    try:
        absent = attendance_engine.close_session(g.db, session_id)
    except attendance_engine.AttendanceError as e:
        return err(str(e))
    return {"message": "Session ended.", "marked_absent": absent}


@app.get("/api/sessions/<int:session_id>/attendance")
@auth_required("teacher")
def session_attendance(session_id):
    s = g.db.get(ClassSession, session_id)
    if not s or not own_course(s.course_id):
        return err("Session not found.", 404)
    enrolled = (g.db.query(User).join(Enrollment, Enrollment.student_id == User.id)
                .filter(Enrollment.course_id == s.course_id).all())
    recs = {a.student_id: a for a in g.db.query(Attendance).filter_by(session_id=session_id)}
    rows = []
    for st in enrolled:
        r = recs.get(st.id)
        rows.append({"student_id": st.id, "student": st.name, "roll_no": st.roll_no,
                     "status": r.status if r else "pending",
                     "confidence": r.confidence if r else None,
                     "method": r.method if r else None,
                     "time": r.marked_at.strftime("%H:%M:%S") if r else None})
    return {"is_active": s.is_active, "records": rows}


# -------------------------------------------------------------- attendance
@app.post("/api/attendance/mark")
@auth_required("student")
def mark_attendance():
    """Student self check-in: face (required) + voice 'Present' (optional/required by config)."""
    try:
        session_id = int(request.form.get("session_id", ""))
    except ValueError:
        return err("session_id is required.")
    bio = g.db.query(Biometric).filter_by(student_id=g.user.id).first()
    if not bio or not bio.face_embedding:
        return err("Register your face first.")
    img, audio = _file_bytes("image"), _file_bytes("audio")
    if not img:
        return err("A camera image is required.")

    try:
        face_ok, face_conf = face_service.verify_face(img, json.loads(bio.face_embedding))
    except (ValueError, RuntimeError) as e:
        return err(str(e))
    if not face_ok:
        return err(f"Face did not match (confidence {face_conf:.2f}).", 401)

    method, confidence = "face", face_conf
    need_voice = config.REQUIRE_VOICE or bool(audio)
    if need_voice:
        if not audio:
            return err("Voice verification is required. Record the word 'Present'.")
        if not bio.voice_embedding:
            return err("Register your voice first.")
        try:
            voice_ok, voice_sim = voice_service.verify_voice(audio, json.loads(bio.voice_embedding))
        except (ValueError, RuntimeError) as e:
            return err(str(e))
        if not voice_ok:
            return err(f"Voice did not match (similarity {voice_sim:.2f}).", 401)
        method, confidence = "face+voice", round((face_conf + voice_sim) / 2, 4)

    try:
        _, created, result_status = attendance_engine.request_present(
            g.db, session_id, g.user.id, confidence, method
        )
    except attendance_engine.AttendanceError as e:
        return err(str(e))
    if not created:
        if result_status == "present":
            return {"message": "Your attendance is already approved for this session.", "status": "present", "duplicate": True}
        return {"message": "Your attendance request is already waiting for teacher approval.", "status": "requested", "duplicate": True}
    return {"message": "Attendance request sent. Your teacher must approve it.", "status": "requested",
            "confidence": confidence, "method": method}


@app.post("/api/attendance/scan")
@auth_required("teacher")
def scan_classroom():
    """Identify likely enrolled students in a classroom photo for teacher review."""
    try:
        session_id = int(request.form.get("session_id", ""))
    except ValueError:
        return err("session_id is required.")
    s = g.db.get(ClassSession, session_id)
    if not s or not own_course(s.course_id):
        return err("Session not found.", 404)
    if not s.is_active:
        return err("This class session is not active.")
    img = _file_bytes("image")
    if not img:
        return err("Image is required.")

    rows = (g.db.query(Biometric).join(Enrollment, Enrollment.student_id == Biometric.student_id)
            .filter(Enrollment.course_id == s.course_id, Biometric.face_embedding.isnot(None)).all())
    known = {b.student_id: json.loads(b.face_embedding) for b in rows}
    try:
        matches = face_service.identify_faces(img, known)
    except (ValueError, RuntimeError) as e:
        return err(str(e))

    records = {a.student_id: a for a in g.db.query(Attendance).filter_by(session_id=session_id)}
    candidates = []
    for sid, conf in matches:
        student = g.db.get(User, sid)
        try:
            record, _, _ = attendance_engine.request_present(
                g.db, session_id, sid, conf, "group_scan"
            )
        except attendance_engine.AttendanceError:
            continue
        records[sid] = record
        candidates.append({
            "student_id": sid,
            "student": student.name if student else f"Student {sid}",
            "roll_no": student.roll_no if student else None,
            "confidence": conf,
            "status": record.status,
        })
    return {"recognised": len(matches), "candidates": candidates,
            "message": "Review the matches and approve each student to confirm attendance."}


@app.post("/api/sessions/<int:session_id>/attendance/<int:student_id>/approve")
@auth_required("teacher")
def approve_attendance_request(session_id, student_id):
    session = g.db.get(ClassSession, session_id)
    if not session or not own_course(session.course_id):
        return err("Session not found.", 404)
    enrolled = g.db.query(Enrollment).filter_by(
        course_id=session.course_id, student_id=student_id
    ).first()
    if not enrolled:
        return err("Student is not enrolled in this course.", 400)
    record = g.db.query(Attendance).filter_by(
        session_id=session_id, student_id=student_id
    ).first()
    if record and record.status == "present":
        return {"message": "Attendance is already approved.", "status": "present"}
    d = request.get_json(silent=True) or {}
    supplied_confidence = d.get("confidence")
    confidence = record.confidence if record and record.confidence is not None else (
        float(supplied_confidence) if supplied_confidence is not None else 0.0
    )
    try:
        _, created = attendance_engine.mark_present(
            g.db, session_id, student_id, confidence, "teacher_approved"
        )
    except attendance_engine.AttendanceError as e:
        return err(str(e))
    return {"message": "Attendance approved." if created else "Attendance is already approved.",
            "status": "present"}


@app.post("/api/sessions/<int:session_id>/attendance/<int:student_id>/reject")
@auth_required("teacher")
def reject_attendance_request(session_id, student_id):
    session = g.db.get(ClassSession, session_id)
    if not session or not own_course(session.course_id):
        return err("Session not found.", 404)
    record = g.db.query(Attendance).filter_by(
        session_id=session_id, student_id=student_id
    ).first()
    if not record or record.status != "requested":
        return err("No pending student request was found.", 404)
    record.status = "absent"
    record.method = "teacher_rejected"
    g.db.commit()
    return {"message": "Attendance request rejected.", "status": "absent"}


# --------------------------------------------------------------- analytics
@app.get("/api/analytics/student")
@auth_required("student")
def student_analytics():
    return jsonify(analytics.student_overview(g.db, g.user.id))


@app.get("/api/analytics/course/<int:course_id>")
@auth_required("teacher")
def course_analytics(course_id):
    if not own_course(course_id):
        return err("Course not found.", 404)
    return jsonify(analytics.course_report(g.db, course_id))


@app.get("/api/student/active-sessions")
@auth_required("student")
def active_sessions():
    rows = (g.db.query(ClassSession, Course)
            .join(Course, Course.id == ClassSession.course_id)
            .join(Enrollment, Enrollment.course_id == Course.id)
            .filter(Enrollment.student_id == g.user.id, ClassSession.is_active.is_(True)).all())
    return jsonify([{"session_id": s.id, "course": c.name, "code": c.code} for s, c in rows])


if __name__ == "__main__":
    app.run(host=config.BACKEND_HOST, port=config.BACKEND_PORT, debug=False)
