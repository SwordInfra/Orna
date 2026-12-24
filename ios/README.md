# Orna for iPhone and iPad

Internal test build for iOS and iPadOS 17 or later. This universal app opens the PDFs already in an authorized Orna Cloud library. There is no public mobile download, sign-up, purchase, upload, import, catalog editing or web browsing.

## Run from Xcode

Use a Mac with Xcode, the iPhone and iPad simulator runtimes, Node 24 and XcodeGen. From the repository root run

```sh
npm ci
bash ios/prepare.sh
open ios/Orna.xcodeproj
```

Select the Orna scheme and an iPhone or iPad simulator. Select a signing team for private device testing. Rerun the preparation script when the shared Reader, dependencies or source list change. Generated projects, compiled scripts and credentials stay out of Git.

The [mobile API](https://github.com/SwordInfra/swordlab-website/pull/320) must be available at swordlab.dev before interactive login. Use an existing verified SwordLab account with Orna enabled, a free device slot, active Plus or Pro cloud rights and library sync enabled. This includes effective trial or granted rights. Set up and manage the library on desktop.

## Data and behavior

- SwiftUI handles login, library, search, sort, appearance, account and explanations for inaccessible records. The library loads a paginated snapshot and checks each document again when opening. Use pull to refresh. Missing covers get a typeset title. Author search includes names available from PDFs opened during this session.
- Online PDF source order follows the account preference. Only direct HTTPS origins are accepted, using a separate cookie-free client without SwordLab authorization. There is no website login fallback. Cloud copies use the scoped Orna API. Local PDFs require Pro, local file sync and an available cloud copy. Other records remain visible with the reason.
- The packaged Orna Reader uses the shared PDF.js document and view in an ephemeral WKWebView. A private scheme serves allowlisted local resources and a single protected temporary PDF. The renderer accepts up to 128 MiB and 20,000 pages. Reader controls provide outline, page jumps, text search, selection, zoom, fit width and four paper palettes.
- The only reading data written to the server is page progress. Device tokens, a proposed rotation and pending observations live in the device-only Keychain. A foreground heartbeat revalidates access and an expired online lease covers the UI until verification. Returning to the shelf deletes the temporary file. Explicit sign-out clears the local session and revokes the device.
- A page observation includes the library key and creation time, original operation time, revision and mutation ID. Conflicts retain the newer operation, with the cloud winning ties. Loading, restoring and resizing do not record page turns. There is no offline download library or mobile reading-time reporting.

## Checks

```sh
swift test --package-path ios
npx playwright install chromium webkit
ORNA_TEST_READER=1 node --test ios/Reader/*.test.mjs
ORNA_TEST_READER=webkit node --test ios/Reader/*.test.mjs
```

On macOS, run `bash ios/verify.sh` to generate the project, compile an unsigned Release build for the device SDK and check the bundled Reader resources in both builds. The script launches the Debug app on temporary iPhone and iPad simulators and runs the Orna scheme tests on each. These exercise the packaged WKWebView bridge with a generated PDF, including restore, metadata, navigation and close. No account or production data is used by tests.

The [Orna iOS workflow](../.github/workflows/ios.yml) runs the Chromium and WebKit checks on Linux before allocating a Mac for Xcode. It runs on relevant pull requests and can be started manually. It does not sign, upload or distribute the app.

For internal acceptance, start at page 42 on desktop, continue to 57 on iPad, reopen on iPhone and turn back to 36. Verify page 36 on desktop. Repeat after network interruption, device revocation, Pro to Plus downgrade, cloud reset and switching users. Check split view, rotation, large PDFs and CJK text on real hardware before distribution.
