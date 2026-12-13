# Orna Reader feasibility (#268)

## Status: research only, awaiting branded-browser CI evidence

The owner-approved #267 product decision supersedes the native-only architecture.
There are no production manifest, runtime, subscription, database or release version changes in this spike.

## Candidate architecture

Chrome's documented [MIME handler API](https://developer.chrome.com/docs/extensions/reference/api/mimeHandler)
and [manifest key](https://developer.chrome.com/docs/extensions/reference/manifest/mime-types-handler)
are the preferred transparent interception path if real-browser evidence confirms support.
The API documentation describes Chrome 151+ support; both Chrome and Edge 158 exposed it in real CI.
Version alone must not substitute for a capability check and acceptance.

Use one extension-local PDF.js core with two source adapters:
- Native MIME stream: original URL and one-use response bytes, no duplicate source fetch.
- Explicit extension route: authorized source resolution using existing local/remote/cloud logic.
  This is also the baseline alternative if Edge lacks the API. It does not alone implement
  transparent interception. Evaluate maintained [PDF.js Chromium interception](https://github.com/mozilla/pdf.js/tree/master/extensions/chromium)
  before choosing a broader-permission fallback.

No backend rendering or PDF proxy. Keep canonical source identity, account scope and portable
page progress v2. Keep existing Edge native reading and capture for Edge native mode.
Chrome eligible accounts must use Orna Reader; do not pursue another native progress sampler.
Keep source resolution, entitlement policy and rendering separate. The actual plugin browser,
not Console's browser, determines effective Reader activation:
eligible AND (Chrome OR (Edge AND saved account preference)).
The account preference is editable in Console and never overwritten by Chrome.

## Risks requiring evidence

- Handler defaults to enabled on registration. Before reading stream bytes or tracking, check
  account and entitlement and fail closed. Reconcile handler on install/startup/expiry/logout
  and preference changes; do not rely on only the persisted browser handler flag.
- MIME stream is single-use; fully buffered bytes permit native fallback without refetch
  according to the documentation. Large files may need substantial memory; measure before
  setting limits, and do not claim HTTP-range streaming until proved.
- Explicit route needs authorized source access, unlike MIME streams. Signed, POST and single-use
  URLs cannot safely be refetched; do not advertise parity.
- Keep embedded PDF and attachment/download behavior distinct from inline top-level PDFs.
- Competing handlers, browser-level overrides, source errors, offline entitlement and cloud
  archive authorization require explicit recovery paths. Native Chrome fallback is exceptional,
  not a selectable supported mode.

## Reproduction

The Linux matrix workflow `reader-mime-spike.yml` runs real Chrome and Edge with a disposable
profile, synthetic PDFs, packaged PDF.js resources and a test-only manifest. CDP is only used
for installing and observing the fixture, not product progress capture.

```sh
ORNA_READER_BROWSER=/usr/bin/google-chrome-stable \
ORNA_READER_REPORT=/tmp/reader-chrome.json \
xvfb-run -a node test/reader-spike/run.mjs
```

Each report records browser version, MIME API availability, initial handler state,
explicit extension route, inline and suffixless PDF, local file without explicit access,
single-use and POST streams, fallback invocation, handler disable/re-enable, direct PDF.js
page rendering and small-fixture first/next-page timing. Unsupported MIME API is reported
as a distinct outcome, not a transparent-interception pass. A failing test records errors.
The fixture uses a synthetic eligibility flag; it does not test real account gating.
A disabled-handler negative test observes that our handler was not invoked; it does not
establish native page rendering or progress. Timing is indicative, not a production budget.

Remaining #268 acceptance: inspect CI reports, validate native fallback actually renders and
download/embed/redirect/auth/range behavior, large/scanned/password files and memory, restart
and account transition races, real source permissions and Edge transparent fallback if necessary.
Platform-specific installation and release remain #274. Do not close #268 or ship based on
the existence of this probe.

## Observed results (2026-12-13, run 49087548975)

- Chrome 158.0.8127.88: probe passed.
- Edge 158.0.4370.45: same API and all source/render tests passed through POST; native fallback
  after complete buffering issued two requests where Chrome issued one. This is a real observed
  difference, not an assertion to remove without investigation. It can matter for non-repeatable
  sources; avoid relying on refetch-safe fallback in Edge.
- Both rendered and advanced a 12-page synthetic PDF, including local file without explicit
  file-URL access, suffixless HTTP, single-use and POST. Explicit reader route restored page 3.
  MIME interception timings on this tiny fixture: Chrome 92–102 ms, Edge 94–157 ms; next page
  Chrome 7–9 ms, Edge 5–10 ms. Not a production benchmark.
- Follow-up probe records request methods/ranges, checks real native viewer DOM through test-only
  CDP, verifies manifest enabled:false initialization, and completes Edge disable/re-enable.

## Confirmed cross-browser gate (run 49087730473)

Both branded browser jobs succeeded. Manifest `enabled:false` was honored on both (initial
state false), and runtime off/on worked. Actual native PDF viewer rendered page 1 after denial,
post-buffer fallback and handler disable. Chrome fallback made a single GET; Edge made
two full GETs (neither was a range request), so never assume Edge fallback is safe for one-time
or POST responses. Treat Edge fallback from such a source as an explicit recovery condition
rather than silent retry; prefer rendering or handling password within Reader first.
The API is viable for a single shared reader on the tested 158 versions; use feature detection
and separately qualify the minimum version rather than assuming Edge 151 support.

The next transport probe adds a native initial-state check, cookie-authenticated PDF,
redirects, 32 MiB synthetic padded PDF on a range-capable endpoint, anchor observation,
iframe exclusion and attachment handling. This remains an isolated feasibility test,
not real account/Cloud Sync or a large-document render benchmark.
