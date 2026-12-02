# Windows native CRX feasibility (#165)

This experiment is deliberately isolated from regular pull request CI and
production publishing. Microsoft documents an Active Directory requirement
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

The experiment branch's push workflow is independent of ordinary PRs; restore
a scoped Windows workflow via PR only after genuine evidence.


## First run

[Run 46901497198](https://github.com/SwordInfra/Orna/actions/runs/46901497198)
verified Edge 158 on non-domain-joined Windows Server 2025, without MDM or
Entra enrollment: exact HKCU policies active, HTTPS/R2 CRX consent and install,
restart, on-demand native 0.0.58 -> 0.0.59 update and sentinel retention.
The job failed only in registry cleanup due to Windows PowerShell 5.1
top-level JSON array handling. The next run must verify cleanup as well.
This does not establish unmanaged consumer Windows 11 or periodic updates.
