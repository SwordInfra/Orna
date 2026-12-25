# Orna

<img src="src/assets/icon-128.png" width="64" height="64" alt="Orna logo">

**Orna** is an opt-in webpage bookmarking and PDF records extension for Microsoft Edge and Google Chrome. It adds lightweight organization to the **browser's native PDF reader**, without changing how you read.

[Orna for iPhone and iPad](ios/README.md) is a standalone, read-only client for internal testing.

## Version and support

Both interfaces offer Settings in the header. Settings contains language, appearance, access permissions, and About (installed version and support information). Appearance offers System (default), Light, and Dark; changes are saved locally and applied immediately to all open Orna extension pages, including account, welcome and local documentation. Native browser PDF rendering and website content retain their own themes. Developer: **SwordLab**, contact and feedback: **dj@swordlab.dev**.

- [Privacy policy (Chinese and English)](src/privacy.html)
- [Third-party licenses](src/licenses.html)
- [Release notes](src/changelog.html)

These documents ship with the extension and work without a network connection. The About feedback link uses email.

## Appearance

Orna uses a violet brand palette derived from its purple icon. The popup, library, menus, About and Settings dialogs and packaged documents share CSS theme tokens; green success and red error states retain their semantic colors, and webpage/PDF covers retain their individual artwork.

The full-library Add Record and My Records cards share their outer edges and align with the first sidebar item on desktop. The light theme separates a low-saturation gray-violet viewport and sidebar from white content cards, with stronger violet selection and tinted empty states. The empty library uses a compact content card rather than a full-height white panel. The full library uses a branded sign-in action when signed out and a localized first-record action in an empty library; filtered-empty results remain a simple message. Dark appearance and flat record rows are retained.

## Two entry points

The full-page Settings and Account views share the same purple outlined **← My records** header action. It always returns to My Records, reusing the existing library tab and retaining the current record filters and scroll position when that tab remains open. Settings keeps its own category navigation. Online PDF storage status icons sit immediately before the URL; long URLs are truncated without hiding the status or retry action.

The toolbar popup supports adding records and My Records; the full-page library includes My Records and Reading Activity:

- **添加记录** (Add Record): open a webpage or PDF in the browser and use the Orna toolbar popup to add it, choose or create a category, or paste another HTTP(S) URL in the popup. The full library opens My Records directly.
- **我的记录** (My Records): a single, paginated list ordered by most recent reading, with editorial covers for webpages and a first-page PDF thumbnail where available, local/online source, title, last opened date, category reassignment, Continue Reading, Delete Record. The category dropdown includes record counts and a persistent Manage Categories action. Create, rename and delete categories in a modal; deleting a category moves its records to Uncategorized without deleting history or covers. The system Uncategorized category cannot be renamed or deleted. The source selector is displayed only inside a specific category and resets when the category changes. Rename a saved record using the pencil beside its title in either interface; edit in place and press Enter to save (Escape or losing focus cancels); this changes only its title and preserves its ID, URL, reading history, category and backup compatibility. There is no duplicate Add Record button inside this tab.

The **最近浏览** (Recently Browsed) section is intentionally deferred. Reading Activity summarizes measured foreground activity for saved records, not general browsing history.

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

The full library's **Reading Activity** page summarizes observed foreground reading by local calendar date. Switch between this week, month and year for reading time, active days, average time per active day, cumulative reading time and a reading-time chart. The annual calendar shows accumulated daily time and can be explored with the mouse or arrow keys. Activity is available on Chrome and Edge after signing in, for Free, Plus and Pro; guests do not see the page or collect global activity. Every measurement updates account-scoped materialized day/week/month/year/ALL summaries in the same mutation as its record; the page reads only preaggregated rows. Deleting an individual record does not erase account-level activity. Activity rows contain no record identifiers or open counts. Every signed-in account automatically synchronizes only daily time deltas and reads account-wide materialized summaries, independently of the separate Cloud Sync setting or paid entitlement. Existing cumulative readSeconds are not assigned to invented historical dates. See [reading activity semantics](docs/reading-activity.md).

## Webpage covers

