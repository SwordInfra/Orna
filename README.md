# Orna

<img src="src/assets/icon-128.png" width="64" height="64" alt="Orna logo">

**Orna** is an opt-in webpage bookmarking and PDF records extension for Microsoft Edge and Google Chrome. It adds lightweight organization to the **browser's native PDF reader**, without changing how you read.

## Version and support

The first store release is version 0.0.1 (earlier unpacked development builds used prototype version numbers). Both interfaces offer Settings in the header. Settings contains language, appearance, access permissions, and About (installed version and support information). Appearance offers System (default), Light, and Dark; changes are saved locally and applied immediately to all open Orna extension pages, including account, welcome and local documentation. Native browser PDF rendering and website content retain their own themes. Developer: **SwordLab**, contact and feedback: **dj@swordlab.dev**.

- [Privacy policy (Chinese and English)](src/privacy.html)
- [Third-party licenses](src/licenses.html)
- [Release notes](src/changelog.html)

These documents ship with the extension and work without a network connection. Before submitting to Edge Add-ons, publish the privacy policy at a publicly accessible HTTPS address. The current repository is private; the About feedback link uses email instead of inaccessible repository issues.

## Appearance

Orna uses a violet brand palette derived from its purple icon. The popup, library, menus, About and Settings dialogs and packaged documents share CSS theme tokens; green success and red error states retain their semantic colors, and webpage/PDF covers retain their individual artwork.

## Two entry points

The full-page Settings and Account views share the same purple outlined **← My records** header action. It always returns to My Records, reusing the existing library tab and retaining the current record filters and scroll position when that tab remains open. Settings keeps its own category navigation. Online PDF storage status icons sit immediately before the URL; long URLs are truncated without hiding the status or retry action.

The toolbar popup and full-page interface use two tabs:

- **添加记录** (Add Record): the full library has two independent tabs, **Online link** and **Local PDF**. Paste an HTTP(S) URL or browse for a local PDF, choose or create a category, and explicitly add the record. The popup still supports one-click enrollment of the current webpage or PDF and a separate URL mode. The full library no longer scans or lists open tabs.
- **我的记录** (My Records): a single, paginated list ordered by most recent reading, with editorial covers for webpages and a first-page PDF thumbnail where available, local/online source, title, last opened date, approximate reading duration, category reassignment, Continue Reading, Delete Record. The category dropdown includes record counts and a persistent Manage Categories action. Create, rename and delete categories in a modal; deleting a category moves its records to Uncategorized without deleting history or covers. The system Uncategorized category cannot be renamed or deleted. The source selector is displayed only inside a specific category and resets when the category changes. Rename a saved record using the pencil beside its title in either interface; edit in place and press Enter to save (Escape or losing focus cancels); this changes only its title and preserves its ID, URL, reading history, category and backup compatibility. There is no duplicate Add Record button inside this tab.

The **最近浏览** (Recently Browsed) section is intentionally deferred; there is no third tab. It may be added later as a filter inside My Records.

**Opening a webpage or PDF does not add it.** Only user-enrolled records are tracked; removing a record stops tracking. URL matching is used to avoid re-enrolling the same PDF path/link.

## Reading status and smart views

The full library uses left navigation for Add Record and My Records. Settings uses its own fixed category navigation (General, Appearance, Access permissions, Cloud Sync, Backup and restore, About) with a continuously scrollable right pane and synchronized active section. Back returns to the preceding library view. Cloud Sync links directly to the Orna Console for server-managed sync mode and PDF storage preferences; the extension retains local sync status and actions. The compact popup provides a backup management link to the full Settings page. Both My Records interfaces provide All / Unread / Reading / Finished views, with counts. Full-page views combine with category and search filters; type filtering is available within a selected category. All matching records share one list (no category sections), sorted by last reading time, with 10 records per page. Changing any filter returns to page one. A new or existing record with under five minutes of recorded foreground reading is Unread; at five minutes it becomes Reading. Finished is always a deliberate user choice. Use the row's more-actions menu to explicitly mark any state; manual choices override the time-based rule, reopening does not reset them, and changing state does not erase reading history or move the record. Backup v4 stores the optional state, completion timestamp and PDF page number; v1–v3 backups are accepted and existing explicit local choices win during merges.

