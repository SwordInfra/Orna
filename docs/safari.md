# macOS Safari support (experimental)

Tracking issue: [#126](https://github.com/SwordInfra/Orna/issues/126).

## Development build

The Safari payload is derived from the shared Chromium manifest and the same runtime
files. It is intentionally excluded from release and installer publication. Use a
separate, new directory:

```sh
mkdir -p dist
node scripts/build-safari-payload.mjs dist/safari
```

In Safari 18.4 or later enable developer features, then use Add Temporary
Extension to select the generated folder. Safari 26.3.1 is the device used in
the original native PDF prototype. This is not a supported production version
matrix or a guarantee that this build works on any particular Safari release.

## Foundation and API audit

| Capability | Experimental build |
| --- | --- |
| Browser identity | macOS Safari distinct from Chrome and Edge; no Chromium extension settings URL |
| Manifest | MV3 module service worker; removes Chromium-only file scheme, idle, offscreen, identity and native messaging permissions; adds scripting |
| Host permissions | Retains existing HTTP(S) authorization flow; real Safari grants and persistence still need device testing |
| Native PDF progress | No capture adapter enabled yet; never uses Chrome screenshot matching or Edge private storage |
| File access | Chromium-specific toggle is not required at onboarding; absence of that API does not imply local file byte access |
| Covers | Existing offscreen renderer fails safely if unavailable; a Safari-compatible rendering context is a follow-up |
| Reading duration | Skips sampling if idle or session storage API is absent; does not invent foreground reading time |
| Account | Missing identity API yields existing authorization failure; Safari OAuth redirect/PKCE flow and server compatibility are follow-ups |
| Alarms / tabs / storage / lifecycle | Shared APIs retained; actual browser behavior and service-worker wakeup need device validation |
| Installation | Temporary developer build only; no native runtime dependency |

## Next steps

Port the V2.1 native PDF geometry model into a focused adapter. Verify automatic
layout, page counts, actual scroll positions, native zoom and long-document error.
Two scrollbars are visually acceptable only if internal scroll cannot silently
corrupt progress. Read local PDF bytes and verify permissions rather than assuming
that script injection proves byte access. Restore via `#page=N` and reconcile
outer scroll after layout before saving; reuse the portable page-only progress
and cloud synchronization contracts. Do not depend on Orna.app or a custom PDF
viewer. Keep official installation and production publication disabled until
real Safari acceptance tests pass.

References: [Apple browser compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility),
[temporary extension installation](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension).
