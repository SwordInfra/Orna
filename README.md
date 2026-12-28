# Orna

<img src="src/assets/icon-128.png" width="64" height="64" alt="Orna logo">

**Orna** brings a PDF reader and a library for saved webpages and PDFs to Google Chrome and Microsoft Edge.

## Reading PDFs

A standalone PDF opens in **Orna Reader** when the browser routes PDF documents to the extension. The address bar keeps the original web address or local file path. PDFs embedded in webpages keep their usual viewer.

- With site or file access, the tab follows the title in your library, including renames. For an unsaved PDF, the tab shows its filename without the extension.
- Press **Ctrl+F** or **⌘F** to search. Use **Enter** and **Shift+Enter** to move between matches and **Esc** to return to the document.
- Read without signing in. Opening a new PDF does not save it, track your progress or upload the file. Use the Orna toolbar button to add it to your library.
- Select **Continue reading** to return to a saved PDF. Orna Reader is available to guests and to Free, Plus and Pro accounts. It records progress directly from the document.
- Orna requires the public PDF handler in Chromium 151 or later. Enable file URL access for local files. A cloud copy has a SwordLab HTTPS address. Only Orna with access to that library can read the document. Opening the link without Orna shows a locked document notice.

See [how Orna Reader handles PDFs](docs/orna-reader.md#integrated-reader-activation).

[Orna for iPhone and iPad](ios/README.md) is a standalone, read-only client for internal testing.

## Version and support

Open Settings from the toolbar popup, the Reading Activity sidebar or the My records header. In Settings you can choose a language, manage access permissions and check the installed version under About. Choose System (default), Light or Dark under Appearance. The theme applies immediately to all open Orna extension pages and is saved locally. Orna Reader has separate paper colors. Website content keeps its own theme. Contact **SwordLab** at **dj@swordlab.dev** for support and feedback.

- [Privacy policy (Chinese and English)](src/privacy.html)
- [Third-party licenses](src/licenses.html)
- [Release notes](src/changelog.html)

These documents ship with the extension and work without a network connection. The About feedback link uses email.

## Appearance

Orna uses a violet brand palette derived from its purple icon. The popup, library, menus, About and Settings dialogs and packaged documents share CSS theme tokens; green success and red error states retain their semantic colors, and webpage/PDF covers retain their individual artwork.

On desktop, the library aligns its content with the first sidebar item. The light theme separates a low-saturation gray-violet viewport and sidebar from white content cards, with stronger violet selection and tinted empty states. The empty library uses a compact content card rather than a full-height white panel. The full library uses a branded sign-in action when signed out and a replay link for the interactive guide in an empty library; filtered-empty results remain a simple message. Dark appearance and flat record rows are retained.

## Getting started

After initial permissions and any trial offer, the first library visit opens a four-step interactive guide. Practice pinning Orna, saving a sample PDF, opening the full library and returning to page 12. In the toolbar popup, use the expand icon on either tab or **Open full bookshelf** under **My records**. The guide shows the appropriate Chrome or Edge control and the guest or signed-in home view.

The sample and its progress stay inside the demo. Closing, skipping or finishing returns to the same page. Existing installations do not receive the guide on update. Replay it from an empty library, empty recent reading or **About Orna → Getting started**. Manage permissions separately in Settings.

## Two entry points

The purple back action in Settings returns to the preceding library view. Account returns to My records, reusing the existing library tab and retaining its filters and scroll position. Settings keeps its own category navigation. Online PDF storage status icons sit immediately before the URL; long URLs are truncated without hiding the status or retry action.

The [toolbar popup](docs/record-views.md#toolbar-popup) keeps the same size as you switch between adding a record and browsing My records. Open the full library to see **Reading Activity** when signed in or **My records** as a guest.

- **添加记录** (Add Record): open a webpage or PDF in the browser and use the Orna toolbar popup to add it, choose or create a category, or paste another HTTP(S) URL in the popup.
- **我的记录** (My Records): a single, paginated list ordered by last open time by default, with editorial covers for webpages and a first-page PDF thumbnail where available, local/online source, title, last opened date, category reassignment, Continue Reading, Delete Record. The category dropdown includes record counts and a persistent Manage Categories action. Create, rename and delete categories in a modal; deleting a category moves its records to Uncategorized without deleting history or covers. The system Uncategorized category cannot be renamed or deleted. The source selector is displayed only inside a specific category and resets when the category changes. Use the pencil beside a title in the library or choose Rename from the popup’s ••• menu. Press Enter to save or Escape to cancel. Renaming preserves the record ID, URL, reading history, category and backup compatibility. There is no duplicate Add Record button inside this tab.

[Orna Reader](docs/orna-reader.md) can reopen saved PDFs from a size-limited local cache. It checks access and the file version first. Files without a reliable version are read from the current source.

**Opening a webpage or PDF does not add it.** Only user-enrolled records are tracked; removing a record stops tracking. URL matching is used to avoid re-enrolling the same PDF path/link.

## AI Chat in Orna Reader

Configure a model and API key under [Reader → AI model](https://swordlab.dev/console/orna/reading/#ai-model). Translation and AI Chat share these settings. Select **AI Chat** in the toolbar to open the right panel, or select PDF text and choose **AI Chat** to attach an editable question to a removable quotation. Enter sends a question and Shift+Enter adds a line.

- Pop out the panel to keep it above the PDF as you scroll. Drag the title bar to move it and any edge or corner to resize it. Use the dock button to return to the sidebar.
- In the sidebar, drag the left edge, bottom edge or bottom-left corner. The Reader remembers separate dimensions for the two layouts in the current tab. Drag the grip above the message field to change its height. Double-click the grip to restore automatic sizing or double-click a panel edge to reset its dimensions.
- Replies display Markdown as they arrive, including headings, lists, tables, quotations, highlighted code with a copy button, and common LaTeX expressions. Your questions and selected text stay literal. Remote images show alt text only. Formatting runs locally using the packaged libraries in `vendor/chat`. To reproduce them, run `npm ci` and `node scripts/build-chat-vendor.mjs --check`.

Only opening Chat starts a model request. The extension sends the provider a sanitized online source URL when available and limited page-numbered PDF.js excerpts. The initial reading note stays hidden. Follow-ups include recent turns, the question, any explicit quote and text from relevant pages, including a page named in the question. The extension never sends the PDF file, local path or cloud download link to the model. Images and scans without a text layer are not analyzed. Closing the panel stops pending work. The conversation stays in the tab until the document closes or account access ends.

## Reading status and smart views

The full library uses left navigation for My Records and Reading Activity. Settings uses its own fixed category navigation (General, Appearance, Access permissions, Cloud Sync, About) with a continuously scrollable right pane and synchronized active section. Back returns to the preceding library view. Cloud Sync links directly to the Orna Console for server-managed sync mode and PDF storage preferences; the extension retains local sync status and actions, grouped with the last successful sync time. Both access-permission rows show their current grant status separately from the Settings button; the content authorization dialog uses the primary brand button for Done. Both My Records interfaces provide All / Unread / Reading / Finished views, with counts. Full-page views combine with category and search filters; type filtering is available within a selected category. All matching records share one collection (no category sections), sorted by last reading time. The full library offers [list and card views](docs/record-views.md), with 10 and 24 records per page respectively. Changing any filter or view returns to page one. A record becomes Reading once it accumulates 30 seconds of measured foreground reading or an actual PDF observation reaches page 2 or later. Finished remains a deliberate user choice. Explicitly marking a record Unread starts a fresh evidence window without erasing prior reading history; another 30 seconds or a new observation beyond page one returns it to Reading. The displayed starting page and background PDF metadata do not count as actual reading.

## Reading activity

In Chrome and Edge, **Reading Activity** is the library home for signed-in Free, Plus and Pro accounts. **Recently read** shows up to four saved PDFs and webpages, ordered by [foreground reading or page changes](docs/reading-activity.md#library-home-and-recent-reading). When library sync is enabled, the same order follows you across devices after syncing. Select **Continue reading** on the most recent one or click another cover to resume. **View all** opens My records.

**Bookshelves** appears just below Recently read. Each stack shows up to three covers and the number of saved items in that category. Select a stack to browse four items at a time and click a cover to open it. Select **Bookshelves** to go back or **View all** to expand the category list.

**Reading overview** starts with this month. Switch to this week or this year to see reading time, days read, books read and books finished. The recent items, annual calendar and 30-day trend stay in place. Hover over a day or use the arrow keys to check its reading time.

Time and days come from account-wide summaries. Orna syncs daily reading time for signed-in users even when Cloud Sync is off. Book counts use the records currently in your library. Removing a record can change those counts while preserving the time you spent reading. Guests keep their progress locally and do not collect global reading statistics. See [how Reading Activity works](docs/reading-activity.md).

## Webpage covers

Webpages immediately receive an offline editorial cover (domain-stable palette, title and domain). Optional website access enables the background renderer to look for Open Graph/Twitter images, then article images, then a site icon. Suitable images are composed into a small locally cached JPEG in the same IndexedDB as PDF covers. Unavailable images, declined permission, private or dynamically rendered pages keep the offline design, without errors or repeated prompts. Only explicitly saved links are processed; requests omit credentials and do not follow redirects. Existing and synchronized records receive the offline design automatically; previously authorized sources are enriched in the background. The original records are unchanged.

## Direct distribution

- [CRX3 production distribution (Linux)](docs/crx-release.md)
- [Release notes authoring](release-notes/README.md)
- [Windows native uninstall acceptance](test/crx-windows-uninstall/README.md)

## Install and update

Install Orna from the [official Install page](https://swordlab.dev/products/orna/download/)
in Chrome or Edge on macOS or Windows. Follow the authorization and
installation steps for your system. The browser manages signed CRX updates
automatically. Keep the extension installed to preserve local data.

To add a local PDF and open it from the library, enable **Allow access to
file URLs** in the extension details.

## 安全升级与云端数据管理（重要）

官网安装的 Orna 由浏览器自动检查并安装签名更新，无需卸载。请勿清除扩展数据。

Orna 不再提供手动本地备份和导入功能。可在 [Orna Console → 数据管理](https://swordlab.dev/console/orna/data/) 下载账号留存的云端阅读元数据（阅读记录、类别、阅读状态及同步进度），不包含 PDF 文件或封面。导出的 JSON 用于数据可携带性，不支持重新导入。

Cloud Sync 仍为可选功能。正常原地升级保留当前账号和本地阅读库。换设备或重新安装前请确认需要保留的记录已完成云同步，并另行保管 PDF 原文件；未同步的本地记录在浏览器扩展数据丢失后无法通过 Orna 恢复。关闭同步不会因此删除留存的云端数据。

## Webpage bookmarks

- Save any supported HTTP/HTTPS webpage from the toolbar or by pasting its URL. No page access permission or content fetch is required for ordinary web records. The title of an open tab is used automatically; pasted links use the domain/path as a fallback.
- The same categories, URL deduplication, search, last visited time and reading-status detection work for both webpages and PDFs. Only explicitly saved records are tracked.
- The list offers **全部类型 / 网页 / 本地 PDF / 在线 PDF** filters. Opening a record first activates its existing tab across browser windows (the most recently used one when several match), without reloading or changing the current reading position. Only when no matching tab exists is a new tab opened. Webpages retain their full URL including query and fragment; a PDF page fragment selects a page without creating a separate record.
- Webpage URLs retain query parameters and fragments, including hash-based application routes. Distinct web fragments are treated as distinct links; PDF URL fragments are stripped as before.
- URLs with a .pdf pathname are recognized automatically. The browser can also send an `application/pdf` response to Orna Reader when the URL has no file extension.
- Legacy PDF records have no kind field and continue to be treated as PDFs.

## PDF first-page thumbnails

Prototype version 0.4.1 fixed an offscreen-rendering deadlock: display-mode PDF.js waits for animation frames that a hidden extension document does not receive. Covers now use print intent (render scheduling only; it does **not** print the PDF), and PDF.js cleanup uses the loading task's `destroy()` API. Old stuck/error states are recovered on extension startup; missing cached covers are recovered when opening My Records. Current-renderer failures remain visible with a manual retry action instead of retrying forever. The update preserves the existing extension ID, records and valid cached thumbnails.

The bundled PDF.js CMaps, fonts, ICC profile and decoding resources are local; the extension permits packaged WebAssembly for PDF image decoding, without enabling arbitrary JavaScript eval or downloading remote scripts. Local PDF cover generation still requires **Allow access to file URLs**; online covers require optional website access.


When you save a PDF, Orna uses a bundled copy of [Mozilla PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0) to generate a thumbnail of page 1.

- On first install, the guide asks for HTTP/HTTPS website access and links to the browser’s local file permission. Complete both steps to enter the library. Updates and browser restarts do not reopen the guide. Revisit it from **Settings → About → Getting started**.
- Use **Settings → Access permissions** to check grants. These control reading saved content from its source. Displaying a PDF stream supplied by the browser does not require an additional website grant.
- The PDF is temporarily read in an isolated offscreen extension document for generating a thumbnail; **only a small JPEG cover is persisted** in local IndexedDB, not the PDF itself. After adding a PDF, the same background job parses its total pages and saves them as soon as they are available, independently of thumbnail rendering or reading progress. A new record displays page 1 (and the actual total when available) without storing a fabricated progress observation; existing page positions are preserved. Older cached covers missing a total are backfilled automatically. Closing the toolbar popup no longer interrupts cover generation. A background status of generating / ready / failed is visible in **我的记录**.
- Huge PDFs (over 96 MiB), password-protected documents, restricted downloads, some sites requiring cookies or disallowing cross-origin access, and other errors may produce a generic placeholder instead. The My Records page offers **生成封面** to retry using already granted permissions.
- Some online sources with login, redirects or restrictive access rules may still fail to generate covers. Failed covers report an error on the record row and can be retried.

## Record privacy

All records are user-selected. With Cloud Sync off, record metadata stays in the local library. Cover JPEGs remain local in IndexedDB. The optional Orna Cloud mode synchronizes the reading catalog after explicit consent and online PDF pages; the catalog includes local PDF source paths so they can be restored after reinstallation. PDF total pages and thumbnails are synchronized with the catalog; webpage covers remain local. When Sync local PDFs is enabled, saved and authorized local PDFs and their reading pages are synced; after confirmed upload they remain local PDFs with a cloud-storage indicator and can also open from private cloud storage. The original source path is account-scoped catalog metadata; existing device-specific paths do not overwrite it, and local opening remains available when signed out or cloud access is unavailable. When Store online PDFs is explicitly enabled, authorized saved online PDFs may be archived in private cloud storage.

The former prototype's implicitly auto-collected entries are dropped by the existing opt-in migration; all explicit records and their assigned categories remain intact. The old default category name `Reading` becomes `未分类` (Uncategorized).

For the six web management pages, see [production console navigation](docs/page-benchmark.md#production-console-navigation).
See [substring search benchmarks](docs/page-benchmark.md#substring-search), [page performance benchmarks](docs/page-benchmark.md), [indexed library measurements](docs/page-benchmark.md#indexed-library-pages) and [incremental catalog sync measurements](docs/library-sync-benchmark.md).
For the toolbar popup, measure [PDF enrollment and the first visible records](docs/page-benchmark.md#popup-pdf-enrollment).
See [account-scoped IndexedDB library](docs/indexeddb-library.md) for migration, recovery, and single-record enrollment.

## Development

Node.js 22+:

```bash
npm ci
npm run check
npm test
# Optional full-browser integration test (also run in CI)
npx playwright install --with-deps --no-shell chromium
npm run test:browser
```

Selecting the current chapter again updates [Reader progress](docs/orna-reader.md#cross-device-operation-timestamps) even when the page number stays the same. Reopening a saved page preserves the time of your last reading action.

[Reader search](docs/orna-reader.md#search-and-foreground-reading-329) finds phrases across text fragments and moves between individual matches, including several on the same page. Reading time starts with foreground samples after the first page is visible.

In a saved PDF, select text to [highlight it](docs/orna-reader.md#pdf-highlights), change its color or remove it. Highlights save locally and sync only for PDFs already in your cloud bookshelf. The original PDF stays unchanged.

See [architecture](docs/architecture.md), [roadmap](docs/roadmap.md) and [Orna Reader development](docs/orna-reader.md). GUI verification in real Edge/Chrome is still necessary before publishing.

### Language

Orna supports English, Simplified Chinese, Traditional Chinese, and Japanese. By default it follows the browser UI language (including Chinese script and region variants; other languages fall back to English). Change the preference in **Settings → Language**. The setting is shared locally by the popup and library; switching reloads their views without changing saved titles, user categories, or reading data. The reserved Uncategorized category is translated for display only. The bilingual privacy policy remains available in both languages.

The full-page record list scrolls independently while its title, reading views, category and search controls stay visible. Very small windows use normal document scrolling to keep content reachable.

## Reading progress

Orna Reader restores the saved page of a library PDF. An explicit page anchor takes priority on first open. Progress updates come from the Reader view, without toolbar screenshots or access to a browser’s internal PDF database.

With [Cloud Sync](docs/cloud-progress.md) enabled, eligible saved progress can follow you to another device. A local PDF also needs an accessible file at the saved path or an available [cloud copy](docs/online-pdf-storage.md) to open on that device.

### Optional SwordLab account

Use **Sign in** in the popup or full library page to open the account page.
Sign-in and registration open in a normal tab in the same browser window,
not an independent authorization dialog. After signing in, Orna returns
directly to My Records. The Account page shows
only identity, account management and sign-out; all Cloud Sync controls are in
Settings, including device attachment and manual sync.
Registration, email verification, password recovery and login are hosted by
SwordLab at `https://swordlab.dev/account/`. A sign-in grants only the
SwordLab origin permission when necessary; all other HTTP/HTTPS access remains
optional. The extension never receives a password, and signing out does not
modify reading records.

Signed-in extensions renew
a session lease every minute, regardless of Cloud Sync mode. A full quota blocks
new sign-ins and links to [Console device management](https://swordlab.dev/console/orna/devices/).
Offline sessions retain local reading access and can regain a slot on reconnect.
Removing a device revokes its login without deleting its local library.
Unexpected product admission denial pauses cloud/device requests without
removing the account or local data; the existing Account retry control
rechecks access explicitly. Product activation remains on the website. See
[online device sessions](docs/online-device-sessions.md).

The deployment must allowlist the stable Edge/Chrome extension IDs; unpacked
test IDs require explicit allowlisting too. See [architecture](docs/architecture.md).

Orna Cloud (opt-in): see [library sync design](docs/cloud-library.md) and [progress sync design and automatic entitlement reconciliation](docs/cloud-progress.md), and [PDF storage and provider read transport](docs/online-pdf-storage.md).

## Web distribution on macOS and Windows

Install Orna through the [official Install page](https://swordlab.dev/products/orna/download/). The CRX3 channel uses browser-managed signed updates directly in the browser. A red dot beside **Settings** and **Software Update** indicates an available release. **Later** hides the outer dot for that version during the browser session. The reminder inside Settings stays until the update is installed. Open **Settings → Software Update** to discover the published version through the public read-only update endpoint
without login or consuming a native update check. **Update now** requests a browser-managed update and activates it when the package is ready, without reinstalling Orna. See [release operations](docs/crx-release.md) for availability and rollout gates.

- [Persistent data schema compatibility](docs/data-schema.md) — Schema V1 and migration policy.
- [Account-owned local library isolation](docs/account-library-isolation.md) — storage foundation and cutover gates.
- [Local record storage architecture](docs/architecture.md#local-record-storage-0026) — per-record persistence; 0.0.26 requires a clean reinstall.

- [Real Edge/Chrome upgrade retention acceptance](docs/upgrade-acceptance.md) — current Reader records, permissions, reload and restart.
- [Production synthetic cloud clear acceptance](docs/upgrade-acceptance.md#production-synthetic-cloud-clear) — protected, manual, fixture-only Console clearing. See [Clear all reading data](docs/reading-activity.md#clear-all-reading-data) for device scope and offline behavior.

### Web installation

The [Install page](https://swordlab.dev/products/orna/download/) guides Chrome and Edge users through a removable configuration profile on macOS or current-user authorization on Windows, followed by browser-managed CRX installation. The page verifies the running extension identity and version.

### CRX distribution acceptance

See [the macOS HTTPS acceptance harness](test/crx-acceptance/README.md) for the full-payload browser-native install and upgrade gate (#163).


### CRX3 production distribution (#164)

See [CRX distribution and release operations](docs/crx-release.md) for the
sole signed CRX3 production channel, public artifact layout, signing identity
configuration and staged activation. No previous distribution channel is published.

- [Subscription and trial onboarding](docs/subscription-ui.md) — gated first-run offer and account entitlement UI.

- [Commercial release acceptance and rollback](docs/commercial-release.md) — production evidence, remaining operational gates and incident handling.


### Library record presentation

List and card views share identity (cover, title and editable category), source (type, PDF cloud state, abbreviated address and exact-copy action), and reading (status, page, percentage, last opened) groups. Desktop keeps four cards per row; responsive layouts reflow the same groups. Full source addresses remain available in Details; a record without a source has no copy button. This UI-only change does not alter stored records or cloud sync.
