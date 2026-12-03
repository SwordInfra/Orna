# Orna Pro trial welcome (private local preview)

From the repository root, run `python3 -m http.server 8081 --bind 127.0.0.1` and open http://127.0.0.1:8081/previews/pro-trial/ . The preview shares the current Orna icon, theme variables and welcome styles. The theme switch is for design review.

The proposed welcome step offers a seven-day Pro trial after the normal first-run permission flow, or allows the user to continue with Free. Both trial and skip controls are disabled in the preview; no account, trial, payment or permission action is performed. The production welcome and manifest are untouched, and the CRX builder includes only src, vendor and _locales, not this directory.

Before release: integrate with authoritative account/trial eligibility, login, explicit activation, permissions and entitlement checks; localize in all supported languages; add end-to-end tests. Do not move into runtime or bump the version until the backend commercial feature is ready and approved.
