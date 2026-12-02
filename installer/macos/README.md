# Orna Installer for macOS

Orna.app supports macOS 12+ on Intel and Apple silicon. Download the DMG
from [SwordLab](https://swordlab.dev/products/orna/download/), open Orna
Installer.app and click Install. Internet access is required: the DMG has
only native applications, public verification keys and native assets.
It downloads the latest signed extension ZIP from assets.swordlab.dev.
The official page displays the extension version, not the DMG's native version.

The companion is installed at /Applications/Orna.app or ~/Applications/Orna.app
and the extension at ~/Library/Application Support/SwordLab/Orna/Extension.
The native app version is independent of the browser extension version.
On first installation, Orna opens one multi-browser setup wizard. Choose one
or more installed browsers; each card independently detects Developer mode,
the pinned extension ID registered at the managed folder, and a matching
Native Messaging runtime-version acknowledgement. When a step is satisfied,
the next step becomes active automatically. The Developer mode step shows the
actual switch location in Chrome (top-right) or Edge (left sidebar), with a
matching illustrated guide and Open Extensions button. The user enables the
switch; the installer never writes browser preferences. After Developer mode is enabled,
the installer opens the corresponding browser Extensions page once for that
step and floats beside it. Drag the purple Orna folder into the real browser
window (the arrow and browser illustration in the installer are guidance).
The folder is a genuine file-URL drag source. The manual Load unpacked
alternative is collapsed by default and contains instructions, Copy folder
path and Show in Finder. The installer scrolls on smaller displays rather
than clipping the guide. Open Orna is
enabled only when all selected browsers are verified. Open Orna and Set up later
are the only installer actions that open the Mac App. Closing the wizard exits
the installer without opening the Mac App. Both preserve the application,
files and any configured browsers;
unfinished browsers remain available via Set up or Activate in the Mac App.
You can eject the DMG.

The permanent Orna.app automatically checks for updates on launch. The
compact window contains Software Update, Browsers and a collapsed Advanced
section. It uses the original SwordLab brand asset and wordmark gradient from
the studio website. Uninstall lives exclusively in Advanced, and its native
confirmation sheet defaults to Cancel. Both native windows share a full-height
36 pt primary button and 32 pt secondary setup buttons instead of relying on
AppKit’s fixed-height rounded bezel. Native UI smoke checks sample rendered
pixels in light/dark mode and upload real-window content snapshots in CI.
The browser section lists only installed supported browsers. Manage is shown
for verified registrations, Set up for missing/unverified registrations, and
Activate for registered extensions without a matching runtime acknowledgement.
Native upgrades do not re-open the setup wizard. A closed browser is shown as
last verified, not currently active. Browser detection uses read-only standard
Chrome and Edge profile preferences (last-used or already registered profile);
unknown or unreadable configuration is not assumed to be installed. No
browser preference is modified. Custom user-data directories and per-profile
installation selection are not supported in this release. The previous global
browser-setup-complete marker is no longer consulted.

Extension-only updates download a signed ZIP and replace only the managed
extension directory. Native-only updates replace the app and restart it.
The signed feeds and versions remain independent. Keep the browser registration
and fixed extension ID/path to retain local reading data.

Direct-distribution extensions independently check for activation every 30
seconds and on startup. On macOS, a separately signed, headless OrnaNativeHost
is copied into `~/Library/Application Support/SwordLab/Orna/NativeHost`
with its version metadata and verification keys. Chrome and Edge register
that fixed executable for the pinned extension ID only. The optional
Orna.app remains installed for setup and repair; deleting the app alone
does not remove the independent host. Existing 1.2.3 installations need
one run of the new installer to migrate registration; no manager launch
is needed for subsequent extension or host upgrades. It reports the managed version and records actual running
version acknowledgements per browser/profile. Only version, browser and a random
local profile identifier are exchanged; no PDF, record or account data. Store
builds do not request the nativeMessaging permission. The local version marker
remains a fallback; activation retries at most three times per version pair with
a 60-second cooldown. An explicit Retry activation starts a fresh retry budget.
The UI distinguishes installed files from confirmed browser activation. A
closed browser activates on its next launch. If a legacy extension cannot
reload itself, one manual reload via Manage may be necessary to migrate.
Repair downloads a fresh signed extension if it is missing.

The headless host also exposes protocol version 1: `checkUpdate` only
verifies the signed extension feed and reports the available version;
`installUpdate` requires an explicit `targetVersion` and revalidates the
signed feed before any package download. A changed feed requires another
confirmation. Concurrent native-host installs share a download lock and
all replacements retain the existing installation lock and stable identity.
The host cannot reinstall removed extension files or downgrade them.
The companion and installer UI remain unchanged. The extension checks every 30 minutes and on startup. The popup and library
show a dismissible update notice, with manual check and install also available
in About. Installation is never triggered by a remote version check. Existing
activation polling handles reload after verified replacement. Real Chrome/Edge
end-to-end acceptance is required before removing the companion.

Host upgrades reuse the existing signed macOS release feed and immutable DMG.
The host verifies the approved release and archive hash, mounts read-only,
checks the companion code signature, and atomically replaces only its own
directory. The optional app and the extension are not replaced. The extension schedules silent host maintenance every 30 minutes,
independent of extension update checks; a new connection confirms activation.
The host never prompts the user, does not reload the extension, and retries
failures on the next maintenance interval. Extension package downloads still
require an explicit user action. The
native release version identifies the host artifact; app and installed host
versions can diverge. Older app launches cannot downgrade the host.

Uninstall removes the app by default while preserving the independent host; explicitly removing managed extension
files also removes the host and its registration. Browser profiles, local reading storage and cloud records are not
traversed. Removing the extension through Chrome/Edge can delete browser data.
No upgrade compatibility or bridge is provided for the old bundled DMG
architecture. Remove old native apps before installing the new architecture
if they cannot be opened; retain the browser extension registration and
back up records where necessary.

## Release and verification

- Browser extension: manifest.json, Linux release workflow. See
  [independent extension publishing](../../docs/extension-release.md).
- Native installer: installer/macos/version.txt. Bump only for a native
  release; extension changes do not change this version.
- Native icon: installer/macos/assets/icon-128.png, independent of the
  extension runtime assets. Update it only with a native release.
- The pinned Ed25519 update key signs both feeds, which contain an explicit
  kind (extension or installer), version, SHA-256 and size. The native
  installer validates the kind, signature, exact download URL, size, hash,
  ZIP structure and stable extension manifest key before installing.
  Extraction rejects links, unsafe paths, ambiguous duplicates and malformed
  local/central ZIP headers. Staging and replacement are serialized with
  uninstall; errors leave previous installations unchanged.
- Native-only builds use one macOS job on native source/packaging changes
  or explicit dispatch. Preflight, test fixture packaging and R2 upload run
  on Linux. Production publication requires a reachable, signed public
  extension feed and archive, a higher native version, successful native tests,
  and a verified DMG. Re-run the workflow on main with publish enabled after
  a failed publication; never bypass verification.
- Normal extension-only PRs and releases use zero macOS jobs. The native DMG
  does not embed an extension or a legacy hidden root application.
- Default production signing mode is adhoc (not Apple-notarized); select
  MACOS_RELEASE_SIGNING=notarized to require Developer ID and notarization
  using MACOS_CERTIFICATE, MACOS_CERTIFICATE_PASSWORD, APPLE_ID,
  APPLE_TEAM_ID, APPLE_APP_PASSWORD and MACOS_SIGN_IDENTITY. No fallback.
- Release uses CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and
  ORNA_UPDATE_SIGNING_KEY. R2 remains private; only signed feeds and
  immutable versioned artifacts are exposed. The Linux publishing job
  uploads the macOS-verified artifact and verifies the published version.

## Build and test

On macOS, build a preview with:

    bash installer/macos/scripts/build-macos.sh /tmp/orna-native-output

CI compiles native tests, exercises the real signed online install in a
preview, tests local signed ZIP/DMG independent updates and tamper rejection,
mounts the DMG, checks native signing, launch, setup and repair behavior,
and verifies that neither the companion nor the installer carries extension
runtime files. Preview-only fixture/smoke switches are not compiled into
production installers.

Release artifacts use `Orna-Installer-macOS-<native-version>.dmg`. The existing signed immutable updater URL and independent native version remain unchanged, so installed clients continue to work.

An existing or updated native application is not proof of browser setup: if
a detected browser is not verified, reopening the installer offers the setup
wizard instead of opening the companion directly. Finish rechecks selected
browsers. The shared approved setup illustrations are maintained under
`installer/macos/assets/setup/` and packaged into both platforms.
See [desktop acceptance](../../docs/installer-desktop-acceptance.md) for the
real-browser verification checklist; fixture-based native UI tests alone do
not establish drag-and-drop compatibility.
