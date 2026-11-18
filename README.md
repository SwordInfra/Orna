# WebLibrary

**WebLibrary** is a local-first PDF bookshelf extension for Microsoft Edge and Google Chrome. It **does not replace, render, or intercept the browser's built-in PDF reader**.

Edge already offers native **restore last viewed position** for PDFs. WebLibrary complements that with a bookshelf, recent reading history, and an approximate foreground reading-time estimate.

## MVP

- Automatically add PDF documents opened from HTTP(S) or local `file://` addresses (when the user enables file URL access).
- Organize books into shelves; each book has one shelf.
- Search by title or source URL; show last-read date, open count, and approximate reading time.
- Continue reading opens the original PDF URL so **Edge**, not WebLibrary, restores the position.
- All metadata stays in `chrome.storage.local`; PDF bytes are never copied or uploaded.

## Install in Edge or Chrome

1. Open `edge://extensions` or `chrome://extensions` and enable **Developer mode**.
2. Choose **Load unpacked** and select this repository root (containing `manifest.json`).
3. In extension details, enable **Allow access to file URLs** for local PDF discovery.
4. In Edge, enable the built-in setting **Open PDFs to last viewed location when you reopen files**.
5. Open a PDF normally, then click the extension icon and **打开我的书架**.

No additional PDF renderer is installed.

## Limitations

- Native PDF page number, precise scroll location, and reading percentage **cannot be read** via standard extension APIs. Restoration is delegated to the browser.
- Chrome native resume behavior still needs separate verification. Edge is the primary target.
- A PDF URL is currently detected when its pathname ends in `.pdf`; extension-less PDF endpoints are not yet supported.
- Reading-time estimate only counts periodic samples when a PDF tab is foreground, the window is focused, and the user is active; it is not exact.
- Data is browser-profile local. For `file://` documents the stored URL may contain a private filesystem path. Removing a record does not delete the PDF; reopening it may re-add the record.

See [architecture](docs/architecture.md) and [roadmap](docs/roadmap.md).

## Status

Initial prototype. Validate in a real Edge installation before release.
