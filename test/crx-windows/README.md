# Windows native CRX acceptance (#165)

This workflow is independent of production publishing and only runs Windows
for native Windows-relevant changes or explicit dispatch. Microsoft documents an Active Directory requirement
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
  A positive result still requires a real unmanaged Windows 11 check before
  enabling the website installation flow. No public Windows install claim yet.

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
then execute `gpupdate.exe /target:user /force /wait:30`. Record exit status,
elapsed time and output. The same running Edge must report the exact policy
values with status OK without clicking Reload policies or restarting; the
normal signed CRX install must then complete in that process. A successful
gpupdate command alone is not a passing result. This experiment is on the
disposable Windows Server runner, not a consumer Windows 11 machine.

The shared native acceptance now requires five immediate consecutive signed CRX updates using one browser process and an explicit reload after each matching ready event; it verifies reading data after every upgrade and a final restart. See the [shared harness](../crx-acceptance/README.md).
