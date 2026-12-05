# Subscription UI (#199)

The first-install permissions guide remains unchanged when the anonymous Website
billing discovery endpoint returns 404, times out, or returns malformed data.
Once enabled, completing permissions on a fresh install leads to the approved
Pro trial offer. Continue with Free opens the library without an account or
activation. Start free trial opens the normal account flow; after sign-in, the
account page shows the current effective plan and requires a separate explicit
activation. The server decides eligibility and starts the seven-day entitlement.
No card is requested and no automatic charge is created.

Account plan, subscription period, complimentary access and trial expiration are
read from the authenticated trial status API; the extension never grants
entitlement locally. Stale account responses are ignored; activation is bound to
the displayed account. Only the first-party Console handles subscription
management. No cached plan is presented as current while offline. All four
languages use the shared theme.

This staged change does not enable commercial features or increment the release
version. The Website billing discovery endpoint must be deployed first.
Quota-specific notices, real browser UI evidence and final commercial launch
acceptance remain separate follow-ups under #199 and #200.