Webpages immediately receive an offline editorial cover (domain-stable palette, title and domain). Optional website access enables the background renderer to look for Open Graph/Twitter images, then article images, then a site icon. Suitable images are composed into a small locally cached JPEG in the same IndexedDB as PDF covers. Unavailable images, declined permission, private or dynamically rendered pages keep the offline design, without errors or repeated prompts. Only explicitly saved links are processed; requests omit credentials and do not follow redirects. Existing and synchronized records receive the offline design automatically; previously authorized sources are enriched in the background. The original records are unchanged.

## Direct distribution

- [CRX3 production distribution (Linux)](docs/crx-release.md)
- [Release notes authoring](release-notes/README.md)
- [Windows native uninstall acceptance](test/crx-windows-uninstall/README.md)

## Install and update

Install Orna from the [official Install page](https://swordlab.dev/products/orna/download/)
in Microsoft Edge on macOS or Windows. Follow the system-specific authorization
and browser installation steps. Edge manages signed CRX updates automatically;
do not remove the extension to update it.

To add a local PDF, enable **Allow access to file URLs** in the extension
details. In Edge, enable **Open PDFs to last viewed location when you reopen
files**. Orna uses the browser's built-in PDF reader. When browsing local PDFs,
Windows starts at the C: drive on a fresh library, or the most recent saved
Windows PDF directory. Other platforms use their native filesystem root or a
compatible recent directory. Paths synchronized from an incompatible operating
system are not used as browsing starting points.

## 安全升级与云端数据管理（重要）

官网安装的 Orna 由浏览器自动检查并安装签名更新，无需卸载。请勿清除扩展数据。

Orna 不再提供手动本地备份和导入功能。可在 [Orna Console → 数据管理](https://swordlab.dev/console/orna/data/) 下载账号留存的云端阅读元数据（阅读记录、类别、阅读状态及同步进度），不包含 PDF 文件或封面。导出的 JSON 用于数据可携带性，不支持重新导入。

Cloud Sync 仍为可选功能。正常原地升级保留当前账号和本地阅读库。换设备或重新安装前请确认需要保留的记录已完成云同步，并另行保管 PDF 原文件；未同步的本地记录在浏览器扩展数据丢失后无法通过 Orna 恢复。关闭同步不会因此删除留存的云端数据。

## Webpage bookmarks

- Save any supported HTTP/HTTPS webpage from the toolbar or by pasting its URL. No page access permission or content fetch is required for ordinary web records. The title of an open tab is used automatically; pasted links use the domain/path as a fallback.
- The same categories, URL deduplication, search, last visited time and reading-status detection work for both webpages and PDFs. Only explicitly saved records are tracked.
- The list offers **全部类型 / 网页 / 本地 PDF / 在线 PDF** filters. Opening a record first activates its existing tab across browser windows (the most recently used one when several match), without reloading or changing the current reading position. Only when no matching tab exists is a new tab opened. Webpages retain their full URL including query and fragment; PDFs ignore the page fragment and continue to use the native PDF viewer.
- Webpage URLs retain query parameters and fragments, including hash-based application routes. Distinct web fragments are treated as distinct links; PDF URL fragments are stripped as before.
- URLs with a .pdf pathname are recognized automatically. If a PDF URL lacks that suffix, explicitly select **当前链接是 PDF** or **作为 PDF 添加**; the extension does not inspect webpage content or perform MIME detection.
- Legacy PDF records have no kind field and continue to be treated as PDFs.

## PDF first-page thumbnails

Prototype version 0.4.1 fixed an offscreen-rendering deadlock: display-mode PDF.js waits for animation frames that a hidden extension document does not receive. Covers now use print intent (render scheduling only; it does **not** print the PDF), and PDF.js cleanup uses the loading task's `destroy()` API. Old stuck/error states are recovered on extension startup; missing cached covers are recovered when opening My Records. Current-renderer failures remain visible with a manual retry action instead of retrying forever. The update preserves the existing extension ID, records and valid cached thumbnails.

The bundled PDF.js CMaps, fonts, ICC profile and decoding resources are local; the extension permits packaged WebAssembly for PDF image decoding, without enabling arbitrary JavaScript eval or downloading remote scripts. Local PDF cover generation still requires **Allow access to file URLs**; online covers require optional website access.


When an explicitly enrolled PDF is added, Orna automatically schedules a background task to create a small thumbnail of page 1 using a bundled copy of [Mozilla PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0); the built-in browser reader is **never replaced**.

- On fresh installation, Orna opens a bilingual welcome page with a short introduction, optional HTTP/HTTPS content access and a link to local file access settings. Select **授权** to trigger the browser permission prompt, or **开始使用** to skip directly to the library. Updates and browser restarts do not reopen the guide; revisit it from **设置 → 关于 → 使用引导**. Adding records never requests website access. If declined, records and local fallback covers still work. Enable later from **设置 → 访问权限** (or a PDF cover authorization button). Previously granted individual website permissions remain valid; the browser can revoke access at any time.
- For local PDFs, the extension's **file URL access** setting is necessary.
- The PDF is temporarily read in an isolated offscreen extension document for generating a thumbnail; **only a small JPEG cover is persisted** in local IndexedDB, not the PDF itself. After adding a PDF, the same background job parses its total pages and saves them as soon as they are available, independently of thumbnail rendering or reading progress. A new record displays page 1 (and the actual total when available) without storing a fabricated progress observation; existing page positions are preserved. Older cached covers missing a total are backfilled automatically. Closing the toolbar popup no longer interrupts cover generation. A background status of generating / ready / failed is visible in **我的记录**.
- Huge PDFs (over 96 MiB), password-protected documents, restricted downloads, some sites requiring cookies or disallowing cross-origin access, and other errors may produce a generic placeholder instead. The My Records page offers **生成封面** to retry using already granted permissions.
- Some online sources with login, redirects or restrictive access rules may still fail to generate covers. Failed covers report an error on the record row and can be retried.
- New records are classified automatically: URL paths ending in `.pdf` (case-insensitive, ignoring query parameters and fragments) are PDFs; other HTTP(S) links are webpages. Existing record types are preserved. In the full library Local PDF tab, Browse files opens the browser’s native local directory listing, starting in the latest saved PDF folder (or filesystem root). The selected PDF is shown in a compact card with its filename and original path, with Replace and Remove actions. The Online link and Local PDF drafts remain independent. The independent category picker lists existing categories and a new-category option, even before typing a URL. Click Add or press Enter to save; the button is disabled until a source is entered or selected. A successful addition clears the active source and restores focus to the URL field or Browse files button while keeping the selected category. Addition results appear in a dismissible top-right toast: success fades after two seconds, errors show the reason, and consecutive results replace the existing toast. Invalid or duplicate links retain their input, and new-category enrollment remains atomic. No PDF copy is created. Local file access must be enabled.

## Local-only privacy

All records are user-selected. In Off mode metadata stays in `chrome.storage.local` (including the original URL/file path). Cover JPEGs remain local in IndexedDB. The optional Orna Cloud mode synchronizes the reading catalog after explicit consent and online PDF pages; the catalog includes local PDF source paths so they can be restored after reinstallation. PDF total pages and thumbnails are synchronized with the catalog; webpage covers remain local. It never inspects untracked PDFs. When Sync local PDFs is enabled, saved and authorized local PDFs and their reading pages are synced; after confirmed upload they remain local PDFs with a cloud-storage indicator and can also open from private cloud storage. The original source path is account-scoped catalog metadata; existing device-specific paths do not overwrite it, and local opening remains available when signed out or cloud access is unavailable. When Store online PDFs is explicitly enabled, authorized saved online PDFs may be archived in private cloud storage.

The former prototype's implicitly auto-collected entries are dropped by the existing opt-in migration; all explicit records and their assigned categories remain intact. The old default category name `Reading` becomes `未分类` (Uncategorized).

See [page performance benchmarks](docs/page-benchmark.md) and [incremental catalog sync measurements](docs/library-sync-benchmark.md).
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

In Orna Reader, select text to [highlight it](docs/orna-reader.md#pdf-highlights), change its color or remove it. Highlights save locally and sync only for PDFs already in your cloud bookshelf. The original PDF stays unchanged.

See [architecture](docs/architecture.md), [roadmap](docs/roadmap.md) and [Orna Reader development](docs/orna-reader.md). GUI verification in real Edge/Chrome is still necessary before publishing.

### Language

Orna supports English, Simplified Chinese, Traditional Chinese, and Japanese. By default it follows the browser UI language (including Chinese script and region variants; other languages fall back to English). Change the preference in **Settings → Language**. The setting is shared locally by the popup and library; switching reloads their views without changing saved titles, user categories, or reading data. The reserved Uncategorized category is translated for display only. The bilingual privacy policy remains available in both languages.

The full-page record list scrolls independently while its title, reading views, category and search controls stay visible. Very small windows use normal document scrolling to keep content reachable.

## Chrome automatic PDF reading progress

After granting site access and local file access, Chrome automatically recognizes the native PDF toolbar of saved foreground PDFs using the existing reading alarm. No per-tab action or tracking setting is required. Images remain in memory and are never saved or uploaded; unsupported toolbar layouts preserve the last verified page. See [Chrome native PDF capabilities](docs/chrome-native-pdf.md).

## Edge native PDF reading progress

Reading progress is captured locally and may be synchronized through Orna Cloud. No server, Microsoft account, custom reader, or new permissions are needed.

1. Open a saved PDF in Edge and turn several pages. Enable **Allow access to file URLs** in extension details.
2. Orna automatically discovers the active Edge profile after file access is granted. No manual path entry is needed. On macOS and Linux it checks conventional profile directories, verifies a fresh marker in its own extension storage journal, then reads only that profile's `Pdf/pdfSQLite` database. It never modifies the browser database or its journal/WAL; page restoration uses normal browser navigation. It retains page numbers only for explicitly saved PDFs; it does not save or export the SQLite database or profile marker.
3. Return to My Records or wait for the existing 30-second reading alarm. The PDF row displays the observed page (or the starting page 1) and the actual total when available.
4. Sign in and enable eligible Cloud Sync on another device to restore synchronized records. Online PDFs and accessible identical local paths can be opened via **Continue reading**. If the original path is unavailable on the current device, use its existing cloud archive when available. Otherwise the original file cannot be opened from this record.
5. If the PDF is already open, Continue reading activates that reader without changing its current position. Otherwise it opens the native reader at `#page=N`. The receiving device automatically identifies its own Edge profile for further collection. Restored progress is protected before Continue reading is used. After opening, the expected page or a newly changed native row relative to a captured pre-open baseline can advance progress. If the database was unavailable before opening, the first nonmatching sample is treated as a baseline rather than replacing the restored page.

The SQLite schema and record-ID hash are undocumented Edge internals, validated experimentally on Linux Edge 158. Only bounded, stable rollback-journal snapshots are supported; incompatible/locked/unavailable files retain previous progress. This does not guarantee a transactional SQLite snapshot. No database mutation. The first observation is timestamped locally. This version does not implement session fencing, automatic PDF interception, or fingerprint matching. Revoke local file access to stop capture. Unrecognized custom profile locations or unavailable marker journals fail closed; existing page numbers and normal browsing are preserved. A legacy configured path can serve only as a hint and is verified again. No manual debug configuration is exposed. Native resume and stale-sample protection were verified with isolated Edge-profile fixtures. See the [native PDF acceptance guidance](docs/upgrade-acceptance.md). macOS still needs real-device acceptance testing. Windows is not in the current validation scope.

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

Install Orna through the [official Install page](https://swordlab.dev/products/orna/download/). The CRX3 channel uses browser-managed signed updates directly in the browser. Open **Settings → Software Update** to discover the published version through the public read-only update endpoint
without login or consuming a native update check. **Update now** requests a browser-managed update and activates it when the package is ready, without reinstalling Orna. See [release operations](docs/crx-release.md) for availability and rollout gates.

- [Persistent data schema compatibility](docs/data-schema.md) — Schema V1 and migration policy.
- [Account-owned local library isolation](docs/account-library-isolation.md) — storage foundation and cutover gates.
- [Local record storage architecture](docs/architecture.md#local-record-storage-0026) — per-record persistence; 0.0.26 requires a clean reinstall.

- [Real Edge/Chrome upgrade retention acceptance](docs/upgrade-acceptance.md) — actual old release to candidate, automatic reload and restart.
- [Production synthetic cloud clear acceptance](docs/upgrade-acceptance.md#production-synthetic-cloud-clear) — protected, manual, fixture-only Console clearing. See [Clear all reading data](docs/reading-activity.md#clear-all-reading-data) for device scope and offline behavior.

### Web installation

The [Install page](https://swordlab.dev/products/orna/download/) guides Edge through a removable configuration profile on macOS or current-user authorization on Windows, followed by browser-managed CRX installation. The page verifies the running extension identity and version.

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
