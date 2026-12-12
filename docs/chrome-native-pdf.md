# Chrome native PDF capabilities (#86)

Orna uses Chrome's built-in PDF viewer; it does not replace it, intercept PDF
rendering, require debugger permissions, or alter Chrome's native profile.

## API and source evidence

- [Chromium permission features](https://chromium.googlesource.com/chromium/src/+/main/chrome/common/extensions/api/_permission_features.json):
  `pdfViewerPrivate` is allowlisted for the built-in PDF viewer, not ordinary
  extensions.
- [Chromium PDF viewer](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/resources/pdf/pdf_viewer.ts):
  the viewer updates its current page from its internal viewport.
- [Chrome extension installation change](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ):
  official Chrome 137+ does not support the command-line unpacked-extension
  installation flag. The CI harness invokes Chrome’s own Load unpacked
  flow in a disposable profile. A test-only XDG FileChooser responder
  supplies the package directory inside an isolated D-Bus session;
  Chrome performs the actual installation and retains registration after
  restart. CDP is used only by the test driver, not in shipped code.

### Source review: native page persistence

The upstream desktop Chromium PDF viewer paths were reviewed on 2026-12-01
and compared with the Chrome 158 Linux observations below.

| Path | Finding |
| --- | --- |
| [pdf_viewer.ts](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/resources/pdf/pdf_viewer.ts) | `updateUiForViewportChange()` computes `pageNo_` from the most visible page and updates the controller/UI. LocalStorage access is for sidebar and two-up layout preferences, not per-document pages. `onBeforeUnload_()` protects unsaved edits and uploads. |
| [pdf_viewer_base.ts](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/chrome/browser/resources/pdf/pdf_viewer_base.ts) | `viewportChanged_()` calculates viewport geometry and sends an internal scripting message, not a durable document-page record. `updateProgress(100)` applies an instance-local last viewport position if present and parses the original URL; it does not retrieve an on-disk last-read page. |
| [pdf_viewer_private.idl](https://chromium.googlesource.com/chromium/src/+/main/chrome/common/extensions/api/pdf_viewer_private.idl) / [permission features](https://chromium.googlesource.com/chromium/src/+/main/chrome/common/extensions/api/_permission_features.json) | The API is explicitly restricted to the built-in viewer by allowlist. Internal viewport messaging is origin constrained, contains geometry rather than a supported page-number event, and is not a general third-party extension API. |

The reviewed paths show no Edge-style durable per-document reading-position
store. This is a scoped source review, not a proof of absence across every
Chrome version, platform, or session restoration mode. Coupled with the
real Chrome close/reopen and restart tests, it supports the following
product decision: **native automatic page capture is currently an Edge-only
capability; Chrome supports resume from already known progress**. Keep
`nativeProgress: null` for Chrome, preserve local/imported/cloud progress,
and do not request debugger permissions, infer pages from URL fragments,
inject into the privileged viewer, or replace it. Revisit only if a reliable
supported data source becomes available.

A PDF URL fragment is a requested starting position, not evidence that the
user read that page. Do not infer current progress from it. Chrome's adapter
currently exposes no native capture capability. Existing imported/cloud
progress remains usable and cannot be overwritten by invented observations.

## Real Chrome investigation

The `Linux Chrome native PDF acceptance` workflow installs Google Chrome
stable (not Chromium) and tests the signed-distribution layout with its
stable manifest key, local/online PDF and webpage enrollment, the identity
redirect API, actual PDF viewer page, scrolling vs tab URL, explicit
`#page=N` resume, reopen without a fragment, saved-progress restore, and
browser restart. The report records the exact browser version, observed
pages and relevant names in the isolated profile. The test driver alone
uses CDP to observe the viewer; the actual extension never gets that
privilege. Test PDFs are generated locally. This is not yet a claim about
all operating systems or a production cloud acceptance result.

### Verified result

[CI run 46572087473](https://github.com/SwordInfra/Orna/actions/runs/46572087473)
passed with Google Chrome 158.0.8127.36 and Orna 0.0.20.

- The distribution package installs as an enabled unpacked extension and
  remains enabled after a browser restart without reinstalling.
- Scrolling from page 6 to page 8 leaves the tab URL at `#page=6`.
- Reopening without a fragment starts at page 1, including after restart.
- Local and online PDFs honor explicit page fragments. Imported page 7
  is restored through Orna and preserved with its records after restart.
- The disposable profile contained no PDF-named persistence paths in the
  scan; this is not proof that every Chrome version lacks native storage.

This verifies installation, storage retention and resume, not automatic
capture of current Chrome PDF pages.

Workflow: [.github/workflows/linux-chrome-native.yml](../.github/workflows/linux-chrome-native.yml).
Remaining #86 work: verify authentication and cloud/R2 workflows and
upgrade retention in Chrome. Current-page acquisition research remains open under the pure-extension constraint. Cross-host and
dual-browser CI gates remain tracked by #87.


### Further pure-extension research

[Run 46593438764](https://github.com/SwordInfra/Orna/actions/runs/46593438764)
captured the actual toolbar with both test-only all-host access and activeTab
gestures. The numeric recognition prototype returned no verified page for
all 24 samples. Screenshot recognition and selected-text reverse lookup
are not pursued as product solutions.

The user requires a pure browser extension: no local helpers, native
messaging, OS accessibility permission, or replacement PDF viewer.
Chromium [commit cbc0bab](https://chromium.googlesource.com/chromium/src/+/cbc0babbd648da77206154a0677e455966278821)
explicitly blocks extension debugger attachment to internal PDF frames.
A test-only probe checks the public top-level tab accessibility tree,
normal scripting and webNavigation interfaces against actual viewer
ground truth. It does not attach to protected frames or bypass restrictions.
No new production permission is proposed or granted.


[Run 46595791190](https://github.com/SwordInfra/Orna/actions/runs/46595791190)
verified that the extension sees only the outer frame, its scrollTop stays
zero, and its top-level accessibility tree has five nodes without a page
control, for local and online PDFs. A follow-up tests the public
sessions API and outer history state, including closing and restoring
both a fragment-based and a fragment-free PDF after genuine scrolling.
Session restoration alone cannot serve as a page-number API.

### Initial visual adapter

The product prototype uses `activeTab` (no all-host screenshot grant), an
explicit per-tab opt-in in the popup and the existing 30-second foreground
reading alarm. Navigation, closing or browser restart ends the session.
Only recognized page metadata reaches the existing shared progress/sync
pipeline. No captured image is persisted or uploaded. Edge is unchanged.
Known glyphs were derived from synthetic Chrome 158 Linux screenshots; a
separate 12-sample capture set passed exact matching. Unknown scales,
themes, glyphs and hidden toolbars fail closed. macOS/Windows and HiDPI
are not yet verified. The actual-browser acceptance measures PNG capture,
decode, numeric recognition, and total elapsed time and RGBA buffer sizes.


## Automatic foreground tracking

Chrome uses the existing content-access authorization flow for an optional
`<all_urls>` grant, together with the browser's separate local-file toggle.
There is no per-tab switch or tracking mode setting. The 30-second reading
alarm selects only the focused, active, saved PDF, including authorized cloud
PDF aliases. Observations are session-local; after restart the next sample
re-establishes the baseline and never overwrites a newer imported/cloud page
without observing an actual page change. Permission revocation, navigation,
focus changes and unknown toolbar glyphs fail closed. No image is saved or
uploaded. Earlier activeTab-only releases retain their historical permission
declaration for upgrade compatibility; it is not requested or used by the
automatic implementation. Existing Chrome users who lack the new grant can
authorize through the existing Settings → Access permissions entry.

This phase changes automation, not recognition compatibility: the verified
1x dark toolbar templates remain unchanged. HiDPI and platform coverage are
separate follow-ups.
