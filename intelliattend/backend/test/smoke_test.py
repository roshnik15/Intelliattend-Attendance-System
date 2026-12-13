"""Basic live-server smoke test for IntelliAttend.
Run after starting the Flask app: python tests/smoke_test.py
Optional: python tests/smoke_test.py http://127.0.0.1:5000
This checks availability/static delivery only; it does not replace role-based manual tests.
"""
import json
import sys
import urllib.error
import urllib.request

BASE = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:5000").rstrip("/")
CHECKS = [
    ("home page", "/", None),
    ("JavaScript bundle", "/app.js", b"function render()"),
    ("stylesheet", "/style.css", b"--primary"),
]
failed = False
for label, path, expected in CHECKS:
    try:
        with urllib.request.urlopen(BASE + path, timeout=8) as response:
            body = response.read()
            ok = response.status == 200 and (expected is None or expected in body)
        print(f"{'PASS' if ok else 'FAIL'}  {label}: {path}")
        failed |= not ok
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        print(f"FAIL  {label}: {path} ({exc})")
        failed = True
try:
    with urllib.request.urlopen(BASE + "/api/health", timeout=8) as response:
        data = json.loads(response.read().decode("utf-8"))
        ok = response.status == 200 and data.get("status") == "ok"
    print(f"{'PASS' if ok else 'FAIL'}  API health: /api/health")
    failed |= not ok
except (urllib.error.URLError, TimeoutError, OSError, ValueError) as exc:
    print(f"FAIL  API health: /api/health ({exc})")
    failed = True
print("\nSmoke test passed." if not failed else "\nSmoke test failed. Check the server log and paths above.")
sys.exit(1 if failed else 0)
