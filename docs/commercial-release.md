# Commercial release acceptance (#200)

This checklist distinguishes merged implementation, isolated CI, deployed
configuration, real production device acceptance and externally owned payment
acceptance. A passing build does not establish successful payment or email
delivery. Track the Orna business workstream separately from Paddle #99;
keep unverified requirements explicit.

## Verified baseline (2026-12-07)

| Gate | Evidence |
|---|---|
| Website canonical commercial UI and protected routes | [#183](https://github.com/SwordInfra/swordlab-website/pull/183), [#185](https://github.com/SwordInfra/swordlab-website/pull/185), [#186](https://github.com/SwordInfra/swordlab-website/pull/186), [#172](https://github.com/SwordInfra/swordlab-website/pull/172); [main CI](https://github.com/SwordInfra/swordlab-website/actions/runs/47731811228) passed |
| Extension account/trial/quota UI | [#231](https://github.com/SwordInfra/Orna/pull/231), [#232](https://github.com/SwordInfra/Orna/pull/232), [#233](https://github.com/SwordInfra/Orna/pull/233) merged |
| Cross-repository contract | [#234](https://github.com/SwordInfra/Orna/pull/234), actual Worker and migrated disposable D1; invited registration, generated verification URL, automatic trial, expiry and Free/Plus/Pro device limits |
| Production signed extension | [1.0.85 release workflow](https://github.com/SwordInfra/Orna/actions/runs/47731834408), fresh macOS and Windows Edge acceptance and CRX publish passed; public update feed reports 1.0.85 |
| Production database | Read-only migration list reports no pending migrations; D1 migrations 0030–0032 applied; automatic trial registration table and both triggers exist; reusable invitation type column present |
| Production discovery | Account config HTTP 200, account and registration available, inviteRequired true; anonymous billing config HTTP 200, enabled true |
| Registration business acceptance | Website [#188](https://github.com/SwordInfra/swordlab-website/pull/188), [#189](https://github.com/SwordInfra/swordlab-website/pull/189); [main CI](https://github.com/SwordInfra/swordlab-website/actions/runs/47840181369) passed. Real Worker/disposable D1, ordinary/test invitation issuance and revocation, two independent registrations on one test code, generated verification links, automatic Pro trials and replay protection |
| Production registration security | [47840344014](https://github.com/SwordInfra/swordlab-website/actions/runs/47840344014) passed on Website main 9261642: invite-only configuration, anonymous session and entitlement isolation, dummy Turnstile rejection and real Siteverify test-key success/invalid/replay. One active reusable test invitation exists; the configured CI secret is present. This negative probe cannot establish code validity, successful production signup or live mail delivery |
| Production account and usage data | Read-only dedicated-account D1 audit: verified account, active Pro grant, Orna Cloud mode, nonnegative integer logical storage, matching record classification counts and nonnegative progress count. Account ID was matched privately against the existing acceptance identity. No grant or account mutation |
| Production access boundaries | Anonymous account/billing config HTTP 200; usage, cloud usage and devices HTTP 401 (no-store); legacy /api/admin/orna/users HTTP 404; both protected Admin users and invitation APIs redirect to Access login with no-store. This is not authenticated Admin response acceptance |
| External payment evidence (reference only) | Website [#177](https://github.com/SwordInfra/swordlab-website/issues/177), [#152](https://github.com/SwordInfra/swordlab-website/issues/152), [#178](https://github.com/SwordInfra/swordlab-website/issues/178) closed: real-card zero-total Plus, signed events and canonical entitlement, Retain configured, test subscription canceled and discount archived. Dashboard-only settings/archival were accepted by owner attestation. Further Paddle tasks stay in Website #99 |
| Production online PDF archive | [47746601275](https://github.com/SwordInfra/Orna/actions/runs/47746601275) passed on main ac601ed (1.0.85): independent Edge/Chrome hosts, catalog restore, R2 byte integrity and reverse metadata sync |
| Production local PDF archive | [47749204677](https://github.com/SwordInfra/Orna/actions/runs/47749204677) passed on the same release: missing local source, R2 integrity, shared record ID and native page 7 to page 3 round trip on independent hosts |
| Acceptance harness | [#236](https://github.com/SwordInfra/Orna/pull/236) and [#237](https://github.com/SwordInfra/Orna/pull/237) merged, all applicable PR checks green; main 7e3682e [CI](https://github.com/SwordInfra/Orna/actions/runs/47750369991) passed |

The reviewed main configuration enables invitations, commercialization,
checkout and entitlement enforcement. This is a closed beta, not unrestricted
public registration. New verified registrations receive one automatic seven-day
Pro trial. Existing accounts are not backfilled. Local reading remains free.
No physical cloud-data cleanup is part of this release.

## Production acceptance lessons

The first online archive attempts failed the scenario/pair guard and later
the initial cached cloud state and Chrome source permission assertions.
[#236](https://github.com/SwordInfra/Orna/pull/236) corrected those harness
issues without weakening archive integrity, source-origin isolation or
reverse metadata checks; the rerun passed.

The initial local archive run returned HTTP 403 during settings preparation
because the dedicated acceptance account held a complimentary Plus grant.
This was correct enforcement of the Pro-only capability. The owner
upgraded the dedicated account to Pro; the subsequent production run
passed. Keep this existing account on a long-lived complimentary Pro grant
for functional acceptance, with no payment, additional environment or
CI admin privileges. Each scenario sets its complete Cloud Sync settings.
Free/Plus/Pro differences, quotas and entitlement transitions are exercised
in isolated Worker/D1 and browser tests. The merged preflight checks the
real entitlement before settings mutation; never relax the production gate
or alter actual customer entitlements to make a test pass.

## Remaining Orna acceptance

- Website [#179](https://github.com/SwordInfra/swordlab-website/issues/179):
  a read-only production aggregate on 2026-12-07 found one ordinary invite
  (unclaimed), one active test invite, no pending new registrations and no
  automatic trial rows. Positive production invitation signup and inbox
  delivery are not established by the completed API tests. For final evidence,
  complete one genuine production signup with an owner-controlled mailbox,
  follow the real verification link, then check the effective Pro trial and
  seven-day duration through the entitlement API or scoped read-only D1
  audit. Do not require this manual challenge on every commit; do not bypass
  production Turnstile or manufacture verified users. If explicitly deferred,
  record the limitation and owner decision rather than marking it passed.
- Operational readiness: the dedicated-account production data and anonymous
  Access boundaries have been checked; authorized invitation issuance and
  the owner-operated Pro grant have succeeded. The authenticated Admin
  usage view remains independently covered by Worker and UI CI, not by a
  production authenticated read. Keep this distinction and record any
  outstanding production monitoring/support ownership confirmation.
- Website [#99](https://github.com/SwordInfra/swordlab-website/issues/99)
  remains an external payment acceptance dependency, tracked by its own
  owner/workstream. Consume its conclusions; do not duplicate or mutate
  Paddle acceptance, credentials, subscriptions or operational settings
  here. Orna business implementation completion and public release
  authorization are separate from that external workstream.
- Record owner approval for closing #200, and separate explicit authorization
  before any later change to public registration. No automatic opening of
  registration or deletion of retained data is part of this checklist.

## Operations and rollback

Use [Website billing contracts](https://github.com/SwordInfra/swordlab-website/blob/main/docs/orna-billing.md)
and [payment operations](https://github.com/SwordInfra/swordlab-website/blob/main/docs/orna-payment-provider.md)
as the server-side authority. Monitor Worker error rates, authenticated
entitlement/usage failures, rejected device admissions, R2 upload failures,
webhook delivery/reconciliation and billing support reports. Distinguish a
capacity denial from a service outage. Never disclose raw customer data.

For an incident involving payment creation or management, a reviewed Website
PR can disable ORNA_CHECKOUT_ENABLED independently of entitlement enforcement;
verify that new payment mutations fail closed and that trusted webhook and
reconciliation processing continue. Do not blindly disable cloud entitlement
enforcement or revoke devices. Invitation-only registration is an independent
server setting; leave it enabled unless the owner explicitly changes it.
Provider-side transactions already in progress require the payment runbook.
Do not promise that a website gate revokes an already issued provider token.

For extension incidents, follow [CRX release operations](crx-release.md).
Publish a reviewed fix through the normal signed monotonically increasing
version channel; do not downgrade user schemas or bypass required native
acceptance. Keep additive D1 migrations and R2 objects intact. Check schema
compatibility before rolling back a Worker version. Local data must remain
readable even if synchronization or billing services fail.

Cloud Sync Off pauses synchronization without deleting data. Loss of Cloud
Sync entitlement restricts access, not data lifetime. Restoring eligibility
at any later time restores access to existing cloud data according to the
current plan and sync settings. Historical archived data and compatibility
tokens are handled separately in SwordInfra/swordlab-website#211 and #248.
Explicit user-requested cloud erasure is separate from entitlement loss.
Never erase data as a rollback measure.