## Webpage covers

Webpages immediately receive an offline editorial cover (domain-stable palette, title and domain). Optional website access enables the background renderer to look for Open Graph/Twitter images, then article images, then a site icon. Suitable images are composed into a small locally cached JPEG in the same IndexedDB as PDF covers. Unavailable images, declined permission, private or dynamically rendered pages keep the offline design, without errors or repeated prompts. Only explicitly saved links are processed; requests omit credentials and do not follow redirects. Existing and imported records receive the offline design automatically; previously authorized sources are enriched in the background. The original records and backup format are unchanged.

## Direct distribution

- [Independent extension release and migration (Linux)](docs/extension-release.md)

## Install as an unpacked extension

1. Open `edge://extensions` or `chrome://extensions`, switch on Developer mode, and choose **Load unpacked**.
2. Point to the checkout folder that contains `manifest.json`.
3. To add a local PDF, enable **Allow access to file URLs** for Orna under extension details.
4. Open a webpage or a local/online PDF using the built-in browser reader, click Orna, select or create a category, then **添加当前记录**. Alternatively, paste an online URL under Add Record.
5. Open **我的记录** to search, filter, reorganize, reopen, or remove records.

In Edge, enable **Open PDFs to last viewed location when you reopen files**. Orna opens the original PDF in the native reader, using the captured page when available and otherwise letting Edge restore its position. No debugger or replacement viewer is involved.

## 安全升级与备份（重要）

Orna 更改产品名称和账户 API 路径，保留原扩展 ID、存储键、封面数据库和 `weblibrary-records` 备份格式。新旧备份仍可相互导入；账户 API 仅使用 `/api/orna/v1/account/`，需要与官网服务同步升级。

**保留 Edge 原生 PDF 阅读器，不更改已有扩展 ID。** Orna（原 WebLibrary）当前属于通过“加载解压缩的扩展”安装的开发版，其本地数据属于该扩展 ID。

### 原位升级，保留全部现有记录

1. 在 Edge 的 `edge://extensions` 中找到 Orna（旧版显示 WebLibrary），**不要点击“移除”**。
2. 找到当前加载 Orna 的源目录（目录内有 `manifest.json`），保存这个目录位置。
3. 把新版 ZIP 解压到临时目录，将其中的新版文件复制到**原来加载扩展的目录**，覆盖旧文件（不要移动原目录）。也可以在原目录使用 `git pull`。
4. 回到 `edge://extensions`，在 Orna 扩展卡片上点击 **“重新加载”（Reload）**。
5. 打开「我的记录」，确认现有 PDF、类别和阅读时长都还在，然后进入「设置」→「备份与恢复」→ **“导出备份”**，将 JSON 备份存到安全位置。

只要原扩展 ID 不变、没有卸载，并且未清除该扩展的站点/浏览器数据，`chrome.storage.local` 和缩略图 IndexedDB 都会保留。**换解压目录、移除旧插件再加载新插件可能改变 ID 或删除数据。** 本版本特意没有加入新的 `manifest.key`，因为临时改变 ID 反而会让原有数据不可见。

### 换安装位置 / 重新安装 / 换设备

1. **先在仍能看到旧记录的旧版扩展中**进入「我的记录」→「导出备份」，保存下载的 `WebLibrary-backup-YYYY-MM-DD.json`（新版为 `Orna-backup-YYYY-MM-DD.json`）。
2. 在新位置安装插件，打开「设置」→「备份与恢复」→「导入备份」，选择该 JSON 文件。
3. 插件会合并记录和类别，自动跳过同 URL 的重复书籍，并保留当前已有的记录。请核对导入结果后再处理旧版本。

备份包含网页和 PDF 的在线 URL、本地文件路径、书名、类别、阅读时长、打开次数、日期及可能存在的阅读进度字段；**不包含 PDF 文件本体，也不包含 IndexedDB 中的缩略图**，封面可在新版本重新生成。由于可能包含私密链接和本地路径，**不要把备份上传到公开仓库**。本地 PDF 路径迁移到另一台设备后也未必仍然有效。

若旧插件已经卸载，且此前没有任何备份，则不能保证恢复 Edge 已删除的扩展存储数据。

