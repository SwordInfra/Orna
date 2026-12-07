# Commercial release acceptance (#200)

This checklist distinguishes merged implementation, isolated CI, deployed
configuration, real production device acceptance and operator-only payment
acceptance. A passing build does not establish successful payment or email
delivery. Keep the outstanding items open until there is evidence.

## Verified baseline (2026-12-07)

| Gate | Evidence |
|---|---|
| Website canonical commercial UI and protected routes | [#183](https://github.com/SwordInfra/swordlab-website/pull/183), [#185](https://github.com/SwordInfra/swordlab-website/pull/185), [#186](https://github.com/SwordInfra/swordlab-website/pull/186), [#172](https://github.com/SwordInfra/swordlab-website/pull/172); [main CI](https://github.com/SwordInfra/swordlab-website/actions/runs/47731811228) passed |
| Extension account/trial/quota UI | [#231](https://github.com/SwordInfra/Orna/pull/231), [#232](https://github.com/SwordInfra/Orna/pull/232), [#233](https://github.com/SwordInfra/Orna/pull/233) merged |
| Cross-repository contract | [#234](https://github.com/SwordInfra/Orna/pull/234), actual Worker and migrated disposable D1; invited registration, generated verification URL, automatic trial, expiry and Free/Plus/Pro device limits |
| Production signed extension | [1.0.85 release workflow](https://github.com/SwordInfra/Orna/actions/runs/47731834408), fresh macOS and Windows Edge acceptance and CRX publish passed; public update feed reports 1.0.85 |
| Production database | Read-only migration list reports no pending migrations; D1 migration journal contains 0030 and 0031; automatic trial registration table and both triggers exist |
| Production discovery | Account config HTTP 200, account and registration available, inviteRequired true; anonymous billing config HTTP 200, enabled true |
| Real independent production hosts | [1.0.85 mixed Edge/Chrome library/archive acceptance](https://github.com/SwordInfra/Orna/actions/runs/47733756323) dispatched on main with the dedicated acceptance account; failed on Edge initial cached cloud state and Chrome source permission. The earlier [Edge-only dispatch](https://github.com/SwordInfra/Orna/actions/runs/47733459757) failed the scenario/pair parameter guard before browser storage acceptance, not a product test failure |

The reviewed main configuration enables invitations, commercialization,
checkout and entitlement enforcement. This is a closed beta, not unrestricted
public registration. New verified registrations receive one automatic seven-day
Pro trial. Existing accounts are not backfilled. Local reading remains free.
No physical cloud-data cleanup is part of this release.

The follow-up acceptance harness waits for the actual cloud mode after account
transition and skips the unnecessary global site grant only on the online
archive receiver. The receiver must lack source-origin access before and
after restoring the native R2 reader. All archive-byte and reverse-rename
assertions remain required. Production revalidation is still pending.

## Remaining acceptance

- Online archive acceptance [47746601275](https://github.com/SwordInfra/Orna/actions/runs/47746601275)
  passed on main ac601ed (1.0.85), including independent hosts, catalog
  restoration, R2 integrity and reverse metadata sync.
- Local archive acceptance [47748255639](https://github.com/SwordInfra/Orna/actions/runs/47748255639)
  was blocked during settings preparation: the dedicated acceptance account
  has a complimentary Plus grant, and the production API correctly rejects
  enabling Pro-only local PDF storage. The coordinator now checks the actual
  authenticated entitlement before changing settings. An authorized operator
  must grant Pro to that dedicated account through Admin before rerunning.
  Do not modify actual customer entitlements or bypass the production gate.
  Use the same existing dedicated account; no additional environment or
  payment is needed. Confirm the local archive and native progress round trip
  in the subsequent run.
- Website [#179](https://github.com/SwordInfra/swordlab-website/issues/179):
  owner-assisted real invitation issuance and verified signup, including
  email delivery and Turnstile. The production schema and feature discovery
  are verified, but the isolated Worker test does not establish live delivery.
- Website [#99](https://github.com/SwordInfra/swordlab-website/issues/99):
  consume the independent Paddle acceptance record, including runtime key
  least privilege (#148), payout/Retain configuration (#152), genuine signed
  webhook and checkout/lifecycle evidence (#153/#177), and test subscription
  and discount cleanup (#178). Do not use an artificial customer or submit
  a real payment to finish a checklist.
- Verify admin entitlement and usage reporting for the dedicated test account,
  and support/monitoring readiness. Keep customer data, invite codes, payment
  identities, secrets and private artifacts out of public issues and CI logs.
- Record owner approval for closing #200 and for any later change to public
  registration. No automatic opening of registration or deletion of retained
  data is part of completing this checklist.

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

Cloud Sync Off pauses synchronization, not deletion. Entitlement loss
starts a 60-day retention window. Restoration within that window resumes
access; expired old datasets remain logically inaccessible even after a later
grant. Physical deletion and a new post-expiry dataset lifecycle remain
separate decisions. Never erase data as a rollback measure.
