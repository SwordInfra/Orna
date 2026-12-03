# Orna Architecture

## Design invariants

- **Explicit enrollment**: opening a webpage or PDF does not create a record. Only a user-triggered Add action may enroll one.
- **Native PDF reader**: never inject into or replace Edge/Chrome's PDF reader. Resuming opens the original URL/path; Edge itself restores the position if its setting is enabled.
- **PDF privacy**: only user-enrolled PDFs are eligible for thumbnail generation. No document bytes are stored or uploaded; page 1 renders into a local-only JPEG thumbnail.
- **Unified terminology**: the UI calls these organizational units **类别** (categories); older `shelves`/`shelfId` storage fields remain for backwards compatibility.
- **Two sections**: `添加记录` and `我的记录`. Recently Browsed is deliberately out of scope.

## Shared browser architecture

Chrome and Edge use the same extension, distribution payload, business logic,
storage schema and cloud protocol. `src/browser/identity.mjs` centralizes
browser identity and extension settings URLs. `src/browser/index.mjs` exposes
the available browser-specific capabilities; `src/browser/edge.mjs` binds the
existing read-only Edge native progress implementation. Chrome has no verified
native progress source yet, so its adapter exposes no native capture capability;
it can still open saved pages and use cloud records. See [Chrome native PDF capabilities](chrome-native-pdf.md) for the investigation and real-browser acceptance workflow. Standard Chromium APIs
remain shared and unwrapped. The background owns serialization and cloud
synchronization, not browser-private discovery or record-key derivation.

