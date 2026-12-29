# Security Policy

Please **do not** report security vulnerabilities in public GitHub issues or pull requests.

Email `security@sibylline.group` with reproduction details, affected file paths, and impact. We will acknowledge receipt within 48 hours.

## Note on Test Bacs & Open Banking Artefacts

All Bacs Standard 18 files, `AUDDIS`/`ADDACS`/`ARUDD` payloads, and UK Open Banking (`PISP`/`VRP`) messages emitted by this reference implementation use **synthetic test Service User Numbers (`SUN`) and non-production keys**. They must never be submitted directly to live Bacs/Vocational clearing bureaus without formal Bacs Bureau / FCA PISP authorisation and commercial onboarding.
