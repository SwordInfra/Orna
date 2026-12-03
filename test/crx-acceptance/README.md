# Self-hosted CRX acceptance

Tracks #163. The Linux job builds the full minified Orna payload. Two macOS
jobs test actual Chrome and Edge with ordinary removable user configuration
profiles, native consent, the existing trusted SwordLab HTTPS origin and real signed R2 downloads and disposable CRX
signing identities. No production private key, native host or managed-device
enrollment is used. The test observes the running version, stable test ID and
storage sentinel across installation, native on-demand update and restart. The browser is started before the profile is installed; the harness clicks Reload policies, confirms the exact effective policies in the same process, and installs the CRX with one native link click. Restart testing only happens after first installation.
After the initial installation restart check, the harness publishes five consecutive native updates in one browser process. Each round calls requestUpdateCheck exactly once, requires the matching onUpdateAvailable event, then invokes runtime.reload and verifies the actual running version, stable identity, storage sentinel, reading record and IndexedDB cover. There is no browser restart, cooldown sleep, retry, direct CRX overwrite or manual browser update button between rounds. Any throttled response or restart-only activation fails. The final normal restart checks persistence. Periodic scheduling is not covered. CI-only GUI tools are not part of Orna.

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
same-repository CI job stages six disposable CRX versions, a removable profile,
an install descriptor and update XML under `swordlab-downloads/orna/crx-ci/<random-128-bit-id>/`.
The existing swordlab-website Worker generates the fixed HTML install page,
serves update XML, and redirects profile/CRX downloads to the exact private R2
object with a short-lived signature. Preflight validates the actual response
MIME, filename, account, key and downloaded bytes before opening the profile.
The browser itself follows the same signed redirects during native installation
and update. Only this run's nine known object names are deleted on completion;
configure an R2 lifecycle expiration for the CI prefix to cover cancelled jobs.

The GitHub workflow uses the existing trusted repository Cloudflare API token
for staging, offering the new version, and cleanup (never the production CRX
signing key). Fork PRs run Linux checks; actual native acceptance must run on
a trusted same-repository branch before cutover. The browser subprocess never
inherits the R2 write credential. Deploy the website CI routes and configure
its read-only R2 download signing secrets first. Missing routes/credentials
fail preflight, not a fake success or fallback to a tunnel.

The continuous-upgrades.json evidence records native status, ready version, browser PID, activation timestamps, inter-upgrade elapsed time, data retention, and failures for all attempted rounds. This verifies the actual browser APIs; the separate production controller and UI are covered by unit/integration tests.

Fixture HTTP transport retries transient connection/time-out errors and transient
HTTP responses at most twice, reacquiring and revalidating signed URLs and bytes.
The exact disposable-object cleanup retries failed idempotent deletes at most
twice and reports remaining filenames; incomplete cleanup still fails CI. No
native browser update check, activation, consent or integrity assertion is
retried or waived.
