# WebLibrary

**WebLibrary** is a local-first PDF bookshelf extension for Microsoft Edge and Google Chrome. It does **not** replace or inject into the browser's native PDF viewer.

## Explicit enrollment only

**Opening a PDF never adds it to your bookshelf.** WebLibrary watches only documents you deliberately add using an extension action. After enrollment it records last opened time, approximate foreground reading time, and how often you return. Removing a book stops tracking; opening it again does not re-add it.

WebLibrary supports two sources:

| Source | How to add | Continue reading |
| --- | --- | --- |
| **Online PDF** (`https://` / `http://`) | Open `example.com/book.pdf`, click WebLibrary → **添加当前 PDF**; or paste an online PDF URL in the bookshelf | Open the saved PDF URL in the browser's built-in viewer |
| **Local PDF** (`file://`) | Enable the extension's **Allow access to file URLs**, open the local PDF in the browser, click WebLibrary → **添加当前 PDF** | Open the same local file URL using the built-in viewer |

You can pick the destination shelf when adding from the toolbar; each book belongs to exactly one shelf. The bookshelf supports shelf creation, search, source filtering, moving books, and removing records.

## Install (unpacked)

1. In Edge / Chrome, open `edge://extensions` or `chrome://extensions`, then enable **Developer mode**.
2. Choose **Load unpacked** and select this repository root (it contains `manifest.json`).
3. **For local PDF files**, enable **Allow access to file URLs** for WebLibrary in extension details.
4. In Edge, enable its built-in **Open PDFs to last viewed location when you reopen files** setting.
5. Open a PDF in the **default browser viewer**, click the WebLibrary toolbar icon, choose a shelf, and click **添加当前 PDF**.
6. Open the bookshelf to see **online** and **local** PDFs, or paste a direct online PDF URL in the bookshelf to add explicitly.

## Data/privacy

- Only user-enrolled PDF URLs are stored and tracked.
- Stored fields: original URL, title, source type, shelf, enrollment date, last visited date, approximate reading time, open count.
- All metadata is stored locally via `chrome.storage.local`. There is **no backend, login, or file upload**. PDF bytes are never copied or parsed.
- The prototype's **previous auto-collected records** are discarded on migration to explicit enrollment; add any desired PDF again using the new action.
- Local URLs can contain private file paths; online links may contain sensitive query parameters. They are kept in the local browser profile.
- Removing a record does not delete or modify the original file. Reopening it does not re-enroll it.

## Design constraints

- **Edge** restores the PDF's last viewed position; WebLibrary does not retrieve page numbers or precise scroll offsets. Chrome's resume behavior must be validated separately.
- An explicit toolbar enrollment currently requires a `.pdf` pathname. An online URL without `.pdf` can be added manually in the bookshelf, but the current prototype does not verify its MIME type.
- Browser file URL permissions are required for local PDFs and may be controlled by browser policy. A file moved/renamed to another path may not reopen via its saved URL.
- Reading time is estimated from periodic checks while the browser window and registered PDF tab are active; it is not exact.
- Data is profile-local, not synced between devices.

## Development

Requires Node.js 22 or newer:

```bash
npm run check
npm test
```

See [architecture](docs/architecture.md) and [roadmap](docs/roadmap.md). This is a prototype and still needs a real-browser Edge smoke test.
