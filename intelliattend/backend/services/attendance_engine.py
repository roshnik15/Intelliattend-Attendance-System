"""Attendance engine: turns an identified student into an attendance record."""
from datetime import datetime

from ..models import Attendance, ClassSession, Enrollment


class AttendanceError(Exception):
    pass


def mark_present(db, session_id: int, student_id: int, confidence: float, method: str):
    """Create a 'present' record. Prevents duplicates for the same student/session."""
    session = db.get(ClassSession, session_id)
    if not session or not session.is_active:
        raise AttendanceError("This class session is not active.")

    enrolled = (
        db.query(Enrollment)
        .filter_by(course_id=session.course_id, student_id=student_id)
        .first()
    )
    if not enrolled:
        raise AttendanceError("Student is not enrolled in this course.")

    existing = db.query(Attendance).filter_by(session_id=session_id, student_id=student_id).first()
    if existing:
        if existing.status == "present":
            return existing, False  # duplicate, already marked
        existing.status, existing.confidence = "present", confidence
        existing.method, existing.marked_at = method, datetime.utcnow()
        db.commit()
        return existing, True

    record = Attendance(
        session_id=session_id,
        student_id=student_id,
        status="present",
        confidence=confidence,
        method=method,
    )
    db.add(record)
    db.commit()
    return record, True


def close_session(db, session_id: int):
    """End a session and mark every enrolled student without a record as absent."""
    session = db.get(ClassSession, session_id)
    if not session:
        raise AttendanceError("Session not found.")
    if not session.is_active:
        raise AttendanceError("Session already ended.")

    enrolled_ids = [
        e.student_id for e in db.query(Enrollment).filter_by(course_id=session.course_id)
    ]
    marked_ids = {
        a.student_id for a in db.query(Attendance).filter_by(session_id=session_id)
    }
    absent = 0
    for sid in enrolled_ids:
        if sid not in marked_ids:
            db.add(Attendance(session_id=session_id, student_id=sid,
                              status="absent", confidence=None, method="auto_absent"))
            absent += 1
    session.is_active = False
    session.ended_at = datetime.utcnow()
    db.commit()
    return absent
