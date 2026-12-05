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

Keep server enforcement disabled until both repositories' CI and integrated
browser acceptance pass; validate idle worker wake, browser sleep/restart,
offline reading, explicit removal, quota rejection/retry and upgrade.
