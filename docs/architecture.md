# Orna Architecture

## Design invariants

- **Explicit enrollment**: opening a webpage or PDF does not create a record. Only a user-triggered Add action may enroll one.
- **Shared PDF reader** — Chrome and Edge both use [Orna Reader](orna-reader.md). A supported browser sends top-level PDFs to the extension while retaining the original address. Embedded PDFs stay under browser control.
- **PDF privacy** — An unsaved document is rendered locally. Only explicitly saved documents can receive library progress, thumbnails and cloud storage. Uploading a PDF requires the relevant storage setting and account access.
- **Unified terminology**: the UI calls these organizational units **类别** (categories); older `shelves`/`shelfId` storage fields remain for backwards compatibility.
- **Popup enrollment and library management**: add records in the toolbar popup; the full library opens `我的记录`. Recently Browsed is deliberately out of scope.

## Shared browser architecture

Chrome and Edge use the same extension, distribution payload, business logic,
storage schema and cloud protocol. `src/browser/identity.mjs` provides the
browser-specific settings URL. The manifest registers one
`application/pdf` handler. Its MIME stream is an input to the same packaged
PDF.js reader that opens authorized records from the library. When the
browser cannot supply a stream, library records still use the extension page.
The background owns serialization and cloud synchronization.

`src/pdf-progress.mjs` validates progress from Reader observations and cloud
reconciliation. Version 1 (legacy detailed position) and version 2 (page
only) remain compatible. A page-only observation preserves existing detail
on an unchanged page. The cloud progress protocol remains page-only.

## Local record storage (0.0.26)

Both local-only and cloud-enabled reading use the same durable local record store. Each full record is stored under `book:<id>`; `bookIndex` stores only record identity metadata for enumeration, duplicate detection and PDF matching. Single-record reads and progress writes do not deserialize the library. Membership and identity changes update the index and affected records together. Deletion commits a null tombstone with the index before best-effort cleanup, so a failed cleanup cannot resurrect a record. Full catalog views and background capture may still enumerate records. Cloud Sync retains local pages and unsent edits; online progress still checks the server revision.

**Breaking local layout:** the former `books` array is neither read nor migrated. This historical layout transition quarantines older unscoped data. Current in-place updates preserve the active scoped store; do not uninstall to upgrade.

## Main components

