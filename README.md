# WebLibrary

**WebLibrary** is an opt-in PDF records extension for Microsoft Edge and Google Chrome. It adds lightweight organization to the **browser's native PDF reader**, without changing how you read.

## Two entry points

The toolbar popup and full-page interface use two tabs:

- **添加记录** (Add Record): add the currently opened PDF, a different opened PDF, or paste an online PDF URL. Choose a category from the custom dropdown; you can type a name into the same dropdown to create one. When creating a category in the popup while a PDF is active, category creation and enrollment (or reassignment of an existing record) are committed together, so the record is guaranteed to be in the new category.
- **我的记录** (My Records): a category-grouped, one-record-per-row list, with a first-page PDF thumbnail where available, local/online source, title, last opened date, approximate reading duration, category reassignment, Continue Reading, and Delete Record. The source selector shares the same custom dropdown style as the category selector. There is no duplicate Add Record button inside this tab.

The **最近浏览** (Recently Browsed) section is intentionally deferred; there is no third tab. It may be added later as a filter inside My Records.

**Opening a PDF does not add it.** Only user-enrolled records are tracked; removing a record stops tracking. URL matching is used to avoid re-enrolling the same PDF path/link.

## Install as an unpacked extension

1. Open `edge://extensions` or `chrome://extensions`, switch on Developer mode, and choose **Load unpacked**.
2. Point to the checkout folder that contains `manifest.json`.
3. To add a local PDF, enable **Allow access to file URLs** for WebLibrary under extension details.
4. Open a local or online PDF using the built-in browser reader, click WebLibrary, select or create a category, then **添加当前记录**. Alternatively, paste an online URL under Add Record.
5. Open **我的记录** to search, filter, reorganize, reopen, or remove records.

In Edge, enable **Open PDFs to last viewed location when you reopen files**. WebLibrary simply reopens the saved original URL, letting Edge restore its position. No debugger or replacement viewer is involved.

## PDF first-page thumbnails

When an explicitly enrolled PDF is added, WebLibrary automatically schedules a background task to create a small thumbnail of page 1 using a bundled copy of [Mozilla PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0); the built-in browser reader is **never replaced**.

- For online PDFs, Edge/Chrome may ask for permission to read that site's PDF URL. Declining **does not prevent adding the record**. A cover cannot be generated automatically without this permission; open **我的记录** and click **授权生成** to grant it later.
- For local PDFs, the extension's **file URL access** setting is necessary.
- The PDF is temporarily read in an isolated offscreen extension document for generating a thumbnail; **only a small JPEG cover is persisted** in local IndexedDB, not the PDF itself. Closing the toolbar popup no longer interrupts cover generation. A background status of generating / ready / failed is visible in **我的记录**.
- Huge PDFs (over 96 MiB), password-protected documents, restricted downloads, some sites requiring cookies or disallowing cross-origin access, and other errors may produce a generic placeholder instead. The My Records page offers **生成封面** to retry with permission.
- Some online sources with login, redirects or restrictive access rules may still fail to generate covers. Failed covers report an error on the record row and can be retried.
- Online PDF URLs without a `.pdf` suffix can be added manually, but the extension does not guarantee that they actually return PDF contents.

## Local-only privacy

All records are user-selected. Metadata stays in `chrome.storage.local` (including the original URL/file path). Cover JPEGs are stored locally in IndexedDB. The extension does not upload file contents, inspect untracked PDFs, or connect to any cloud backend.

The former prototype's implicitly auto-collected entries are dropped by the existing opt-in migration; all explicit records and their assigned categories remain intact. The old default category name `Reading` becomes `未分类` (Uncategorized).

## Development

Node.js 22+:

```bash
npm ci
npm run check
npm test
```

See [architecture](docs/architecture.md) and [roadmap](docs/roadmap.md). GUI verification in real Edge/Chrome is still necessary before publishing.
