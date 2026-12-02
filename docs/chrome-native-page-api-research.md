# Native PDF page acquisition research (#86)

Research only; no production permissions, behavior, or version changes.
The objective is an exact current page from Chrome's native viewer, not a
screenshot recognizer, replacement viewer, or protected-frame access.

## Verified evidence

- [Chrome 158 viewport bridge](https://github.com/SwordInfra/Orna/actions/runs/46822265526):
  full-page local and HTTP PDFs, same-origin embed and iframe, pages 2→5→3.
  No viewport messages or verified page values in the isolated-world probe.
- [Stable/Dev automation](https://github.com/SwordInfra/Orna/actions/runs/46834347696):
  Chrome 158.0.8127.36 Stable and 160.0.8171.0 Dev. Ordinary unpacked
  extensions had no automation.getTree binding. Both local fixtures completed
  2→5→3; both online fixtures observed absent API at page 2 and subsequently
  timed out scrolling to page 5. The workflow failed on that unrelated
  scroll assertion, not because a supported API returned an incorrect page.
  The current [manifest feature definition](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/extensions/common/api/_manifest_features.json)
  explicitly restricts automation to trusted allowlisted/component extensions.
  Older Dev-channel documentation does not establish current access.
- The [native PDF engine](https://chromium.googlesource.com/chromium/src/+/main/pdf/pdf_view_web_plugin.cc)
  already exposes GetMostVisiblePageIndex internally. This does not establish
  an extension-facing binding.
- The [viewer scripting bridge](https://chromium.googlesource.com/chromium/src/+/lkgr/chrome/browser/resources/pdf/pdf_viewer_base.ts)
  emits viewport geometry, not an explicit page index. A supplementary
  MAIN-world experiment on ordinary same-origin embedder HTML tests whether
  the normal message bridge is exposed there. No protected frame injection.
- [mimeHandler](https://developer.chrome.com/docs/extensions/reference/api/mimeHandler)
  hands the stream to a third-party handler; fallback to the native handler
  unloads the handler page. It is not a native page observation API.

## Proposed upstream read-only API (not implemented)

Request an extension API such as `browser.pdf.getReadingPosition(tabId)`.
For an authorized tab showing a top-level native PDF, return the one-based
current most-visible page (matching the native toolbar) and optionally the
page count. Return null if loading, unavailable, or not a native PDF.
Reject unauthorized tabs and respect revoked host/file permissions.
Do not expose PDF bytes, page text, screenshots, frame handles, or private
APIs. Bind the reply to the tab's current document and reject stale results
after navigation. An optional future page-change event could avoid polling.

Browser-side implementation can use the existing PDF document helper / engine
page query and verify that its semantics match the native toolbar, including
two-page and partial-page layouts. Test backward/forward navigation, local and
HTTP documents, tab isolation, navigation races and permission revocation.

This is an internal proposal for review, not an existing Chrome API or a
submitted upstream request. See [Chrome feature request guidance](https://developer.chrome.com/docs/extensions/support/request-feature).
