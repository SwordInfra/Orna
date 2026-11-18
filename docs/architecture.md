# WebLibrary Architecture

## Core invariants

1. Never replace Edge/Chrome's native PDF renderer. Never inject into the built-in PDF extension, attach a debugger, or parse PDF bytes.
2. **Only explicit user interaction may enroll a PDF.** Merely opening/browsing a PDF must not record it or create reading history.
3. Once a user removes a book, reopening that PDF must not re-add or track it without another explicit enrollment.
4. Support both online (HTTP/HTTPS) and local (`file://`) PDFs; distinguish the sources in the bookshelf.

## Implementation

- Manifest V3 background service worker imports the pure URL, enrollment, and visit helpers in `src/core.mjs`.
- `src/popup.html` displays the current PDF state and offers **Add Current PDF** only when a PDF URL can be recognized. A shelf is chosen at enrollment.
- `src/library.html` includes an explicitly submitted online PDF URL form and source filters. For local PDFs, users open the local PDF in Edge/Chrome and then use the toolbar add action.
- The popup and bookshelf send commands through `chrome.runtime.sendMessage`. The service worker serializes **all writes** to `chrome.storage.local` to avoid lost concurrent updates.
- Browser tab navigation and activation events **only update metadata for tracked, enrolled URLs**; untracked URLs never create a book.
- A periodic alarm estimates reading time only for a previously enrolled PDF in the focused window when the browser isn't idle. The same tracked PDF must be present in consecutive samples before time is added.
- **Continue Reading** opens the original URL with `chrome.tabs.create({url})`; the browser's native PDF restoration feature determines the position.

## Legacy migration

The first prototype automatically collected PDF URLs. On upgrade, entries without the explicit `tracked: true` marker are deleted from the metadata store. These automatically collected entries are **not grandfathered in as enrolled**.

## Out of scope and risks

- No automatic current page, PDF percentage, precise scroll restore, user accounts, or server.
- Tab URLs need file URL access in Edge/Chrome settings for local PDFs; a file rename breaks the saved path.
- Toolbar auto-detection currently matches URL paths ending in `.pdf`; explicit online URL entry can accept extension-less HTTP(S) endpoints without verifying content.
- Approximate time cannot guarantee perfect accounting for rapid tab switches or browser shutdown.
- A future storage schema migration and rename/delete shelf handling need separate tests before production release.