## Webpage bookmarks

- Save any supported HTTP/HTTPS webpage from the toolbar or by pasting its URL. No page access permission or content fetch is required for ordinary web records. The title of an open tab is used automatically; pasted links use the domain/path as a fallback.
- The same categories, URL deduplication, search, approximate foreground reading time, last visited time and open count work for both webpages and PDFs. Only explicitly saved records are tracked.
- The list offers **全部类型 / 网页 / 本地 PDF / 在线 PDF** filters. Opening a record first activates its existing tab across browser windows (the most recently used one when several match), without reloading or changing the current reading position. Only when no matching tab exists is a new tab opened. Webpages retain their full URL including query and fragment; PDFs ignore the page fragment and continue to use the native PDF viewer.
- Webpage URLs retain query parameters and fragments, including hash-based application routes. Distinct web fragments are treated as distinct links; PDF URL fragments are stripped as before.
- URLs with a .pdf pathname are recognized automatically. If a PDF URL lacks that suffix, explicitly select **当前链接是 PDF** or **作为 PDF 添加**; the extension does not inspect webpage content or perform MIME detection.
- Legacy PDF records have no kind field and continue to be treated as PDFs. Backup format v4 includes optional PDF page progress, record kind and reading status, and accepts existing v1–v3 backups. Older versions cannot import v4 backups.

## PDF first-page thumbnails

Prototype version 0.4.1 fixed an offscreen-rendering deadlock: display-mode PDF.js waits for animation frames that a hidden extension document does not receive. Covers now use print intent (render scheduling only; it does **not** print the PDF), and PDF.js cleanup uses the loading task's `destroy()` API. Old stuck/error states are recovered on extension startup; missing cached covers are recovered when opening My Records. Current-renderer failures remain visible with a manual retry action instead of retrying forever. The update preserves the existing extension ID, records and valid cached thumbnails.

The bundled PDF.js CMaps, fonts, ICC profile and decoding resources are local; the extension permits packaged WebAssembly for PDF image decoding, without enabling arbitrary JavaScript eval or downloading remote scripts. Local PDF cover generation still requires **Allow access to file URLs**; online covers require optional website access.


