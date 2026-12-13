# IntelliAttend - AI-Powered Biometric Attendance Management System

Face + voice recognition attendance with QR course enrollment, a Flask API, an HTML/CSS/JavaScript UI,
Supabase (PostgreSQL) storage and an analytics layer that predicts attendance risk.

## Architecture

```
Teacher Portal / Student Portal
            |
     Frontend (HTML/CSS/JS)       frontend/index.html, style.css, app.js
            |  HTTP / JSON (fetch)
     Backend (Flask)              backend/app.py (also serves the frontend)
            |
  +---------+----------+-------------------+
  | Face AI | Voice AI | QR Enrollment     backend/services/
  | OpenCV, | Librosa, | qrcode + OpenCV
  | dlib    | Resemblyzer
  +---------+----------+-------------------+
            |
  Biometric processing (embeddings + similarity matching)
            |
  Attendance engine (present/absent, time, confidence, no duplicates)
            |
  Supabase PostgreSQL (users, courses, enrollments, biometrics, sessions, attendance)
            |
  Analytics (attendance %, history, trends, risk score, anomalies, recommendations)
            |
  Teacher dashboard / Student dashboard
```

## Features

- Teacher: create courses, show a QR code, start/end sessions, scan a classroom photo
  (recognises many faces at once), live attendance table, class reports, CSV export,
  low-confidence anomaly flags.
- Student: join a course by QR or code, register face and voice, check in with face
  (plus optional spoken "Present"), personal dashboard with risk level, trend and advice
  such as "Attend the next 5 classes to reach 75%".
- Duplicate-proof attendance (unique per student and session), absent students are
  filled in automatically when a session ends.
- Only embeddings are stored - never raw photos or audio.

## Setup

1. Python 3.10+ and, for `dlib`, CMake plus a C++ compiler
   (Ubuntu: `sudo apt install build-essential cmake`; Windows: Visual Studio Build Tools + `pip install cmake`).
2. Install:
   ```bash
   python -m venv venv && source venv/bin/activate   # Windows: venv\Scripts\activate
   pip install -r requirements.txt
   ```
3. Configure: `cp .env.example .env`
   - Supabase: create a project, run `schema.sql` in the SQL editor (optional, the app also
     creates tables), then set `DATABASE_URL` in `.env`.
   - No Supabase? Leave `DATABASE_URL` unset and a local SQLite file is used.
4. Run from the project root (one command - Flask serves both the API and the UI):
   ```bash
   python -m backend.app
   ```
   Open http://127.0.0.1:5000 in your browser.

## Demo flow (for your viva)

1. Register a teacher and two students.
2. Teacher: create a course, open its QR.
3. Student: join with the QR or code, register face (and voice).
4. Teacher: start session. Student: Mark Attendance with camera.
5. Teacher: end session, open Reports. Student: view dashboard and risk advice.

## REST API summary

| Method | Endpoint | Role |
|---|---|---|
| POST | /api/auth/register, /api/auth/login | any |
| POST/GET | /api/courses | teacher / any |
| GET | /api/courses/<id>/qr | teacher |
| POST | /api/courses/join | student |
| POST | /api/biometrics/face, /voice | student |
| POST | /api/sessions/start, /api/sessions/<id>/end | teacher |
| POST | /api/attendance/mark | student |
| POST | /api/attendance/scan | teacher |
| GET | /api/analytics/student, /api/analytics/course/<id> | student / teacher |

## Notes

- Risk rules: >= target+10% Low, >= target Medium, below target High (target = `ATTENDANCE_TARGET`, default 75).
- Classes needed to reach the target: `ceil((t*total - present) / (1 - t))`.
- Tune `FACE_DISTANCE_THRESHOLD` (lower is stricter) and `VOICE_SIMILARITY_THRESHOLD` (higher is stricter).
- Voice matching alone is spoofable by recordings; face + voice together is stronger. Add liveness
  detection (blink/head-turn challenge) as a future improvement.
- Browsers only expose the camera and microphone on `localhost` or HTTPS. To test from a phone, serve the app over HTTPS (for example with an ngrok tunnel).
- Do not upload real biometric data to a public GitHub repo.

## Before launch

Run `python scripts/prelaunch_check.py` and work through `LAUNCH_CHECKLIST.md`. It covers the custom domain, favicon,
privacy policy (`/privacy`) and terms (`/terms`) pages, and the design rules for this site.

## Future work

Liveness detection, Supabase Row Level Security, email alerts for at-risk students, ML-based risk prediction.
