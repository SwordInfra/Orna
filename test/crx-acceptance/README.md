# Self-hosted CRX acceptance

Tracks #163. The Linux job builds the full minified Orna payload. Two macOS
jobs test actual Chrome and Edge with ordinary removable user configuration
profiles, native consent, the existing trusted SwordLab HTTPS origin and real signed R2 downloads and disposable CRX
signing identities. No production private key, native host or managed-device
enrollment is used. The test observes the running version, stable test ID and
storage sentinel across installation, native on-demand update and restart. The browser is started before the profile is installed; the harness clicks Reload policies, confirms the exact effective policies in the same process, and installs the CRX with one native link click. Restart testing only happens after first installation.
The harness disconnects CDP while observing idle activation and records whether the staged native update activates in-session or only on normal browser restart. Periodic scheduling is not covered. A restart-only result does not establish in-session activation; production rollout must address that separately if required. CI-only GUI tools are not part of Orna.

The CRX distribution will be a new installation channel. Legacy extension-ID
continuity and existing-user migration are out of scope. The new production
signing key and ID must remain stable across releases (#164).

Phase 2 reuses the release-format CRX builder, independent signature/ZIP verifier
and profile generator in `scripts/crx_package.py`. The acceptance harness uses
a disposable identity and isolated R2 fixture path, and adds only its test
status page and marker. It does not publish a production release.

## CI scope

Native acceptance runs on relevant PR changes and manual dispatch
(`gh workflow run crx-acceptance.yml --ref <branch>`). Both Edge and Chrome
run on macOS for package/profile, release transport, shared builder, native
harness or workflow/scope changes. Routine changes use Linux only; Linux
validation retains all harness unit tests and CRX package checks. Forks do
not receive R2 credentials. A skipped job is not fresh acceptance evidence.
The independent [passing run](https://github.com/SwordInfra/Orna/actions/runs/46886535593)
verified on-demand updates and restart activation, not periodic scheduling.
See [release operations](../../docs/crx-release.md#native-acceptance-cadence).

## Real transport

No Quick Tunnel, local HTTP server, or separate Worker is used. Each trusted
same-repository CI job stages three disposable CRX versions, a removable profile,
an install descriptor and update XML under `swordlab-downloads/orna/crx-ci/<random-128-bit-id>/`.
The existing swordlab-website Worker generates the fixed HTML install page,
serves update XML, and redirects profile/CRX downloads to the exact private R2
object with a short-lived signature. Preflight validates the actual response
MIME, filename, account, key and downloaded bytes before opening the profile.
The browser itself follows the same signed redirects during native installation
and update. Only this run's six known object names are deleted on completion;
configure an R2 lifecycle expiration for the CI prefix to cover cancelled jobs.

The GitHub workflow uses the existing trusted repository Cloudflare API token
for staging, offering the new version, and cleanup (never the production CRX
signing key). Fork PRs run Linux checks; actual native acceptance must run on
a trusted same-repository branch before cutover. The browser subprocess never
inherits the R2 write credential. Deploy the website CI routes and configure
its read-only R2 download signing secrets first. Missing routes/credentials
fail preflight, not a fake success or fallback to a tunnel.

## Direct signed CRX overwrite experiment

After native-update verification, the third version is published only through the
fixture install link. The update feed remains pinned to the second version before
and after the click. The same browser process and signing identity must report the
third version without uninstalling; the local storage sentinel, a real Orna record
with PDF progress, and an IndexedDB cover must survive activation and restart.
Preflight records whether the browser actually returned throttled; a successful
direct overwrite alone does not imply that throttling was observed.

The second experiment separates package staging and actual runtime activation.
Use a short disposable extension name for native consent; the profile name
remains unchanged. Once the third package is staged, release all extension
views and CDP, observe idle activation, then try the installed extension's
`runtime.reload()` if needed. Record the activation mode and reload attempt.
A diagnostic restart after failed in-session activation never passes the
no-restart gate. Stage durations, bounded browser operations and independent
workflow step deadlines leave time to publish evidence and clean R2. On
failed browser cleanup, only the disposable spawned process may be killed;
forced cleanup does not count as successful normal shutdown.

## Extension-only direct update source
The passing website-origin overwrite does not establish extension-origin
installation. The third package now has a link inside the installed extension
fixture. Keep the existing source policies, HTTPS destinations, and native
confirmation unchanged. Do not publish a third-version website link, fabricate
a referrer, grant extra policy sources, or invoke privileged installation.
A blocked or unstaged download fails acceptance. Record onUpdateAvailable as
well as runtime activation, retention, and restart gates.
