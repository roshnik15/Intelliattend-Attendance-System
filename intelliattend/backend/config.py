"""Central configuration, read from environment variables (.env supported)."""
import os

from dotenv import load_dotenv

load_dotenv()

# Supabase: paste the PostgreSQL connection string from
# Project Settings -> Database -> Connection string (URI).
# Falls back to a local SQLite file so the project runs with zero setup.
DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///intelliattend.db")
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

SECRET_KEY = os.getenv("SECRET_KEY", "change-me-in-production")
TOKEN_MAX_AGE_SECONDS = int(os.getenv("TOKEN_MAX_AGE_SECONDS", 60 * 60 * 12))

# Biometric thresholds
FACE_DISTANCE_THRESHOLD = float(os.getenv("FACE_DISTANCE_THRESHOLD", 0.50))  # lower = stricter
VOICE_SIMILARITY_THRESHOLD = float(os.getenv("VOICE_SIMILARITY_THRESHOLD", 0.75))  # higher = stricter
REQUIRE_VOICE = os.getenv("REQUIRE_VOICE", "false").lower() == "true"

# Analytics
ATTENDANCE_TARGET = float(os.getenv("ATTENDANCE_TARGET", 75.0))
LOW_CONFIDENCE_FLAG = float(os.getenv("LOW_CONFIDENCE_FLAG", 0.55))

BACKEND_HOST = os.getenv("BACKEND_HOST", "127.0.0.1")
BACKEND_PORT = int(os.getenv("BACKEND_PORT", 5000))

# Legal pages (/privacy and /terms). Set these in .env before launch.
# scripts/prelaunch_check.py fails while any of them is empty.
OPERATOR_NAME = os.getenv("OPERATOR_NAME", "")
CONTACT_EMAIL = os.getenv("CONTACT_EMAIL", "")
GOVERNING_LAW = os.getenv("GOVERNING_LAW", "")          # e.g. "the laws of India"
EFFECTIVE_DATE = os.getenv("EFFECTIVE_DATE", "")        # e.g. "1 November 2026"
RETENTION_PERIOD = os.getenv("RETENTION_PERIOD", "")    # e.g. "until the end of the academic year plus 12 months"
