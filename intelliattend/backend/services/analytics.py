"""Analytics: attendance %, history, trends, risk prediction and anomaly detection."""
import math
from collections import defaultdict

import numpy as np

from .. import config
from ..models import Attendance, ClassSession, Course, Enrollment, User


def _risk_level(pct: float) -> str:
    target = config.ATTENDANCE_TARGET
    if pct >= target + 10:
        return "Low"
    if pct >= target:
        return "Medium"
    return "High"


def classes_needed(present: int, total: int, target: float = None) -> int:
    """Consecutive classes the student must attend to reach the target %."""
    target = (target or config.ATTENDANCE_TARGET) / 100.0
    if total == 0 or present / total >= target:
        return 0
    return math.ceil((target * total - present) / (1 - target))


def _trend(weekly_pcts: list) -> str:
    if len(weekly_pcts) < 3:
        return "Not enough data"
    slope = float(np.polyfit(range(len(weekly_pcts)), weekly_pcts, 1)[0])
    if slope > 2:
        return "Improving"
    if slope < -2:
        return "Declining"
    return "Stable"


def student_course_stats(db, student_id: int, course_id: int) -> dict:
    sessions = (
        db.query(ClassSession)
        .filter(ClassSession.course_id == course_id, ClassSession.is_active.is_(False))
        .order_by(ClassSession.started_at)
        .all()
    )
    records = {
        a.session_id: a
        for a in db.query(Attendance).filter_by(student_id=student_id)
        if a.session_id in {s.id for s in sessions}
    }
    total = len(sessions)
    present = sum(1 for r in records.values() if r.status == "present")
    pct = round(100.0 * present / total, 1) if total else 0.0

    weekly = defaultdict(lambda: [0, 0])  # iso week -> [present, total]
    history = []
    for s in sessions:
        rec = records.get(s.id)
        wk = s.started_at.strftime("%G-W%V")
        weekly[wk][1] += 1
        if rec and rec.status == "present":
            weekly[wk][0] += 1
        history.append({
            "date": s.started_at.strftime("%Y-%m-%d %H:%M"),
            "status": rec.status if rec else "absent",
            "confidence": rec.confidence if rec else None,
        })
    weekly_pcts = [round(100.0 * p / t, 1) for p, t in weekly.values()]

    need = classes_needed(present, total)
    projected = round(100.0 * (present + need) / (total + need), 1) if total else 0.0
    risk = _risk_level(pct) if total else "No data"
    warnings = []
    if risk == "High":
        warnings.append(f"Attendance is below the {config.ATTENDANCE_TARGET:.0f}% requirement.")
    if _trend(weekly_pcts) == "Declining":
        warnings.append("Attendance has been declining week over week.")

    return {
        "course_id": course_id,
        "total_classes": total,
        "present": present,
        "absent": total - present,
        "percentage": pct,
        "risk": risk,
        "trend": _trend(weekly_pcts),
        "weekly": [{"week": k, "percentage": round(100.0 * v[0] / v[1], 1)} for k, v in weekly.items()],
        "recommendation": (
            f"Attend the next {need} classes to reach {projected}% attendance." if need else
            ("Keep it up - you are above the requirement." if total else "No classes held yet.")
        ),
        "warnings": warnings,
        "history": history,
    }


def student_overview(db, student_id: int) -> list:
    out = []
    for enr in db.query(Enrollment).filter_by(student_id=student_id):
        course = db.get(Course, enr.course_id)
        stats = student_course_stats(db, student_id, enr.course_id)
        stats["course_name"] = course.name
        stats["course_code"] = course.code
        out.append(stats)
    return out


def course_report(db, course_id: int) -> dict:
    students = (
        db.query(User).join(Enrollment, Enrollment.student_id == User.id)
        .filter(Enrollment.course_id == course_id).all()
    )
    rows, anomalies = [], []
    for st in students:
        s = student_course_stats(db, st.id, course_id)
        rows.append({
            "student_id": st.id, "name": st.name, "roll_no": st.roll_no,
            "present": s["present"], "total": s["total_classes"],
            "percentage": s["percentage"], "risk": s["risk"], "trend": s["trend"],
        })

    # Anomaly detection: suspiciously low recognition confidence
    low = (
        Attendance.__table__.c.confidence < config.LOW_CONFIDENCE_FLAG
    )
    q = (
        Attendance.__table__.select()
        .where(low, Attendance.__table__.c.status == "present")
        .where(Attendance.__table__.c.session_id.in_(
            [s.id for s in db.query(ClassSession).filter_by(course_id=course_id)]
        ))
    )
    names = {st.id: st.name for st in students}
    for r in db.execute(q):
        anomalies.append({
            "student": names.get(r.student_id, str(r.student_id)),
            "session_id": r.session_id,
            "confidence": r.confidence,
            "note": "Low recognition confidence - review manually.",
        })

    pcts = [r["percentage"] for r in rows if r["total"]]
    return {
        "students": sorted(rows, key=lambda r: r["percentage"]),
        "class_average": round(float(np.mean(pcts)), 1) if pcts else 0.0,
        "at_risk_count": sum(1 for r in rows if r["risk"] == "High"),
        "anomalies": anomalies,
    }
