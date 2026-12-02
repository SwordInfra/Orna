# macOS Safari support (experimental)

Tracking issue: [#126](https://github.com/SwordInfra/Orna/issues/126).

## Development build

The Safari payload is derived from the shared Chromium manifest and the same runtime
files. It is intentionally excluded from release and installer publication. Use a
separate, new directory:

```sh
mkdir -p dist
node scripts/build-safari-payload.mjs dist/safari
```

In Safari 18.4 or later enable developer features, then use Add Temporary
Extension to select the generated folder. Safari 26.3.1 is the device used in
the original native PDF prototype. This is not a supported production version
matrix or a guarantee that this build works on any particular Safari release.

## Foundation and API audit

| Capability | Experimental build |
| --- | --- |
| Browser identity | macOS Safari distinct from Chrome and Edge; no Chromium extension settings URL |
| Manifest | MV3 module service worker; removes Chromium-only file scheme, idle, offscreen, identity and native messaging permissions; adds scripting and required activeTab for explicit diagnostics |
| Host permissions | Retains existing HTTP(S) authorization flow; real Safari grants and persistence still need device testing |
| Native PDF progress | Opt-in geometry diagnostic for a saved native PDF; only explicit user-confirmed pages are stored and eligible for existing cloud sync |
| File access | Chromium-specific toggle is not required at onboarding; absence of that API does not imply local file byte access |
| Covers | Existing offscreen renderer fails safely if unavailable; a Safari-compatible rendering context is a follow-up |
| Reading duration | Skips sampling if idle or session storage API is absent; does not invent foreground reading time |
| Account | Ordinary consent tab, S256 PKCE, session-persisted transaction, fixed callback; server deployment and real Safari validation required |
| Alarms / tabs / storage / lifecycle | Shared APIs retained; actual browser behavior and service-worker wakeup need device validation |
| Installation | Temporary developer build only; no native runtime dependency |

## Native PDF geometry experiment (phase 2)

Build the development payload above (or download the PR CI artifact
`orna-safari-dev-*`). It includes the existing vendored PDF.js and a bundled
Safari-only injected script, so no external Prepare.command or download is needed.

1. Load the generated extension in Safari and grant website access.
2. Open an online PDF in the native reader and save it in Orna.
3. Open the popup on that PDF and click **Safari page experiment**. Keep the
   popup open until parsing finishes, then close it.
4. Compare the overlay page estimate with the document's actual pages. Test
   scrolling forward/backward and jumps to pages near the start, middle and end.
5. Copy the overlay report (if clipboard is unavailable, select/copy its text).
   Report the number of scrollbars and any blank areas, along with actual page
   numbers. Close the overlay to restore the original styles.

The model uses the V2.1 scale 1.2, page gap 16 pt and vertical margin 18 pt.
An experimental 0.6% height allowance (at least 8 px) yields 16607 px for the
17-page Letter sample (previous successful manually chosen height: 16600 px).
This is deliberately not assumed accurate on other documents or after native
zoom. Metadata extraction is O(N); page location is O(1) for equal heights
and O(log N) otherwise. No page rendering, OCR or screenshot matching occurs.
The page fetch is capped at 96 MiB, with a 20-second inactivity deadline and
bounded chunk transfer; geometry is capped at 20000 pages and 10 million CSS
pixels. PDF.js uses the current Orna vendored version rather than the older
standalone probe version. This requires real Safari compatibility verification.

The diagnostic initially aligns the explicit #page target (or page 1) and
shows an estimate at the viewport center; explicit jumps align page tops.
A viewport resize or fragment change invalidates sampling; close/restart the
experiment to re-estimate. Closing, leaving the page or removing the saved
record restores the styles. A document-scoped ticket prevents a same-URL
reload from applying stale geometry. The report contains no PDF text or URL.
No estimated progress is written to normal records, backup or cloud sync.

## Confirmed progress and resume (phase 3 foundation)

The overlay now has a separate **Actual page** field and **Save verified page**
button. This is a temporary validation mechanism, not the intended final
automatic tracking UX. The field is deliberately not pre-filled with the
geometry estimate. Enter the actual page after checking the document, then
save. The background accepts only the extension's top-level, currently active
PDF tab matching the saved record, with a valid page and matching progress
revision. Changes to the saved page or account invalidate the overlay; a stale
session must restart rather than overwrite a remote/imported revision.
Repeated confirmation of the same page does not advance its timestamp;
backwards reading is supported. All confirmed updates use the existing
serialized record queue and portable v2 progress, and notify the existing
cloud lifecycle for eligible records. No new cloud protocol or storage key
is introduced.

Close the PDF tab and select **Continue Reading** from My Records. It opens
the existing native URL with `#page=N`. When explicitly restarting the
experiment, the fragment takes precedence over the saved page and the
candidate layout is aligned after initialization. An existing open PDF tab
is focused as usual. Real-device validation of the message sender fields,
restart persistence, fragment navigation, local file access, sign-in and
end-to-end Cloud Sync is still required. Signed cloud reader URL aliases
are not accepted by the experimental writer yet. No automatic progress
write is enabled until the geometry and internal-scroll accuracy gates
are resolved.

## SwordLab sign-in

Safari uses a normal browser tab rather than Chromium's identity API. The
server counterpart is [swordlab-website#60](https://github.com/SwordInfra/swordlab-website/pull/60).
It must be deployed before testing against the production endpoint. No native
application, alternate account system, new cloud API or D1 migration is needed.

The extension requests access to the SwordLab origin on explicit sign-in.
It creates one consent tab, stores the state and verifier in extension session
storage for up to ten minutes, and accepts the fixed HTTPS fragment callback
only from that tab. The transaction survives service-worker suspension.
Successful exchange uses the existing token storage and cloud initialization,
returns to the library, and closes only the authorization/account tabs it owns.
Cancel or closing the authorization tab discards the transaction. The
authorization code remains single-use and expires after two minutes.

For real-device acceptance, install the Safari development artifact, grant
SwordLab website access, sign in, approve the request, verify the library
return and account identity, and test cancellation, repeat sign-in,
worker suspension, sign-out and Cloud Sync. Chrome and Edge retain their
existing identity API flow.

## Next steps

Verify automatic
layout, page counts, actual scroll positions, native zoom and long-document error.
Two scrollbars are visually acceptable only if internal scroll cannot silently
corrupt progress. Read local PDF bytes and verify permissions rather than assuming
that script injection proves byte access. Restore via `#page=N` and reconcile
outer scroll after layout before automatic saving. Validate the confirmed-page
writer and existing cloud synchronization contracts on real Safari. Do not depend on Orna.app or a custom PDF
viewer. Keep official installation and production publication disabled until
real Safari acceptance tests pass.

References: [Apple browser compatibility](https://developer.apple.com/documentation/safariservices/assessing-your-safari-web-extension-s-browser-compatibility),
[temporary extension installation](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension).
