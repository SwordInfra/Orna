# Windows native CRX feasibility (#165)

This experiment uses the public browser, Microsoft Edge, on an unmanaged
GitHub-hosted Windows runner. It uses disposable CRX identities and isolated
real R2 signed downloads, reusing the native installation/update harness.
It applies only HKCU ExtensionInstallSources and ExtensionInstallAllowlist
with one test ID and three exact scoped URLs, never force-install, security
disabling flags, enterprise enrollment, or a persistent native helper.
Existing matching policy keys cause the experiment to fail closed.
The native Edge installation dialog is confirmed via the real Windows UI
only when the expected test title and exact Add extension button are present.

Record the real OS, domain/Entra join evidence, policy status, native install
and update outcome, test sentinel retention and screenshots. The Windows
Server hosted image is evidence about that environment, not a guarantee for
Windows 10/11. Microsoft documents a domain restriction for self-hosted
extensions: https://learn.microsoft.com/en-us/deployedge/microsoft-edge-manage-extensions-webstore
If ordinary allowlisting cannot authorize normal install, report the
restriction rather than weakening the browser's protections or declaring
Windows support. Do not expose a Windows website installation entry until
the relevant native acceptance has passed.

This experiment branch temporarily uses the existing dispatchable CRX
acceptance workflow to run Windows; main's macOS workflow remains unchanged.
After acceptance, integrate a separate Windows workflow and retain the
shared runtime and native acceptance logic.
