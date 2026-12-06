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

Version 1.0.83 ships this UI. The Website billing discovery endpoint and the
commercial feature gate control whether it appears, independently of the
checkout flag. Purchasing remains disabled until explicitly launched.
Version 1.0.84 adds account-scoped cloud record and PDF capacity notices in
My Records. Record quota rejection preserves pending local additions, commits
other successful changes, and permits existing progress sync. The banner is
not cleared by targeted progress sync or settings refresh. PDF storage quota
errors remain retryable, abort the failed transfer, and show a distinct
tooltip and subscription management link. Existing local records are not
deleted. The service remains authoritative for quotas; releasing capacity or
changing the plan permits subsequent retries.

Real browser UI evidence and final commercial launch acceptance remain
follow-ups under #199 and #200.
