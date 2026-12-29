# Self-hosted CRX3 distribution

This is the second stage of [#157](https://github.com/SwordInfra/Orna/issues/157),
tracked by [#164](https://github.com/SwordInfra/Orna/issues/164). The signed CRX channel uses a stable RSA signing identity and is the sole production distribution.

## Release architecture

The Linux extension release workflow builds the minified Orna runtime.
The CRX builder adds the pinned signing identity, update_url and official
installation-page handshake. It preserves the common runtime.
Chrome and Edge use the same CRX3 bytes and extension ID. The browser verifies
and installs updates itself; neither a Native Host nor filesystem updater is
required.

## In-extension update

Production CRX installations expose **Settings → Software Update** in both
the toolbar popup and the full library, immediately before About. **Check for
updates** reads the existing public SwordLab release metadata endpoint and
validates the installed extension ID and published version. The request includes
the current manifest version and returns up to ten verified release notes in
newest-first order. Notes are displayed in the user's language in the existing
Software Update card; older versions are collapsed. **Later** dismisses the
notice for that version, without requesting a native update or disabling the
browser's own automatic updates. Missing notes do not block an otherwise
valid newer version.
Opening either view may reuse a five-minute discovery cache; it never invokes
the browser's on-demand API or requests a permission automatically. If the
existing optional SwordLab site access is absent, an explicit check may request
that origin only. No new required permissions are added.

**Update now** invokes `runtime.requestUpdateCheck()` only for a known newer
release. Its `update_available` response does not prove the package is staged.
Only `runtime.onUpdateAvailable` confirms readiness; an explicit pending
update intent then calls `runtime.reload()`, or an already staged version
can be activated without another native check. Browser throttling or a
temporary no-update response retains the discovered version and offers a
manual retry; no automatic native retry loop is added. A 90-second intent
deadline bounds the waiting state. The browser's automatic update schedule and
idle installation remain in effect; a passive readiness event does not force
a reload.

The event-driven MV3 worker shares discovery, intent, readiness, and dismissal
state through extension session storage. Concurrent views cannot duplicate
a native request or activation. The installed manifest is authoritative;
the extension never reports the target as installed until the new runtime
loads. The red count and dismissible notice indicate a newer discovered or
staged version. Clicking the notice opens the existing Software Update section
in either view without starting an update; its close button only dismisses
the notice. Immediately before an explicitly requested activation, Orna
persists the source version, staged target and timestamp in local storage.
The new runtime verifies its installed version and the browser's update event,
consumes the intent, and focuses or opens Software Update with a one-time
localized success toast. Unrelated automatic updates, same-version reloads,
expired intents and failed activations do not open a success page. Upgrading
from a version without this durable marker cannot retrospectively identify
an explicit activation. No native messaging, file replacement, or direct CRX
installation is implemented in this flow.

The production artifact is independently verified for CRX3 header, pinned RSA
public key and ID, signature, version, manifest and safe ZIP entries. Test
packages use disposable signing identities. The macOS acceptance harness shares
the release-format packer/verifier and uses isolated fixtures on the official HTTPS origin. Native
on-demand update, restart and data continuity are exercised; periodic scheduling
and the eventual official website's installation flow are not established by
this harness.

## Native acceptance cadence

Automatic change-scoped native acceptance is restored after the independent
[successful macOS Edge and Chrome run](https://github.com/SwordInfra/Orna/actions/runs/46886535593).
Both browsers installed the full CRX through the real signed R2 transport,
restarted, requested and downloaded the 0.0.58 to 0.0.59 native update, activated
it by browser restart and retained the test sentinel. Periodic background
update scheduling and idle activation were not verified.

Routine business logic and version-only PRs use Linux CI. Changes to the
package/profile generator, release transport, common payload builder, native
harness or its execution/scope logic trigger both real browsers. A new or
reopened PR compares the full PR diff; synchronize events compare incremental
changes; missing history fails safe. Fork PRs use Linux checks; native jobs
requiring R2 credentials run only on trusted repository branches. Manual
dispatch always runs both browsers. Preserve the Linux harness and package
tests. A skipped job is not new acceptance evidence.

Windows Edge native acceptance runs separately on relevant shared transport
or Windows-specific changes, or on manual dispatch. The independent
[passing Windows run](https://github.com/SwordInfra/Orna/actions/runs/46902998618)
verified ordinary installation, restart, native on-demand update, sentinel
retention, and cleanup using only exact current-user registry policies on
non-domain-joined Windows Server 2025. Consumer Windows 11 acceptance remains
outstanding; hosted Windows acceptance is not consumer Windows 11 acceptance.
See [Windows native acceptance](../test/crx-windows/README.md).

### Mandatory production release gate

For each new publishable manifest version on main, Extension release invokes
the independent Windows and macOS acceptance workflows via `workflow_call`.
Both use the exact release commit, disposable signing identities, real branded
Edge and Chrome, and isolated HTTPS/R2 fixture paths. On-demand updates (five consecutive
activations), restart, reading-record/progress/cover retention and cleanup must
succeed. The final native gate rejects failed, skipped, cancelled or incomplete
prerequisites, even if the called workflow itself would otherwise be green.
Only after both gates, Linux validation and package verification succeed may
the protected `orna-production` job sign and publish the immutable CRX and
advance update.xml. No production signing key is passed to either acceptance
workflow. No new version means no release-triggered native runs.

Each macOS browser can start as soon as a runner is available. The two jobs
use separate VMs, disposable keys, random R2 prefixes and evidence artifacts.
Each installs the pinned Wrangler CLI once while building the OCR helper.
Independent fixture transfers and cleanup run in batches of up to three.
All in-flight uploads settle before cleanup, even on failure. The initial
update XML follows the payload uploads. The five subsequent update offers
remain sequential and each requires verified activation before the next.

Standalone scoped PR and manual workflows retain their existing coverage,
including both browsers. Chrome is now a public release requirement. Native platform runners are necessary for actual policy,
consent, installation and activation behavior. Routine PRs still use Linux
unless their changes require native verification.

To exercise the same two reusable release gates without signing, publishing
or changing the release pointer, manually dispatch Extension release on a
trusted branch with `native_gate_only=true`:

```sh
gh workflow run extension-release.yml --ref <branch> -f native_gate_only=true
```

Windows Server 2025 does not establish consumer Windows 11 compatibility.
The release gate validates browser-managed on-demand activation, not periodic
update scheduling, live-account retention or the entire official consumer
installation wizard.


## Public artifacts

- `https://assets.swordlab.dev/orna/crx/update.xml`: one stable ID, current
  version and immutable CRX URL, no-store.
- `https://assets.swordlab.dev/orna/crx/releases/<sha256>/Orna-<version>.crx`:
  shared, signed, content-addressed artifact.
- `https://assets.swordlab.dev/orna/crx/profiles/Orna-edge.mobileconfig` and
  `https://assets.swordlab.dev/orna/crx/profiles/Orna-chrome.mobileconfig`: deterministic, user-removable macOS
  configuration profiles. They authorize the official install page and
  stable CRX artifact path, exact account-scoped R2 CRX object prefix, and specify the Orna ID. No force-install, MDM enrollment,
  broad wildcard domain or global blocklist. Profiles do not disable other
  existing browser policies. They are not Apple-signed profiles; the user
  explicitly reviews and approves them in System Settings.

The release script publishes and fetches back the immutable CRX, both browser
profiles, and private versioned release notes before advancing the update XML.
See [release notes authoring](../release-notes/README.md) for the mandatory
contents and verification contract. The website reads only the published
predecessor chain; staged notes are not discoverable. The Chrome profile is issued only by
the authenticated website installation endpoint; native update transport stays shared.
Chrome native qualification passed on [macOS](https://github.com/SwordInfra/Orna/actions/runs/50433073795),
[Windows Server 2025](https://github.com/SwordInfra/Orna/actions/runs/50433073736),
and [Windows 11 ARM64](https://github.com/SwordInfra/Orna/actions/runs/50433429537).
Windows 11 x64 consumer desktop remains separately unverified. It refuses version regression,
identity changes, conflicting same-version bytes, and a pointer changed during
staging. All main release jobs are serialized by the existing workflow group.

## Activation (repository owner)

CRX publication is enabled for maintainer acceptance of the signed release; formal public launch remains a separate decision. It is the only production distribution channel; old ZIP and installer publishing jobs are removed.
Deploy the CRX asset routes in the unified swordlab-website Worker first.
CRX and profile requests must use short-lived R2 presigned downloads (HTTP 307),
not Worker body proxying. The release verifier follows exactly one redirect
to the pinned account and exact immutable object path. Update XML remains a
stable control-plane endpoint. R2 objects use no-store; content-addressed
keys retain immutability. Keep the download bucket private and use a separate
read-only signing credential in the website.

The independent macOS acceptance linked above verified native installation,
restart and on-demand update through the real R2 signed redirect path, including
MIME, filename and ordinary user consent. Revalidate native changes with the
scoped workflow. The earlier same-origin experiment alone was insufficient.
Use only disposable signing identities and a random isolated `orna/crx-ci/` prefix in the existing private downloads bucket; never upload a test CRX into the production release prefix. See the [real R2 acceptance harness](../test/crx-acceptance/README.md).
 Set up the dedicated
production signing identity through the repository's Actions settings. Keep
the RSA private key securely backed up outside the repository and never reuse
the legacy installer key or a disposable test key.

- Environment secret: `ORNA_CRX_PRODUCTION_SIGNING_KEY` (RSA private key in PEM), in the `orna-production` environment restricted to the exact `main` branch. Do not create a repository secret with this name.
- Actions variable: `ORNA_CRX_PUBLIC_KEY` (base64 SPKI DER public key, not secret).
- Actions variable: `ORNA_CRX_EXTENSION_ID` (32 lowercase a–p characters derived
  from the first 16 bytes of SHA-256 of the SPKI DER, converting each hex nibble
  0–f to a–p).
- Existing Cloudflare release credentials are reused.
- Set `ORNA_CRX_RELEASE_ENABLED` to `true` only when the signing identity,
  public asset routing and acceptance gates are ready.

The secret is supplied only to the trusted main Linux signing step and the explicit manual identity verification job. Both jobs bind to `orna-production`; the new secret name deliberately prevents fallback to the old repository-level secret.

### Signing secret migration

1. Confirm the environment deployment branch policy is selected branches and tags, with only the branch `main` allowed and no tag patterns.
2. From the owner’s secure private-key backup, set the environment secret (do not regenerate the key):

   ```sh
   gh secret set ORNA_CRX_PRODUCTION_SIGNING_KEY --env orna-production --repo SwordInfra/Orna < ~/.config/swordlab/orna-crx/signing-key.pem
   ```

3. After the workflow changes are merged, manually dispatch **Verify CRX production signing identity** on main, while CRX release remains disabled. It verifies the private key and the independently pinned public key/ID without publishing or exposing the key.
4. Only after successful verification, remove the old repository-level `ORNA_CRX_SIGNING_KEY` secret. Confirm the production key exists only in the protected environment and secure offline backups. Never attempt to extract a stored GitHub secret through a workflow.

The production release job fails closed if the environment secret is missing. Do not enable publication until the migration, branch protections and native acceptance gate are complete.

The builder fails if the signing key does not match the independently pinned public key/ID or if the
identity is the legacy one. Once the public pointer exists, it binds the
identity across releases. Do not rotate the identity; protect and back up the
production key. Never put private material in source control, artifacts or
logs.

Dispatch the existing Extension release workflow on main once enabled. The CRX version preflight publishes only a new version and permits retries of failed releases.

## Web installation

The website fetches the official update XML to determine the current
version and immutable CRX link, and use the corresponding profile for the
detected browser on macOS, or the Windows current-user authorization file. The install link is a direct browser navigation; retain the
official install page's full referrer (the path has no sensitive query data) so
the browser can match both approved URL patterns.

After installation, call the pinned CRX ID with the external message
`{type:'orna-crx-install-status'}` from the exact official download page.
Require `ready:true`, `channel:'crx'`, the expected ID, browser, and version.
Do not mark installation successful from a mere completed download.
After verification, the explicit Get started action sends
`{type:'orna-crx-open-library'}` to the same pinned extension ID.
The extension validates the official top-level sender and navigates that same
installation tab to its own library page. The Software Update action similarly
uses the originating install tab; neither action creates another tab or redirects
a tab that has already navigated elsewhere.
Older versions without this action require opening Orna from the toolbar.
The official Install page supports Edge and Chrome on macOS and Windows, for all activated accounts, including Free. The browser manages subsequent signed updates.
