# Windows native uninstall qualification (#165)

The independent **CRX Windows uninstall** workflow runs on relevant PR changes
or manual dispatch, on Windows Server 2025 x64 and Windows 11 ARM64. It does not
allocate macOS runners and is not a production publication gate. The original
native installation, five-update and data-retention release gates are unchanged.

Each runner installs one real full-payload signed disposable CRX through the
existing trusted HTTPS/R2 fixture and native consent, solely as test setup.
The shared fixture producer prepares the existing six-package format but this
workflow neither publishes higher fixture versions nor performs any upgrades.
It then verifies:

1. The exact installed extension is removed through its own Edge UI card and
   normal native confirmation, with a fresh hydrated list confirming absence.
2. Only the disposable authorization policies are revoked; the unrelated
   sentinel policy remains unchanged.
3. Following a normal browser restart, the test extension is absent from the
   installed list, package directory and installation metadata. Chromium's
   non-installation bookkeeping is not treated as an installed extension.
4. Browser shutdown, exact registry cleanup and isolated R2 cleanup succeed.

The website's generated removal command is separately exercised by
swordlab-website#92; this test uses equivalent disposable registry revocation.
No production identity, account, signing key, forced install or internal
extension removal API is used. It does not claim consumer Windows x64 or
uninstall-after-upgrade coverage.

For manual qualification after the workflow is on main:

```sh
gh workflow run crx-windows-uninstall.yml --ref main
```
