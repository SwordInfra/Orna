# PDF cloud storage

Orna Cloud catalog consent and the separate Console Store online PDFs opt-in are both required. After catalog reconciliation, a bounded asynchronous pass checks saved online PDFs by their existing account-scoped catalog key. No source request contains SwordLab credentials or browser cookies. Missing host permission leaves the icon grey; an invalid document or failed request turns it yellow; server-confirmed storage turns it purple. The periodic sync rotates through records; transient failures back off and permanent failures stop automatic source downloads. Only PDF bytes (up to 1 GiB per document) are archived; web bookmarks and untracked content are excluded.

Original URL remains the record identity and default native reader URL. Console Preferred PDF URL may select Cloud URL for newly opened tabs; unavailable cloud copies fall back to the original. The extension streams the source into 8 MiB parts and uploads each directly to private R2 using short-lived presigned PUT URLs. The Worker handles only authenticated control messages, never the file bytes. Cloud reads use a two-hour presigned R2 GET URL; the browser reads directly from R2, including byte ranges, without an account bearer. Issued GET URLs remain valid until expiry or object removal; never share or log them. Already-open readers are reused. Edge native progress maps the cloud URL to the same record without storing the signature in the library or cloud metadata export. This mapping depends on Edge's native progress support; production native-reader restart/range behavior needs browser acceptance.

## Third-party storage read transport (provider integration)

Reading sync and PDF storage selection are independent. The extension keeps the account-scoped `pdf_storage_provider` setting for upload routing, but resolves every stored PDF through the existing authenticated status and `/open-direct` endpoints. The selected default does not determine how a historical PDF is read: a stored R2 PDF still uses its R2 signed URL, while a third-party copy uses a short-lived SwordLab `/api/orna/v1/pdf/{record_key}/content?ticket=...` URL. Only the exact HTTPS origin, exact catalog key and a single bounded JWT-shaped ticket are accepted; the Worker verifies its signature, device, account, dataset and locator. The existing login-origin permission suffices; no provider token, broader host grant or separate record is created. Both native-reader handoff and Orna Reader use the existing account-scoped flow; cover and Reader fetches omit account cookies and refuse redirects. The ticket is not saved in the library or export; only the stable alias and scoped native-progress key can be persisted. Orna Reader retains its current full-buffer 128 MiB limit; provider range behavior and ticket lifetime still require real-provider/browser acceptance.

Until the resumable client upload adapter ships, missing PDFs under an explicit third-party or unknown provider setting do not enter the R2 upload pipeline, even after service-worker restart. A valid existing archive remains readable independently of the selected provider. Clear provider authorization, entitlement, missing/changed object and unavailable-provider responses update the cloud status with actionable localized feedback; temporary failures do not erase a previously confirmed status. The server provider registry remains disabled for external uploads and reads pending end-to-end acceptance. No existing external or R2 content is moved or deleted by this change.

The server owns the object key and current catalog title. See the SwordLab backend online PDF storage protocol. Turning off Store online PDFs pauses storage and cloud reading, retaining existing archives until Cloud Sync is disabled or the record is deleted.

Each failed part can retry within its active upload. A restarted browser/extension currently restarts the transfer; persistent multipart resume across process restarts is not implemented. Deploy the backend signing configuration before publishing this extension version.

Click a yellow cloud icon in the library or popup to manually retry the corresponding PDF, bypassing the backoff. Uploading/queued records show a purple pulsing cloud; repeat clicks do not create a second transfer.

## Sync local PDFs

The independent Console Sync local PDFs opt-in allows streaming saved local files after file-URL permission and catalog consent. The account-scoped catalog UUID identifies the file across devices; the original local source URL is also stored in the private catalog. A confirmed archive retains its Local PDF type and local filter membership; a separate cloud indicator shows storage state. Local and online PDFs both show grey before the first status check or upload, including when cloud sync is off; only confirmed storage shows the purple check. The original local file and path remain untouched and can be opened when signed out or offline. On devices without a saved local path, the source row displays Orna Cloud when the archive exists; otherwise the source is unavailable. A restored device uses a fresh signed R2 URL and the account-scoped progress key derived from the local UUID, without manual path entry. Disabling the local opt-in pauses cloud access while preserving existing archives until deletion or Disable Cloud Sync.

The service worker restores account-scoped persisted storage settings before automatic archive scans, including after MV3 suspension. A status-check timestamp or retry counter alone does not invalidate the record list. Cloud-only visible changes patch the affected record icons without replacing covers; permission-denied and unlinked local PDFs have explanatory tooltips.

### Local upload trigger regression

Enabling local PDF storage during a settings refresh schedules the catalog reconciliation and archive scan immediately instead of waiting for the independent progress alarm. Unchanged settings do not schedule another scan. The local source type and original device path remain unchanged.

For a cross-repository integration check, install dependencies in both checkouts and Chromium with its runtime libraries, then run:

```sh
PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1 SWORDLAB_WEBSITE_DIR=/path/to/swordlab-website node test/browser-local-pdf-storage.mjs
```

The test uses a disposable browser profile, the backend Worker and its actual D1 migrations, isolated Miniflare D1/R2 bindings and an actual multipart-sized local PDF. Only the network transport is routed to the fixture. It asserts the settings-alarm-only trigger, uploading and stored DOM states, two part transfers, byte-identical content, newly enrolled local PDF upload and both source URLs restored from the remote catalog in a fresh browser profile. The shipping manifest authorizes only the dedicated Orna R2 account hostname independently of optional cover access. It does not access production credentials or data.
