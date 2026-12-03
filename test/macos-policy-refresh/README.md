# macOS Edge silent authorization research

## Current goal: no additional user action

After ordinary user-approved profile installation on an unmanaged Mac, require
both exact current-user mandatory policies within **10 seconds** (ideally
1–3 seconds), without restarting, scripts, helpers, new tabs, or Reload Policies.
A 15-minute periodic poll is not a product candidate.

The first research round compared two user-scoped profiles on independent
macOS runners using the same LaunchServices/CDP fixture:

- **passive-launchservices**: current ManagedClient.preferences payload.
- **passive-direct-launchservices**: com.microsoft.Edge application-domain
  payload with the identical two keys and ordinary user consent.

Chromium's PolicyLoaderMac watches the current user's managed plist path.
A different payload format is a hypothesis for a different notification
path, not a confirmed solution. See
[Chromium loader](https://github.com/chromium/chromium/blob/main/components/policy/core/common/policy_loader_mac.mm)
and [macOS configuration profile layout](https://pages.nist.gov/macos_security/configuration-profiles/configuration-profile-layout/).

The experiment observes live policies in the original Edge process, preserves
existing tabs and tracks all CDP page targets. The budget is 10 seconds after
detecting the installed profile; a late update cannot qualify. Two additional
seconds check stability. The fresh observer on failure is diagnostic only.
Workflow success means the experiment executed: inspect result.json qualified
and readyAtMs. A profile rejection or setup failure is not a successful probe.
Real macOS runners are necessary to exercise native profile installation and
policy notifications. Any positive candidate also needs real CRX installation
and a default Edge instance acceptance before production rollout.

## Result of the payload A/B experiment and next diagnostic

Run 47137393961: both profiles were installed, the current user's managed
plist was created, but neither format activated the exact policies within
the 10-second budget. Both remained inactive in a fresh observer. The
original process and tabs were preserved. CI success meant execution, not
qualification. The two runners used nearby but different Edge builds
(158.0.4370.33 and .45); neither produced a positive result.

The completed diagnostic round ran one MCX profile on one real macOS runner
(passive-diagnostic-launchservices). Record the original browser's managed
preference file descriptors and login/console user before installation and
after the frozen passive verdict. Descriptor presence/absence is only a
diagnostic clue, not proof of notification delivery. After a failed passive
probe and the fresh observer, use the already verified native command as
a positive control in the same process, recording its separate before/after
policy rows, process/tab preservation and latency. If policies have become
active late, skip the native control to avoid misattribution. Never change
the passive verdict based on this control. The control does not establish a
web-only refresh solution and does not ship any script or helper to users.
The prior A/B matrix is available through explicit passive-pair dispatch.

## Diagnostic result and direct-install candidate

Run 47139991894: both before and after profile installation, the only
observed managed preference descriptor was /Library/Managed Preferences.
The profile file was created; passive refresh remained inactive. The
separate native control activated both exact policies in 1,238 ms without
new targets or a process change. This supports a watcher/notification
problem, but does not prove which browser component is responsible.

The new default research mode is direct-install-launchservices. Instead of
assuming an inactive policy observer rules out installation, test the actual
user journey: preload the normal HTTPS fixture website, install the ordinary
user profile, then click its genuine signed CRX link without a reload or
helper. Use the existing scoped R2 staging/cleanup and disposable signing
identity, with a minimal inert extension payload. Require the normal Add
extension consent within 10 seconds of clicking, exact effective policies,
verified extension ID and version, and survival of the original browser and
tabs. The test may spend up to 30 seconds verifying runtime after the prompt;
that is not a user-facing policy wait. The diagnostic runtime observer tab
exists only in CI and is opened after the native installer creates its files.
If the first attempt never reached consent or runtime, freeze its negative
result and run a separate native refresh/installation control. The control
cannot qualify the candidate. A successful direct-install test would still
need full Orna and default-profile validation before production.

Chromium's off-store install check reads cached allowed sources:
[ExtensionManagement::IsOffstoreInstallAllowed](https://chromium.googlesource.com/chromium/src/+/HEAD/chrome/browser/extensions/extension_management.cc).
Edge might differ; this experiment measures its real installation behavior.
No production installation path changes, broad permission grants, or
security setting changes are included. R2 credentials are restricted to the
existing staging/cleanup steps of same-repository PRs; never pass them to
the browser. This replaces the default diagnostic matrix with one macOS
runner; the previous modes remain explicitly dispatchable.

## Historical native comparator

The original experiments established that installing a normal user configuration
profile alone did not activate the policies within 30 seconds, even with Edge
launched through LaunchServices (run 47072912320, qualified=false). The native
handoff succeeded in run 47057893243 with a custom data directory. This is the negative baseline.

The production candidate for the default browser is:

```sh
"/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" \
  --refresh-platform-policy --no-startup-window
```

For an explicitly configured data directory, use that exact directory as the
additional argument. Do not restart the browser or manually reload policies.

Explicit workflow dispatch retains the historical native acceptance fixtures:
- **native**: real Edge, isolated data directory, CDP records all newly created
  page targets and existing browser PID and pages. Both exact mandatory
  current-user platform policies must be effective after the native command.
- **native-default**: disposable hosted runner, ordinary Edge data directory,
  no user-data-dir or remote debugging switch. The fixture prepares the
  policy observer before installing the profile, uses the browser's Export
  to JSON for exact live policy values, and samples original window IDs and visible tab titles without AppleEvents.
  This checks the default command and sampled visible window/tab stability; only the
  CDP fixture can observe every transient target. Test-only UI interaction is
  not part of production refresh.

The workflow fails if native refresh does not qualify. No signing or production
credentials, managed-device enrollment, changes to Gatekeeper, native host,
or permanent companion app are required. Neither test proves that a webpage
can execute a native command. Website integration requires a separate
user-authorized launch mechanism; no production flow is changed here.

The user verified the native command on a real default Edge instance, but
downloaded scripts and restart URIs do not meet the transparent installation
goal. The historical native-default desktop/OCR CI remains unresolved; the
new default research matrix is not evidence that it passed. No production
code or security settings are changed.