When an explicitly enrolled PDF is added, Orna automatically schedules a background task to create a small thumbnail of page 1 using a bundled copy of [Mozilla PDF.js](https://github.com/mozilla/pdf.js) (Apache 2.0); the built-in browser reader is **never replaced**.

- On fresh installation, Orna opens a bilingual welcome page with a short introduction, optional HTTP/HTTPS content access and a link to local file access settings. Select **授权** to trigger the browser permission prompt, or **开始使用** to skip directly to the library. Updates and browser restarts do not reopen the guide; revisit it from **设置 → 关于 → 使用引导**. Adding records never requests website access. If declined, records and local fallback covers still work. Enable later from **设置 → 访问权限** (or a PDF cover authorization button). Previously granted individual website permissions remain valid; the browser can revoke access at any time.
- For local PDFs, the extension's **file URL access** setting is necessary.
- The PDF is temporarily read in an isolated offscreen extension document for generating a thumbnail; **only a small JPEG cover is persisted** in local IndexedDB, not the PDF itself. Closing the toolbar popup no longer interrupts cover generation. A background status of generating / ready / failed is visible in **我的记录**.
- Huge PDFs (over 96 MiB), password-protected documents, restricted downloads, some sites requiring cookies or disallowing cross-origin access, and other errors may produce a generic placeholder instead. The My Records page offers **生成封面** to retry using already granted permissions.
- Some online sources with login, redirects or restrictive access rules may still fail to generate covers. Failed covers report an error on the record row and can be retried.
- New records are classified automatically: URL paths ending in `.pdf` (case-insensitive, ignoring query parameters and fragments) are PDFs; other HTTP(S) links are webpages. Existing record types and backups are preserved. In the full library Local PDF tab, Browse files opens the browser’s native local directory listing, starting in the latest saved PDF folder (or filesystem root). The selected PDF is shown in a compact card with its filename and original path, with Replace and Remove actions. The Online link and Local PDF drafts remain independent. The independent category picker lists existing categories and a new-category option, even before typing a URL. Click Add or press Enter to save; the button is disabled until a source is entered or selected. A successful addition clears the active source and restores focus to the URL field or Browse files button while keeping the selected category. Addition results appear in a dismissible top-right toast: success fades after two seconds, errors show the reason, and consecutive results replace the existing toast. Invalid or duplicate links retain their input, and new-category enrollment remains atomic. No PDF copy is created. Local file access must be enabled.

## Local-only privacy

All records are user-selected. In Off mode metadata stays in `chrome.storage.local` (including the original URL/file path). Cover JPEGs remain local in IndexedDB. The optional Orna Cloud mode synchronizes the reading catalog after explicit consent and online PDF pages; the catalog includes local PDF source paths so they can be restored after reinstallation. PDF total pages and thumbnails are synchronized with the catalog; webpage covers remain local. It never inspects untracked PDFs. When Sync local PDFs is enabled, saved and authorized local PDFs and their reading pages are synced; after confirmed upload they remain local PDFs with a cloud-storage indicator and can also open from private cloud storage. The original source path is account-scoped catalog metadata; existing device-specific paths do not overwrite it, and local opening remains available when signed out or cloud access is unavailable. When Store online PDFs is explicitly enabled, authorized saved online PDFs may be archived in private cloud storage.

The former prototype's implicitly auto-collected entries are dropped by the existing opt-in migration; all explicit records and their assigned categories remain intact. The old default category name `Reading` becomes `未分类` (Uncategorized).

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

See [architecture](docs/architecture.md) and [roadmap](docs/roadmap.md). GUI verification in real Edge/Chrome is still necessary before publishing.

### Language

Orna supports English and Simplified Chinese. By default it follows the browser UI language (other languages fall back to English). Change the preference in **Settings → Language**. The setting is shared locally by the popup and library; switching reloads their views without changing saved titles, user categories, or reading data. The reserved Uncategorized category is translated for display only. The bilingual privacy policy remains available in both languages. The backup information icon beside Export backup shows safety and unpacked-upgrade guidance on demand.

The full-page record list scrolls independently while its title, backup actions, reading views, category and search controls stay visible. Very small windows use normal document scrolling to keep content reachable. Exporting a backup downloads the file silently; export errors appear briefly rather than leaving a persistent message.

## Chrome automatic PDF reading progress

After granting site access and local file access, Chrome automatically recognizes the native PDF toolbar of saved foreground PDFs using the existing reading alarm. No per-tab action or tracking setting is required. Images remain in memory and are never saved or uploaded; unsupported toolbar layouts preserve the last verified page. See [Chrome native PDF capabilities](docs/chrome-native-pdf.md).

## Edge native PDF reading progress and portable backups

Reading progress is captured locally and included in portable backups. No server, Microsoft account, custom reader, or new permissions are needed.

1. Open a saved PDF in Edge and turn several pages. Enable **Allow access to file URLs** in extension details.
2. Orna automatically discovers the active Edge profile after file access is granted. No manual path entry is needed. On macOS and Linux it checks conventional profile directories, verifies a fresh marker in its own extension storage journal, then reads only that profile's `Pdf/pdfSQLite` database. It never modifies the browser database or its journal/WAL; page restoration uses normal browser navigation. It retains page numbers only for explicitly saved PDFs; it does not save or export the SQLite database or profile marker.
3. Return to My Records or wait for the existing 30-second reading alarm. The PDF row displays **Page N**; a missing sample shows **Page not recorded**. Export backup attempts a final refresh; if it fails, a warning indicates that the last saved pages were exported.
4. Import the JSON backup on another device running this version. Online PDFs and accessible identical local paths can be opened via **Continue reading**. If the original path is unavailable on the current device, use its existing cloud archive when available. Otherwise the original file cannot be opened from this record.
5. If the PDF is already open, Continue reading activates that reader without changing its current position. Otherwise it opens the native reader at `#page=N`. The receiving device automatically identifies its own Edge profile for further collection. Imported progress is protected before Continue reading is used. After opening, the expected page or a newly changed native row relative to a captured pre-open baseline can advance progress. If the database was unavailable before opening, the first nonmatching sample is treated as a baseline rather than replacing the imported page.

The SQLite schema and record-ID hash are undocumented Edge internals, validated experimentally on Linux Edge 158. Only bounded, stable rollback-journal snapshots are supported; incompatible/locked/unavailable files retain previous progress. This does not guarantee a transactional SQLite snapshot. No database mutation. The first observation is timestamped locally, so manual imports compare saved observation timestamps and depend on reasonable device clocks. This version does not implement session fencing, automatic PDF interception, or fingerprint matching. Revoke local file access to stop capture. Unrecognized custom profile locations or unavailable marker journals fail closed; existing page numbers and normal browsing are preserved. A legacy configured path can serve only as a hint and is verified again. No manual debug configuration is exposed. The complete capture → export → import → native restore → continue reading → re-export flow was verified on Linux Edge 158.0.4370.45 with two isolated profiles (page 8 restored, then page 10 captured). macOS still needs real-device acceptance testing. Windows is not in the current validation scope.

### Optional SwordLab account

Use **Sign in** in the popup or full library page to open the account page.
After signing in, Orna returns directly to My Records. The Account page shows
only identity, account management and sign-out; all Cloud Sync controls are in
Settings, including device attachment and manual sync.
Registration, email verification, password recovery and login are hosted by
SwordLab at `https://swordlab.dev/account/`. A sign-in grants only the
SwordLab origin permission when necessary; all other HTTP/HTTPS access remains
optional. The extension never receives a password, and signing out does not
modify reading records.

The deployment must allowlist the stable Edge/Chrome extension IDs; unpacked
test IDs require explicit allowlisting too. See [architecture](docs/architecture.md).

Orna Cloud (opt-in): see [library sync design](docs/cloud-library.md) and [progress sync design](docs/cloud-progress.md), and [online PDF storage](docs/online-pdf-storage.md).

## Direct distribution on macOS

Install using the macOS Installer once. Orna checks for extension updates inside the browser; after you approve an update, the new runtime reopens the initiating popup or library and briefly confirms the version that is actually running. If the browser cannot reopen the popup, the library opens instead. Background-only activation does not reopen a page. About shows the running version and a single context-sensitive update action; unsupported installation channels still display the current version without an unavailable update button. Native Host maintenance is silent; Orna.app remains an optional management and repair tool. See the [macOS installer and updater](installer/macos/README.md) for setup and the signed R2 release workflow.
For Windows 10/11 x64, see the [Windows installer and updater](installer/windows/README.md).

- [Local record storage architecture](docs/architecture.md#local-record-storage-0026) — per-record persistence; 0.0.26 requires a clean reinstall.

- [Real Edge/Chrome upgrade retention acceptance](docs/upgrade-acceptance.md) — actual old release to candidate, automatic reload and restart.

### macOS web installation

The [Install page](https://swordlab.dev/products/orna/download/) guides Chrome and Edge setup. The one-time Orna Setup DMG prepares the signed extension and independent Native Host, without launching the companion; browser registration remains a user action. The official page verifies the running extension and native files through an origin-restricted status-only message. The legacy installer remains available for recovery.

The browser-native installation migration is tracked in [#157](https://github.com/SwordInfra/Orna/issues/157). Version 0.0.55 introduces a separate origin-restricted `orna-browser-install-status` probe for the running macOS extension, without calling Native Messaging. The current installer-backed verification remains available during the transition; this protocol alone does not enable the new website installation or browser-only updates.

### CRX distribution acceptance

See [the macOS HTTPS acceptance harness](test/crx-acceptance/README.md) for the full-payload browser-native install and upgrade gate (#163).

### Superseded file-system upgrade prototype (paused)

The implementation on this branch is an archived prototype from the earlier #157 file-system approach. The revised #157 plan uses self-hosted CRX3 and browser-native updates instead. Do not merge or release this branch while that replacement is being developed. Main has already released 0.0.56 independently of this prototype; a fresh version and matching website capability gating would be required if the prototype were ever explicitly revived.

The prototype uses a local installation receipt, an IndexedDB directory handle, signed release verification, per-file replacement with best-effort rollback, and reload/resume. It is not an atomic directory swap; abrupt interruption recovery and actual macOS Edge upgrade acceptance remain unverified.
