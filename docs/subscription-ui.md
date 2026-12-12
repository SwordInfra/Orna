# Subscription UI (#199)

The first-install permissions guide remains unchanged when the anonymous Website
billing discovery endpoint returns 404, times out, or returns malformed data.
Once enabled, completing permissions on a fresh install leads to the approved
Pro trial offer. Continue with Free opens the library without an account or
activation. Sign in or create an account opens the existing account flow. Before the Website membership cutover, new accounts receive seven days of Pro
after first email verification (migration 0031). After cutover, the Website
grants the trial on first product activation instead. The extension reads
existing entitlements; the onboarding text does not promise a trial at signup.
Existing accounts are not backfilled and cannot manually claim a trial.
There is no payment card, automatic charge or manual activation control.

Account plan, subscription period, complimentary access and trial expiration
are read from the authenticated status API; the extension never grants
entitlement locally or sends a trial activation POST. Stale account responses
are ignored. Only the first-party Console handles subscription management.
No cached plan is presented as current while offline. All four languages
use the shared theme.

Version 1.0.85 aligns onboarding and account UI with automatic trials.
The anonymous billing discovery endpoint still gates the offer independently
of checkout.

Version 1.0.84 reports capacity issues only as feedback for the latest local
add operation in the currently open add page or popup. A full-page warning
Toast lasts six seconds and links to the real subscription Console. Popup
shows a yellow Added locally button and a dismissible inline warning. True
local enrollment failures remain red and retryable. Normal local adds remain
unchanged. There is no quota banner in My Records or persistent warning on
reopening the popup. Server-confirmed catalog rejections are associated with
the specific pending mutation and record, and PDF errors with the specific
record and check time. Background failures for other records are not surfaced.
The PDF icon still carries a precise, retryable storage error tooltip.
Local additions and successful changes in a mixed batch are preserved.

Commercial UI acceptance runs inside the packaged MV3 browser suite
(`test/browser-commercial-ui.mjs`) against a disposable local HTTP fixture.
It exercises the disabled feature gate, signed-out Free reading, automatic
trial entitlement with no activation POST, paid and complimentary plans, expiry, offline/device-limit
states, and actual catalog/PDF quota rejections. Light/dark screenshots are
included in the existing CI UI artifact. The fixture simulates the completed
native onboarding step and signed-in identity; native permissions, login
callback, upgrade and account isolation have separate existing browser tests.
No Paddle Live operation or production data is used. Payment sandbox lifecycle
and final operational acceptance remain under #200 and Website #99.


## Cross-repository commercial contract

The Online device contract workflow exercises the actual extension account
client against the pinned Website Worker and a disposable migrated D1.
In addition to admission, renewal, revocation and downgrade, it checks
invite-only signup, verification using the generated email URL, automatic
seven-day Pro entitlement, agreement between web and extension billing status,
legacy non-mutating trial requests, and expiry back to Free without deleting
local data. The fixture preserves a pre-migration account to verify that
existing registrations are not retroactively granted a trial.
This is isolated integration evidence, not evidence of production migration
or a real Paddle payment.
