# Pure-browser installation and update experiment

This is an isolated proof of concept, NOT a product release. No production
installer, Native Host, website, signing key or published artifacts are
changed. Only synthetic data and a disposable extension ID/profile are used.
The directory picker accepts a user-chosen **empty** directory; the test
uses its own directory in the user's home. No absolute path is required by
the product. The test portal substitutes the user's folder selection only.
A normal browser permission prompt must be approved; do not disable security
features or override file-system permissions.

The first experiment answers:
1. Can a secure web origin create a runnable extension tree via
   showDirectoryPicker({mode:'readwrite'})?
2. Can Chrome/Edge load it as an unpacked extension with a stable key?
3. Can a page of that extension select the same directory, prove it owns the
   installation, save the handle in IndexedDB, and replace its own JS/manifest?
4. Does runtime.reload() activate the new version without losing storage or
   the handle? Does a full browser restart preserve access, or require
   requestPermission / selection again?

Do not confuse Chromium smoke results with branded Chrome/Edge or
macOS/Windows acceptance. A successful per-file write is not an atomic
multi-file update; interruption, authenticity and cross-browser locking
are separate release gates.

## Run the isolated Linux experiment

Prerequisites: Node 22, Playwright dependencies, a desktop/Xvfb, isolated
D-Bus session, python3-dbus and python3-gi. Use a disposable profile. On an
interactive desktop run:

```sh
npm ci
ORNA_FS_BROWSER=/usr/bin/google-chrome-stable \
ORNA_FS_REPORT=/tmp/orna-pure-browser-chrome.json \
dbus-run-session -- node experiments/pure-browser/run.mjs
```

Substitute the Edge executable to repeat. The XDG portal responds with only
the freshly created fixture directory in the user's home. The harness invokes
the browser's real Load unpacked path as test instrumentation; a shipping
website cannot invoke that private API. Approve each browser-native write
permission dialog in the disposable test desktop. No pre-granted permission,
permission override, or native upgrade helper is used. The test cleans up its
directory and profile on completion. It uses a secure-context loopback web
origin and a newly generated key, never the real production extension ID.

## Initial measured result

Linux, Chrome for Testing 159.0.8154.6 and stable Google Chrome 158.0.8127.107 (both passed): the website wrote all six fixture
files, the browser registered the unpacked extension, the extension itself
obtained a second directory grant and rewrote its version module and
manifest from 0.0.1 to 0.0.2. Reload and a full browser restart preserved the
same extension ID, synthetic record, executable version and IndexedDB handle.

The write permission returned to `prompt` after reload and after restart.
The stored handle could regain permission through a user click and the real
browser prompt, without reselecting the directory; writing a new file then
succeeded. This is not proof of a permanent grant. Stable Edge and macOS/Windows still need separate verification.

## Remaining release gates

Validate the actual Orna payload and data retention, current stable Chrome
and Edge on both macOS and Windows, permission revocation/denial, arbitrary
allowed directories and rejection of sensitive or wrong directories, package
signature/digest validation, partial-write recovery, cross-browser locking,
and migration from the old installer-managed directory. Do not ship this
fixture or enable a production browser-only installer until these gates pass.
