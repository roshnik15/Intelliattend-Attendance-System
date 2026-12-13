"""Pre-launch checklist. Run from the project root:  python scripts/prelaunch_check.py

Exits with a non-zero status while anything is unfinished, so it can also run in CI.
"""
import os
import re
import socket
import sys
from pathlib import Path
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from dotenv import load_dotenv  # noqa: E402

load_dotenv(ROOT / ".env")

failures, warnings = [], []


def fail(msg):
    failures.append(msg)


def warn(msg):
    warnings.append(msg)


# ---------------------------------------------------------------- 1. config
for var in ("OPERATOR_NAME", "CONTACT_EMAIL", "GOVERNING_LAW", "EFFECTIVE_DATE", "RETENTION_PERIOD"):
    if not os.getenv(var, "").strip():
        fail(f"{var} is empty. The privacy policy and terms pages show it.")

if os.getenv("SECRET_KEY", "change-me-in-production") in ("", "change-me-in-production", "replace-with-a-long-random-string"):
    fail("SECRET_KEY is still the default. Generate one: python -c \"import secrets; print(secrets.token_hex(32))\"")

if not os.getenv("DATABASE_URL", "").startswith("postgresql"):
    warn("DATABASE_URL is not a PostgreSQL URL. SQLite is fine for development, not for production.")

# Custom domain
site = os.getenv("SITE_URL", "").strip()
if not site:
    fail("SITE_URL is empty. Set it to your custom domain, for example https://attend.example.com")
else:
    u = urlparse(site)
    host = u.hostname or ""
    if u.scheme != "https":
        fail("SITE_URL must start with https:// (camera and microphone need HTTPS).")
    if host in ("localhost", "127.0.0.1") or host.endswith((".ngrok.io", ".ngrok-free.app", ".onrender.com",
                                                          ".herokuapp.com", ".vercel.app", ".netlify.app")):
        fail(f"SITE_URL points to {host}, which is not a custom domain.")
    else:
        try:
            socket.gethostbyname(host)
        except OSError:
            fail(f"The domain {host} does not resolve in DNS yet.")

# ----------------------------------------------------------------- 2. files
for rel in ("frontend/assets/favicon.ico", "frontend/assets/favicon.png", "frontend/assets/apple-touch-icon.png",
            "backend/templates/privacy.html", "backend/templates/terms.html"):
    if not (ROOT / rel).is_file():
        fail(f"Missing file: {rel}")

index = (ROOT / "frontend/index.html").read_text(encoding="utf-8")
for needle, what in (('rel="icon"', "favicon link"), ('href="/privacy"', "Privacy Policy link"),
                     ('href="/terms"', "Terms link")):
    if needle not in index:
        fail(f"frontend/index.html is missing the {what}.")

# --------------------------------------------------------------- 3. content
files = [p for pat in ("frontend/*.html", "frontend/*.css", "frontend/*.js", "backend/templates/*.html")
         for p in ROOT.glob(pat)]
emoji = re.compile("[\U0001F300-\U0001FAFF☀-➿⭐⭕️✅❌]")
rules = [
    (re.compile(r"gradient\s*\(", re.I), "gradient"),
    (re.compile(r"@keyframes|animation\s*:|transition\s*:", re.I), "animation or transition"),
    (re.compile(r"mousemove|IntersectionObserver|addEventListener\(\s*['\"]scroll", re.I), "cursor or scroll effect"),
    (re.compile(r":hover[^{]*\{[^}]*(background|filter|transform|opacity)", re.I), "hover fill/shift"),
    (re.compile(r"made with|powered by|built with|lorem ipsum", re.I), "badge or placeholder copy"),
    (re.compile(r"testimonial|trusted by|customers love|happy users|\b\d[\d,]*\+? (users|students|schools|customers)\b", re.I),
     "review or counter style copy"),
    (emoji, "emoji"),
    (re.compile("[—–]"), "em or en dash"),
]
for path in files:
    text = path.read_text(encoding="utf-8")
    for rx, label in rules:
        m = rx.search(text)
        if m:
            line = text.count("\n", 0, m.start()) + 1
            fail(f"{path.relative_to(ROOT)}:{line} contains {label}.")

# ------------------------------------------------------------------ report
for w in warnings:
    print("WARN ", w)
for f in failures:
    print("FAIL ", f)
if failures:
    print(f"\n{len(failures)} item(s) to fix before launch.")
    sys.exit(1)
print("All checks passed. Do the manual items in LAUNCH_CHECKLIST.md, then launch.")
