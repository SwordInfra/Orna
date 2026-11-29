# Orna Cloud — progress synchronization

The first version synchronizes the current page of explicitly saved online PDFs
with identical normalized URLs, not library contents. Each device must already
have the record. Local PDF and webpage progress, third-party cloud storage and
native Chrome progress capture are follow-ups. No document or plaintext URL
leaves the browser via this service.

A signed-in user explicitly enables synchronization in Account > Orna Cloud.
Consent is scoped to that account and browser; switching accounts pauses sync
until the new account explicitly enables it. Sign-out pauses sync. Disable stops
sync and removes the local sync metadata, not the cloud copy or local books.
Cloud progress remains associated with the SwordLab account. Account deletion
cascades; contact SwordLab for deletion requests. No end-to-end encryption claim:
an account-scoped URL hash can be guessed for known URLs.

The background queue serializes progress synchronization with library writes.
A two-minute alarm processes up to 20 saved PDFs per tick, rotating through the
library; Sync now processes the next batch. Only changed page numbers are pushed.
An initial match or conflicting revision uses the server's confirmed page.
Subsequent navigation can go forward or backward. Applying a remote page sets
the native progress restore guard so a stale Edge database sample cannot undo
the remote page. Local metadata and cloud revision bookkeeping are committed
together. On network failure local data remains unchanged and later ticks retry.
The extension never opens or changes a reader tab as a side effect of sync.

Protocol: authenticated POST /api/orna/v1/progress/pull and /push, SHA-256
base64url of UTF-8 JSON.stringify(["orna-progress-v1", userId, normalizedPdfUrl]).
The request includes no raw URL or client wall-clock timestamp. Updates use a
server revision CAS and a random mutation UUID. The server bounds requests and
account storage. A rejected stale revision is not automatically replayed over
a newer remote page. Deploy backend schema and API before enabling the feature
in released builds; verify real two-device restoration and offline behavior.