`src/pdf-progress.mjs` owns portable progress validation and page updates for
native capture, backup import/export and cloud reconciliation. Existing
version 1 (detailed legacy position) and version 2 (page only) remain
compatible; page-only observations never fabricate detail or discard detail
on an unchanged page. The cloud protocol remains page-only. Orna uses the
browser's native PDF reader exclusively; no Orna-owned viewer is planned.
Native Chrome capability
investigation and dual-browser CI acceptance are tracked in
[#86](https://github.com/SwordInfra/Orna/issues/86) and
[#87](https://github.com/SwordInfra/Orna/issues/87).

## Local record storage (0.0.26)

Both local-only and cloud-enabled reading use the same durable local record store. Each full record is stored under `book:<id>`; `bookIndex` stores only record identity metadata for enumeration, duplicate detection and native reader matching. Single-record reads and progress writes do not deserialize the library. Membership and identity changes update the index and affected records together. Deletion commits a null tombstone with the index before best-effort cleanup, so a failed cleanup cannot resurrect a record. Full catalog views, backups and background capture may still enumerate records. Cloud Sync retains local pages and unsent edits; online progress still checks the server revision.

**Breaking local layout:** the former `books` array is neither read nor migrated. This release requires a clean reinstall; export local-only data before uninstall if needed. Cloud catalog and backup wire formats are unchanged.

## Main components

- `src/background.js`: serialized metadata commands (`enroll-current`, `enroll-link`, legacy `enroll-online`, `create-category`, `create-category-and-enroll`, `move-book`, `remove-book`), native tab navigation events for already-enrolled items, and approximate foreground reading-time sampling. **Create category + enroll** performs validation first and persists both the new category and the correctly assigned record with one storage write, avoiding the prior two-step race.
- `src/core.mjs`: pure URL normalization, enrollment and counting logic, tested independently.
- `src/categories.mjs`: shared custom category dropdown with inline category creation and automatic selection in both the popup and full management page.
- `src/popup.html`/`popup.js`: two tabs, deliberate Add Current Record button, category picker, manual online URL entry, and compact records list.
- `src/library.html`/`library.js`: two tabs, opened-page list, manual online entry, category-grouped row layout, source filtering, search, reassignment, Continue Reading, removal, and cover rendering.
- `src/covers.mjs`, `src/offscreen.html`, `src/offscreen.js` and `vendor/pdf*.mjs`: background-driven first-page JPEG thumbnail rendering in an isolated offscreen extension document, with IndexedDB cache. Does not interact with the native viewer.
- The service worker schedules a PDF cover after explicit PDF enrollment and when a previously denied host permission is granted. Offscreen rendering is independent of popup lifespan and runs serially. It records `coverStatuses` (permission-required / rendering / ready / error), which the My Records UI observes. IndexedDB writes resolve only when the transaction commits.
- `src/backup.mjs`: portable, versioned JSON export and merge; strict validation before writing, URL-based deduplication, category-ID collision handling, and preservation of newer local reading metadata.
- `src/library.js`: explicit Export/Import Backup controls inside Settings → Backup and Restore. Import uses `chrome.runtime.sendMessage` to the background's serialized mutation queue, so all valid changes are submitted together through a single record-store commit containing changed record keys, the identity index and categories.
- `test/`: unit tests for backups and simulated background lifecycle, UI shell and category-picker tests.

## Permission and failure behavior

- `tabs`, `storage`, `alarms`, `idle`: required for manual enrollment of current/open tabs and tracking explicitly saved records.
- `optional_host_permissions`: HTTP/HTTPS patterns remain optional. The runtime installation event opens a welcome tab only for reason install and only once per persisted installation. A serialized local marker also protects unpacked profile restarts and existing users. The guide and manual Settings dialog share one permission helper; only an explicit click requests both patterns in one browser prompt. Updates and restarts never open the guide. No enrollment or background job requests permission. Previously granted site-specific access remains valid, and the worker checks each saved URL before rendering. Declining does not prevent saving an entry. The Settings dialog allows users to enable access later.
- Local PDF thumbnails declare the `file:///*` host pattern and require **Allow access to file URLs**. Browser and network security policy may still prevent some reads. Generic cover fallback is always available.
- Content is temporarily processed client-side to generate a JPEG and discarded; title/location metadata is never exported automatically.
- A 96 MiB read cap and network timeout limit cover generation costs.
- IndexedDB stores by record ID. Removing a record from the full page deletes its cover; old orphaned covers may be cleaned by a future maintenance task.

## Future

- Recently Browsed filtering inside My Records, not a separate tab
- Browser smoke tests; thumbnail handling for restricted origins and larger PDFs
- Category rename/delete; metadata export/import and user preferences
- Better session accounting; Chrome native resume confirmation

## Safe upgrade and extension identity

The [official Web installation](https://swordlab.dev/products/orna/download/) uses a stable, signed CRX3 extension identity. The browser verifies and applies updates using the official update feed; updating in place retains extension-scoped storage and IndexedDB. See [CRX release operations](crx-release.md) for signing and distribution requirements.

Uninstalling or changing the extension identity may erase extension-local data. Before reinstalling, export a versioned JSON backup of local records, categories, reading statistics and optional progress. The backup does not include PDF bytes or IndexedDB JPEG covers. Import validates and merges records while preserving record IDs. Cloud Sync remains a separate, opt-in recovery mechanism.

Disposable browser acceptance fixtures use their own test identity and are not production distribution packages. See [upgrade retention acceptance](upgrade-acceptance.md).

## Mixed web/PDF records

Record `kind` distinguishes `web` from `pdf` independently of the existing
`type` (local/online) field. Missing kind means PDF for legacy records. Existing
IDs, data keys, category mappings and cover associations stay unchanged on update.
Webpage and PDF records both use the cover generation and site-permission path. Webpages without authorization use local editorial covers without network access.

`describeRecordUrl` validates permitted URL schemes, strips PDF fragments only
and preserves web fragments. `findTrackedRecord` matches exact web URLs first,
then normalized legacy/PDF URLs. `enroll-link` auto-classifies .pdf paths,
otherwise defaults to web. All new enrollment commands use the same suffix rule, without a manual override. Existing suffixless PDF records retain their type and remain supported by tracking and backup import.
The backup format is v4 and validates/imports both kinds; v1 PDF-only files
remain supported.

## Cover renderer reliability

PDF.js uses animation-frame scheduling for display intent. MV3 offscreen documents are hidden and can indefinitely suspend those frames. Thumbnail rendering therefore uses `intent: 'print'` to schedule rendering without screen refresh. This only renders a canvas and never invokes printing. Cleanup is owned by `PDFDocumentLoadingTask.destroy()`. The engine and bundled font/CMap/ICC/decoder assets are version-matched and loaded locally; WebAssembly is permitted by a restricted extension CSP, not arbitrary JS eval.

Cover states include a renderer version. Startup schedules legacy failures, interrupted jobs and missing statuses; record lists request recovery when the actual IndexedDB cache is absent. A current-version terminal failure requires explicit retry (or a newly granted permission). The single background queue deduplicates jobs and applies a deadline so a hung renderer cannot permanently block subsequent covers. Status updates are serialized with record mutation and cannot recreate deleted-record statuses.

`test/browser-covers.mjs` loads an actual MV3 extension in full Chromium with a temporary profile, authorizes the loopback test origin and local file URL access, renders a text PDF and image-only PDF, verifies cached JPEG pixels, checks My Records images, and restarts the browser to exercise stale-status recovery. CI runs this test in addition to Node tests.

### Native PDF page capture

`src/native-progress.mjs` implements the experimentally observed Edge 158 URL hash and a bounded read-only parser for the `pdf_view_recovery_data` table. `src/edge-profile.mjs` discovers the active macOS/Linux Edge profile from conventional configuration roots and optional saved-path hints. A fresh random marker in this extension's own local storage journal proves profile identity before reading the native database. Positive results are cached for the browser session; unverified previous paths are only hints, and failed discovery is rate limited. No manual configuration or debugger is exposed. The profile path and marker are never exported; only keys of saved PDFs are retained. Stable double-read snapshots and validation reject malformed, unsupported and changing files. Reads run through the serialized background queue at refresh/export/open and on the existing reading alarm. Capture requires the existing local file access grant, an enrolled PDF, and a verified Edge profile. Unsupported or ambiguous locations fail closed. Backup schema v4 adds page-only progress version 2 without fabricating page counts or offsets, accepts v1–v3, and excludes native sampling metadata and pending-restore guards. Imported newer progress is protected until opening via the extension and observing either the restored page or a changed native row relative to a valid pre-open baseline. A newly signed reader URL is sampled by its exact destination key before opening, with a bounded 250 ms deadline. Only a successful read proves that no prior row exists. If the database was unavailable before opening, a successful later read covering the exact destination key can establish an empty baseline without modifying the restored page. If no pre-open snapshot is available, the first nonmatching row is a baseline, not a new page. The cloud catalog restores saved local source paths; an available cloud archive is opened directly. There is no manual path reassociation action. See README for the test procedure and limitations; this is a preliminary validation for #32, not server synchronization.

### Existing reading tabs

Both record interfaces call the same serialized background open-record action. The tab resolver matches normalized record URLs across windows, preferring the most recently accessed matching tab. It activates the tab and focuses/restores its window without navigating or resetting PDF progress. Pending navigation targets are considered; tabs that close or navigate away are skipped. Only a missing match triggers new-tab creation and native resume handling.

## Optional shared SwordLab account

The extension account API is authenticated by short-lived PKCE authorization
codes and opaque bearer credentials, not website cookies. Cloudflare Access
must not redirect the extension's `/api/orna/v1/` endpoints to an interactive
login page. Keep the website's own Access policy intact and scope any public
endpoint exception to the extension APIs only. A token request without a valid
grant must return JSON 400, and an account query without a token must return
JSON 401. The client refuses redirects and reports a localized error category
without exposing credentials or callback parameters.

- An explicit sign-in opens the SwordLab-hosted account page in a normal
  tab in the initiating browser window, requesting only the optional
  `https://swordlab.dev/*` host permission. The website must support
  `transport=tab` before this release is published. The pending tab ID and
  PKCE verifier are stored only in extension session storage, with a two-hour
  expiry, and cleared after completion, cancellation, or sign-out. The
  extension accepts the original URL and validated same-document callback
  fragment only from that tab; no new permissions or website password handling
  are needed. Completion returns to the library in the same window. No broad
  host grant or account requests occur during normal local reading.
- A random state and S256 PKCE verifier bind the callback to this browser flow.
  The background exchanges the one-time code with the versioned
  `/api/orna/v1/account/token` endpoint. It verifies identity using
  `/me` and revokes the scoped credential using `/logout`.
- The opaque credential and expiration are stored under
  `swordlabAccountCredential` in extension-local storage, separate from books,
  shelves, progress and backups. UI messages never return a credential.
  Signed-out and unavailable states leave local reading functional.
- Account ownership is independent of a local library. No records, files,
  URLs, thumbnails, paths, or Google Drive credentials are transmitted to
  SwordLab by this feature. A future sync protocol requires its own design.


### PDF cover and document metadata

PDF downloads use a 20-second inactivity deadline reset by actual incoming bytes, not a whole-file deadline. The background renderer watchdog also resets on increasing byte counts and successful PDF metadata parsing; it remains bounded when a parser or renderer hangs. A previously archived PDF may use a freshly signed Orna Cloud R2 GET URL, independent of the user's reading-source preference. Signed URLs are transient and never used as book identities. Without Cloud Sync (or a stored PDF), the authorized original URL or local file is the source.

The total page count is persisted in the individual local record as `pdfMetadata` (bound to the original record URL), independently of the locally cached JPEG. A thumbnail-render error does not discard an already parsed total. Legacy cover states remain readable and old missing totals are recovered once when the record is displayed, while failures remain eligible for background recovery. This avoids a catalog-wide metadata migration on service-worker startup. Cloud metadata and thumbnail replication are a separate protocol evolution; local cache remains available without an account or network connection.