- `src/background.js`: serialized metadata commands (`enroll-current`, `enroll-link`, legacy `enroll-online`, `create-category`, `create-category-and-enroll`, `move-book`, `remove-book`), tab navigation events for already-enrolled items, and approximate foreground reading-time sampling. **Create category + enroll** performs validation first and persists both the new category and the correctly assigned record with one storage write, avoiding the prior two-step race.
- `src/core.mjs`: pure URL normalization, enrollment and counting logic, tested independently.
- `src/categories.mjs`: shared custom category dropdown with inline category creation and automatic selection in both the popup and full management page.
- `src/popup.html`/`popup.js`: two tabs, deliberate Add Current Record button, category picker, manual online URL entry, and compact records list.
- `src/library.html`/`library.js`: two tabs, opened-page list, manual online entry, category-grouped row layout, source filtering, search, reassignment, Continue Reading, removal, and cover rendering.
- `src/covers.mjs`, `src/offscreen.html`, `src/offscreen.js` and `vendor/pdf*.mjs`: background-driven first-page JPEG thumbnail rendering in an isolated offscreen extension document, with IndexedDB cache. Thumbnail generation runs independently of Reader.
- The service worker schedules a PDF cover after explicit PDF enrollment and when a previously denied host permission is granted. Offscreen rendering is independent of popup lifespan and runs serially. It records `coverStatuses` (permission-required / rendering / ready / error), which the My Records UI observes. IndexedDB writes resolve only when the transaction commits.
- `src/library.js`: library views and explicit record actions. Local manual export/import is removed. Cloud metadata export lives in the [Console Data Management page](https://swordlab.dev/console/orna/data/).
- `test/`: unit tests for scoped storage and simulated background lifecycle, UI shell and category-picker tests.

## Permission and failure behavior

- `tabs`, `storage`, `alarms`, `idle`: required for manual enrollment of current/open tabs and tracking explicitly saved records.
- `optional_host_permissions` declares HTTP and HTTPS. The guide and Settings use the same explicit permission request in both browsers. A fresh installation asks for site and file access before entering the library. Updates and restarts do not reopen the guide. Individual site grants can be revoked. A MIME stream supplied by the browser needs no separate source fetch.
- Local PDF thumbnails declare the `file:///*` host pattern and require **Allow access to file URLs**. Browser and network security policy may still prevent some reads. Generic cover fallback is always available.
- The thumbnail renderer discards the PDF after generating its JPEG. See [library sync](cloud-library.md) for metadata synchronization.
- A 96 MiB read cap and network timeout limit cover generation costs.
- IndexedDB stores by record ID. Removing a record from the full page deletes its cover; old orphaned covers may be cleaned by a future maintenance task.

## Future

- Recently Browsed filtering inside My Records, not a separate tab
- Browser smoke tests; thumbnail handling for restricted origins and larger PDFs
- Category rename/delete; metadata export/import and user preferences
- Better session accounting and cross-browser resume coverage

## Safe upgrade and extension identity

The [official Web installation](https://swordlab.dev/products/orna/download/) uses a stable, signed CRX3 extension identity. The browser verifies and applies updates using the official update feed; updating in place retains extension-scoped storage and IndexedDB. See [CRX release operations](crx-release.md) for signing and distribution requirements.

Uninstalling or changing the extension identity may erase extension-local data. Cloud Sync is the optional recovery mechanism for synchronized records; unsynchronized local-only records cannot be recovered by Orna after local storage loss. Console exports retained cloud metadata only, not PDF bytes or covers, and does not import files. Existing local records and schema are unchanged by removing manual export/import.

Disposable browser acceptance fixtures use their own test identity and are not production distribution packages. See [upgrade retention acceptance](upgrade-acceptance.md).

## Mixed web/PDF records

Record `kind` distinguishes `web` from `pdf` independently of the existing
`type` (local/online) field. Missing kind means PDF for legacy records. Existing
IDs, data keys, category mappings and cover associations stay unchanged on update.
Webpage and PDF records both use the cover generation and site-permission path. Webpages without authorization use local editorial covers without network access.

`describeRecordUrl` validates permitted URL schemes, strips PDF fragments only
and preserves web fragments. `findTrackedRecord` matches exact web URLs first,
then normalized legacy/PDF URLs. `enroll-link` auto-classifies .pdf paths,
otherwise defaults to web. All new enrollment commands use the same suffix rule, without a manual override. Existing suffixless PDF records retain their type and remain supported by tracking.

## Cover renderer reliability

PDF.js uses animation-frame scheduling for display intent. MV3 offscreen documents are hidden and can indefinitely suspend those frames. Thumbnail rendering therefore uses `intent: 'print'` to schedule rendering without screen refresh. This only renders a canvas and never invokes printing. Cleanup is owned by `PDFDocumentLoadingTask.destroy()`. The engine and bundled font/CMap/ICC/decoder assets are version-matched and loaded locally; WebAssembly is permitted by a restricted extension CSP, not arbitrary JS eval.

Cover states include a renderer version. Startup schedules legacy failures, interrupted jobs and missing statuses; record lists request recovery when the actual IndexedDB cache is absent. A current-version terminal failure requires explicit retry (or a newly granted permission). The single background queue deduplicates jobs and applies a deadline so a hung renderer cannot permanently block subsequent covers. Status updates are serialized with record mutation and cannot recreate deleted-record statuses.

`test/browser-covers.mjs` loads an actual MV3 extension in full Chromium with a temporary profile, authorizes the loopback test origin and local file URL access, renders a text PDF and image-only PDF, verifies cached JPEG pixels, checks My Records images, and restarts the browser to exercise stale-status recovery. CI runs this test in addition to Node tests.

### PDF page observations

The Reader knows which page has rendered. Only an authorized library record
can receive progress, and a stale Reader session cannot write to another
account. Source addresses identify saved online PDFs. A temporary cloud
download link stays internal to the Reader and never becomes the record
identity. See [progress reliability](orna-reader.md#progress-reliability-272)
and the [historical native viewer investigation](chrome-native-pdf.md).

### Existing reading tabs

Both record interfaces call the same serialized background open-record action. The tab resolver matches normalized record URLs across windows, preferring the most recently accessed matching tab. It activates the tab and focuses/restores its window without navigating or resetting PDF progress. Pending navigation targets are considered; tabs that close or navigate away are skipped. Only a missing match triggers a new tab and restoration of saved progress.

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
  shelves and progress. UI messages never return a credential.
  Signed-out and unavailable states leave local reading functional.
- Account ownership is independent of a local library. No records, files,
  URLs, thumbnails, paths, or Google Drive credentials are transmitted to
  SwordLab by this feature. A future sync protocol requires its own design.


### PDF cover and document metadata

PDF downloads use a 20-second inactivity deadline reset by actual incoming bytes, not a whole-file deadline. The background renderer watchdog also resets on increasing byte counts and successful PDF metadata parsing; it remains bounded when a parser or renderer hangs. A previously archived PDF may use a freshly signed Orna Cloud R2 GET URL, independent of the user's reading-source preference. Signed URLs are transient and never used as book identities. Without Cloud Sync (or a stored PDF), the authorized original URL or local file is the source.

The total page count is persisted in the individual local record as `pdfMetadata` (bound to the original record URL), independently of the locally cached JPEG. A thumbnail-render error does not discard an already parsed total. Legacy cover states remain readable and old missing totals are recovered once when the record is displayed, while failures remain eligible for background recovery. This avoids a catalog-wide metadata migration on service-worker startup. Cloud metadata and thumbnail replication are a separate protocol evolution; local cache remains available without an account or network connection.
