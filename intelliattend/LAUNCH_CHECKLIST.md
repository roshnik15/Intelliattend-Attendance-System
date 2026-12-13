# Launch checklist

Run `python scripts/prelaunch_check.py` until it passes. It checks the items marked (auto).

## Must be done before launch

- [ ] Custom domain connected (auto: `SITE_URL` is https, not localhost or a free host name, and resolves in DNS).
  Point the domain's DNS at your host and enable HTTPS. Camera and microphone only work over HTTPS.
- [ ] Favicon in place (auto: `favicon.ico`, `favicon.png`, `apple-touch-icon.png` exist and are linked).
- [ ] No "Made with ..." badge anywhere (auto: scans for made with / powered by / built with).
- [ ] Privacy policy page at `/privacy` and terms page at `/terms`, linked in the footer of every page (auto).
- [ ] Legal values set in `.env`: `OPERATOR_NAME`, `CONTACT_EMAIL`, `GOVERNING_LAW`, `EFFECTIVE_DATE`, `RETENTION_PERIOD` (auto).
- [ ] A lawyer has reviewed both legal pages. The service handles biometric data, which is regulated
  (for example the DPDP Act 2023 in India, GDPR in the EU). The pages describe what the code does today and are a starting point.
- [ ] `SECRET_KEY` is a long random value and `DATABASE_URL` is your production PostgreSQL (auto).

## Design rules (auto where possible)

- No gradients, no hover color or fill changes on buttons, no animations or transitions, no scroll or cursor effects.
- No emoji icons, no em or en dashes, no testimonials, review quotes, customer counters or invented numbers.
- No generated photos used as proof or decoration.

## Manual items the script cannot see

- [ ] The two portal card images (`frontend/assets/teacher.jpg`, `student.jpg`) are generated illustrations and contain sample numbers
  (128 students, 96 present, 75.2%, 75%, 45 / 60). Replace them with plain graphics or your own photography.
- [ ] `bg.jpg` is a blurred picture of an earlier design. Replace it with a plain background if you want the page quieter.
- [ ] The logo tagline "AI POWERED ATTENDANCE SYSTEM" is part of the logo image. Keep or remove it as you prefer.
- [ ] There is no in-app account deletion or data export. The privacy policy tells users to email you, so be ready to act on those requests.

## Run in production

```
pip install -r requirements.txt
waitress-serve --listen=0.0.0.0:8000 backend.app:app
```

Put a reverse proxy or your host's HTTPS termination in front of port 8000.
