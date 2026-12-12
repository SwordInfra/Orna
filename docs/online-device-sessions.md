# Online device sessions
Tracks #195; server counterpart SwordInfra/swordlab-website#167.

An online device is an authenticated extension session with a server-issued
lease, not a physical machine or an installation identifier. No hardware
fingerprint, MAC address, IP collection or persistent browser identifier is
needed in the extension.

The background worker uses a one-minute Chromium alarm and renews on startup,
installation/update and network reconnection, independently of Cloud Sync.
Only signed-in sessions send heartbeat requests. Existing durable token
rotation and logout revocation are reused. A 404 heartbeat response permits
deployment against an older server. The server remains authoritative for
admission, expiry and account limits.

A 409 device_limit_reached on login rejects the exchange without saving a
credential. A previously authenticated offline session may keep its local
library when reacquisition is blocked; the Account page shows the same
management link and retry action. The account entry indicates the blocked
state. A confirmed invalid grant after revocation clears the credential and
changes the access epoch, without deleting account-owned local records.
Network failure alone does not sign the user out.

The management link opens the fixed first-party Console devices URL in a
normal browser tab. Removing a device allows a new sign-in. Four locales and
both themes use the existing account page style. No change to permissions.

Device admission is always enforced, independently of commercialization and
checkout. Validate idle worker wake, browser sleep/restart,
offline reading, explicit removal, quota rejection/retry and upgrade.

## Joint acceptance

The Online device contract workflow executes the real extension account
client against a pinned Website Worker commit and disposable Miniflare D1.
It uses real PKCE exchange, verified web sign-in, Console list/removal,
concurrent admission (1/3/10), IP updates, lease expiry, reacquisition,
logout, downgrade and permanent admission even with commercial switches off. No production credentials
or data are used. The separate real Edge workflow verifies the one-minute
heartbeat with Cloud Sync Off. The production cross-runner fixture now
requests protocol v2 and passes the entire session credential into each
browser, including when testing upgrade from the old release.

## Product admission defensive handling (#262)

Initial Orna activation and installation are website responsibilities.
The extension has no product activation page or activation link. The
existing account error display recognizes HTTP 403
`orna_activation_required` with `schema_version:1`. Unexpected token
exchange denial does not save a new account or change the local library.

For an existing credential, denial persists an admission-blocked flag in
the account credential without changing the identity or access epoch.
Refresh, upgrade, heartbeat and cloud authorization stop sending requests
for this session. The original credential, pending rotation, account-owned
records and PDFs remain intact. Ordinary 403 responses retain their
existing semantics. A stale response for a different session cannot
block the current one. The existing Account retry button explicitly
rechecks server authorization and clears the flag only after a verified
successful account response. Focus events, background alarms and worker
restart do not implicitly retry a blocked session. Sign-out is still
available. All four supported locales use the existing error presentation.
