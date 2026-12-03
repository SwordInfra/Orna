# Windows native CRX acceptance (#165)

This workflow runs for Windows-relevant PR changes, explicit dispatch, and every new production CRX release before signing and publishing. Microsoft documents an Active Directory requirement
for self-hosted Windows extensions outside Edge Add-ons:
https://learn.microsoft.com/en-us/deployedge/microsoft-edge-manage-extensions-webstore

The experiment tests whether the normal install-source and allowlist policies
are sufficient on an unmanaged Windows hosted runner. It does not join a domain,
enroll MDM, disable extension verification, enable Developer mode, force-install,
or use a native helper. A blocked result is evidence, not a passing test.

- Linux stages a disposable full-payload CRX and higher version through the
  existing private R2 fixture path; no production signing key is supplied.
- Windows records OS type and enrollment status and refuses existing relevant
  policies. Only the exact test ID and three test origins are configured under
  HKCU. Browser policy must report the complete active values.
- Normal website link, browser consent, restart, on-demand signed update and
  storage sentinel use the same acceptance harness as macOS.
- Registry cleanup removes only test-created keys with expected values.
  A separate Linux cleanup job deletes the exact R2 fixture objects.
- Hosted windows-2025 is Windows Server, not consumer Windows 11.
  Public Windows support is Edge. A separate hosted Windows 11 ARM64
  qualification passed in run 47090410880 (#208).

The scoped Windows workflow runs on trusted PR branches or manual dispatch;
Linux validation retains the Windows policy and trigger unit tests.
Changes only to Windows adapters do not allocate macOS runners.


## First run

[Run 46901497198](https://github.com/SwordInfra/Orna/actions/runs/46901497198)
verified Edge 158 on non-domain-joined Windows Server 2025, without MDM or
Entra enrollment: exact HKCU policies active, HTTPS/R2 CRX consent and install,
restart, on-demand native 0.0.58 -> 0.0.59 update and sentinel retention.
The job failed only in registry cleanup due to Windows PowerShell 5.1
top-level JSON array handling. The [second run 46902998618](https://github.com/SwordInfra/Orna/actions/runs/46902998618)
passed every job, including registry cleanup and R2 fixture deletion.
This does not establish unmanaged consumer Windows 11 or periodic updates.

## Automatic user-policy refresh experiment

Launch Edge before writing the disposable HKCU policies. Record the original
browser PID and initial policy rows, apply the exact allowlist and sources,
then invoke the existing Edge executable with the isolated user-data-dir and
`--refresh-platform-policy --no-startup-window`, matching the official website
authorization mechanism. Record exit status and elapsed time. The same running
Edge must report exact policy values with status OK without opening new or
transient pages, clicking Reload policies or restarting; the normal signed
CRX install must complete in that process. A successful command alone is not
a passing result. This experiment is on the
disposable Windows Server runner, not a consumer Windows 11 machine.

The shared native acceptance now requires five immediate consecutive signed CRX updates using one browser process and an explicit reload after each matching ready event; it verifies reading data after every upgrade and a final restart. See the [shared harness](../crx-acceptance/README.md).


## Windows 11 desktop qualification

Dispatch the same Windows workflow with `windows11=true` to use GitHub's
`windows-11-arm` hosted client-OS runner. The workflow checks the actual OS
caption, workstation product type and runner architecture and retains
`runner-identity.json` alongside the same real Edge acceptance evidence.
The standard x64 Server 2025 release gate and scoped PR coverage are unchanged.
This qualification covers Windows 11 ARM64, not a separate Windows 11 x64
desktop; it must pass the native test and cleanup without exceptions.

```sh
gh workflow run crx-windows-acceptance.yml --ref main -f windows11=true
```

The enrollment/policy-apply operation has a 120-second bounded budget for
slower desktop ARM64 system queries. The independent consent/cleanup commands
retain their original 25-second budget. Each enrollment check and policy
mutation stage is recorded in `policy-apply-stages.txt`; unknown registration
status or conflicting policy still fails the test.


## Native uninstall and authorization revocation

After the final upgraded browser restart, the Windows harness opens the
exact disposable extension's details to verify its identity, then clicks
the Remove control scoped to its installed-list card and confirms the normal
native removal dialog. An independent freshly loaded extension list must
show the test extension is absent before authorization is revoked; a removal
toast or a disabled extension alone is not sufficient. Each probe records
the current list and read-only package/preference state, so stale UI can be
distinguished from actual retained installation metadata.
It does not call an internal removal API or edit extension files/preferences.
Then it adds one harmless unrelated HKCU Edge policy sentinel, revokes only
the exact disposable install authorization, verifies the unrelated policy is
unchanged, and restarts Edge. The browser must no longer report the test
authorization or have the extension's installed package/preferences.
The final cleanup also removes the exact sentinel; a failure at any point
fails acceptance, including future Windows production release gates.

The website's generated removal command has separate real-Windows execution
coverage in swordlab-website#92; this harness exercises the equivalent
disposable registry revocation, not the production website download.
