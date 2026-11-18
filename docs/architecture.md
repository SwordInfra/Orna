# WebLibrary Architecture

## Invariant

Never replace Edge/Chrome's native PDF renderer. Do not inject into the built-in PDF extension, connect a debugger, or parse/copy document bytes.

## Design

- Manifest V3 background service worker observes `tabs.onUpdated` and `tabs.onActivated`.
- For each PDF URL, store title, canonical URL (without hash), first/last opened timestamps, open count, assigned shelf, and approximate time in `chrome.storage.local`.
- A periodic alarm samples the active tab of the focused window, conditional on browser idle state.
- The library page displays stored metadata and opens a book using `chrome.tabs.create({url})`. The browser controls PDF position restoration.
- No accounts, backend, sync, third-party scripts, or PDF content storage.

## Known engineering risks

- PDF endpoints without `.pdf` filenames are missed.
- Concurrent UI edits and background writes can race; introduce centralized storage mutations and a schema version before production.
- Extension records can be automatically recreated after removal if the same URL is reopened.
- Browser sleep and alarm timing mean reading time is necessarily approximate.
- Edge local PDF discovery requires user-granted file URL access.
