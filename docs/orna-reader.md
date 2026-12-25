# Orna Reader

Status: incremental implementation of [#267](https://github.com/SwordInfra/Orna/issues/267).
This is developer documentation, not a claim that Reader or Chrome is available to customers.

## Decisions

- [#268](https://github.com/SwordInfra/Orna/issues/268): real Edge and Chrome 158 each
  passed 18 disposable feasibility cases ([CI](https://github.com/SwordInfra/Orna/actions/runs/49088087838)).
  The MIME feasibility result is historical. The owner subsequently chose explicit record navigation rather than global interception.
- [#269](https://github.com/SwordInfra/Orna/issues/269): approved minimalist UI.
  The purple toolbar remains fixed; the entire workspace, including outline,
  follows the selected reading palette. Retain continuous reading, page jump,
  zoom/fit-width, collapsible hierarchical outline, search/select/copy and
  accurate progress. No print, download, thumbnails or duplicate library UI.
- Chrome always uses Reader when opening from Orna, regardless of plan.
  Edge follows the account preference (off by default), set in Console regardless of
  the Console browser. Free, Plus and Pro all have access. Activation and account
  isolation remain unchanged; Cloud Sync and PDF storage retain separate entitlements.

## Core boundary (#270)

The shared reader core does not fetch arbitrary caller-provided URLs. The
actual extension entry resolves only an authorized, account-bound saved record
after checking the account scope (and the Edge preference when applicable). The authorized source adapter supplies
PDF bytes; the document session owns the PDF.js loading task
and closes it on cancellation, load failure or caller teardown. Password
challenges are delegated to the caller; the core never stores a password.
Use only packaged resources, no remote code or PDF action execution.

The page renderer limits individual canvas pixels, supports cancellation, and
returns the logical viewport independently from the raster resolution.
The four palette tokens apply to the whole workspace, including the outline,
while the toolbar remains brand purple. PDF.js pageColors provides the page
color treatment; complex image fidelity still requires acceptance.
An individual canvas cap is not a document-wide memory guarantee: the view
must virtualize pages, cancel stale work and release offscreen allocations.

The model validates page anchors, selects the most visible page and resolves
internal PDF outline destinations without executing external actions. Its
palette tokens are shared by the future page, surrounding workspace and outline.
Page progress must be emitted only from an authorized session for a tracked
record, through the existing progress service (#272).

Remaining acceptance: full account lifecycle, cross-device and cloud progress,
source/tab identity edge cases, palette fidelity, complex/password PDF and
memory acceptance, minimum browser versions and distribution.
POST and single-use sources cannot generally be replayed by an independent reader. Real branded browsers and platform distribution still gate release.

## Validation

- `node --test test/reader-*.test.mjs`
- `node test/browser-reader-core.mjs` (Linux CI's installed Chromium; isolated
  unpacked test extension and packaged synthetic PDF). This tests real document
  loading, page-7 render, text, viewport and cleanup, not MIME handling or account
  authorization. The existing `npm run test:browser` includes it.

## Integrated Reader activation

The manifest no longer declares a MIME handler. Ordinary PDF browsing stays
native in both browsers, even for already enrolled URLs. Reader access still
uses authoritative entitlement expiry and the existing one-hour offline bound.
Edge follows the saved preference; eligible Chrome ignores the Edge preference.
The same account-bound top-level Reader route serves authorized local, online
and cloud PDFs. Clicking Continue reading uses only matching Reader tabs in
Reader mode; native PDF tab reuse is limited to Edge with Reader disabled.
Webpage tab reuse is unchanged. Explicit enrollment of the current PDF
switches the same tab if the Reader is eligible, preserving a valid URL page
anchor; adding another URL does not open it. The current native page cannot be
inferred from a Chrome native viewer without an explicit anchor.

The Reader resolves source bytes from the stored record, never from URL
parameters supplied by a caller. Existing website grants and file access
remain required; users can grant the particular site from the Reader if it
is missing. Signed cloud URLs are resolved from the authenticated storage
service, not persisted in the Reader URL. Online requests include ordinary
site credentials where the browser permits them, while local/cloud requests
omit credentials; redirects are rejected rather than following a potentially
untrusted destination. Authenticated POST, expiring/single-use links, custom
request headers and some cookie configurations may be non-replayable; the
error UI offers an explicit, revalidated native fallback. Enrollment is
preserved on open failure. Edge native collection remains available alongside
the custom Reader; old native rows must not overwrite custom observations.

The real browser integration checks ordinary native navigation, same-tab
enrollment, durable resume, title, cloud fetch, preference-driven reuse,
entitlement and logout. Public Chrome distribution remains a separate task.
No database migration or new broad host permissions are introduced.

## Progress reliability (#272)

The view distinguishes a newly requested valid page anchor from restoration of
an already saved page. A newly requested anchor is reported after it renders,
even if no subsequent turn occurs. Routine restoration does not create a new
operation. During reading, page observations coalesce within a bounded 180 ms
window; continuous scrolling cannot defer the write indefinitely. Failed
messages retry the newest observation at its original operation timestamp,
up to three retries. A visibility change or pagehide flushes pending work on
a best-effort basis; abrupt process termination is not a durability guarantee.
An already bound Reader session includes the record ID with writes, so removal
and re-enrollment of the same URL cannot redirect its old observations.
The existing account/operation-time validation and native restore fences still
apply. Browser tests cover backwards navigation, reopen without a page anchor,
record replacement, Edge preference changes, entitlement loss and recovery.

### Cross-device operation timestamps

An explicit jump can move the viewport without changing the page number.
For example, selecting the current chapter in the outline takes the reader
back to the top of that page. The extension records the time of the jump so
an earlier offline turn arriving later cannot overwrite it. A quick turn
away and back within the coalescing window follows the same rule. Restoring
a saved position, zooming or scrolling within the page leaves the timestamp
alone. Older observations and identical retries remain no-ops.

Chrome and Edge tests click the selected chapter and check the saved time.
The two-device fixture connects the shared view to independent stores and
a simulated sync service. It checks reconnect after a same-page jump and
a subsequent backward turn. Other cases cover local PDF identity across
different paths and disabled Cloud Sync. Production cross-device acceptance
remains open.


## First release feedback

The toolbar is a purple overlay that hides 1.2 seconds after interaction
ends and appears when the pointer moves into the upper edge. Keyboard focus,
text input and open search/palette popovers hold it visible. Hiding does not
resize the scroll viewport. Initial zoom uses a comfortable automatic reading width (see below).

The independent extension tab uses the saved record title, with a decoded
filename fallback. Its address contains only the record ID and session fence.
A short-lived one-use in-memory handoff reuses freshly signed URLs from
continue-reading; after worker restart/reload, request a fresh URL.
The signed URL is never persisted in the custom Reader address.

## Reading layout and opening feedback

Automatic zoom uses 96/72 CSS pixels per PDF point at 100%, a comfortable
portrait reading width (aim for 85% of the viewport, retain natural size when
it fits, and cap at 150% nominal zoom) and fit both dimensions for landscape.
Narrow viewports still fit the page width. This is an explicit Orna policy, not a
claim about Edge's proprietary default calculation. One document-wide scale
preserves relative page sizes. The existing fit control cycles width, page
and automatic modes; zoom buttons select manual scale. The outline stays collapsible and uses an Edge-inspired tree layout: 14px text,
20px line height, minimum 32px row height and 16px indentation per level.
Long chapter titles wrap. Separate disclosure controls expand/collapse
branches without navigation; the current chapter gets a full-row highlight
and brand-colored leading marker. Its ancestors open on chapter changes, not
on every scroll event. A close control and independently scrolling 300px
sidebar follow the reading palette. Typography is an Orna design choice
inspired by the Microsoft Learn PDF reader illustration, not a measured
copy of the current proprietary Edge CSS.

Opening, receiving bytes, parsing and painting the first page retain a
centered breathing Orna logo and short localized status, without a card or
progress bar. Download percentage is based only on actual bytes and a
trustworthy content length; unknown size shows received bytes. First paint
dismisses the loader; individual pending pages use a smaller matching logo.
Reduced-motion preferences disable the animation. The current buffer cap
and bounded download behavior remain unchanged. Streaming first-page
render before the entire PDF has arrived is not implemented here.


## Search and foreground reading (#329)

The extension and iOS Reader search PDF.js text in page order. A shared
normalizer maps each match to its original text items and UTF-16 offsets.
It collapses whitespace and joins adjacent CJK fragments. Each occurrence
gets its own position in the counter. Only mounted pages retain DOM ranges,
which are recreated after zoom or remount. Search leaves PDF text and saved
annotations intact.

The extension moves to the first match as soon as it is available. On iOS,
typing shows excerpts and selecting one moves to that occurrence. Enter
and Shift+Enter move between matches. Clearing or closing search cancels
the scan and releases the highlights. Selecting an iOS excerpt folds the
panel while keeping the selected match visible.

The extension only answers [reading activity](reading-activity.md) samples
after the first visible canvas has painted. Errors and teardown disable
the responder. No extra PDF download or browser permission is required.

## Native-scale and high-DPI acceptance

Portrait automatic mode retains reading margins on roomy screens and limits
zoom relative to the document size. Explicit fit-width still uses the full
available width (40 CSS pixel total horizontal gutter). Landscape automatic
mode fits both dimensions and applies the nominal maximum. The renderer uses the actual device pixel ratio,
including fractional values above 2. Repaint on resolution changes while
preserving the reading position. A media-query listener and lightweight
250ms DPR check handle density changes even when CSS viewport size is unchanged. Three active canvases (current and adjacent
pages), each capped at 16 million pixels, limit live canvas backing allocations
to 48 million pixels (~183 MiB RGBA). This does not bound decoded image/font
caches or other browser overhead. Very large pages/high zoom may still reach
the raster budget; tiled rendering is not implemented here.

The real Edge integration measures a known vector marker in the same PDF,
first in a fresh native tab and then in the custom Reader, at the same physical
viewport. It logs the measured initial ratio and verifies that explicit full-width
mode is not substantially smaller than the fresh native view. This is not a claim of bit-identical rendering or universal
Edge zoom parity across platforms, user preferences and document layouts.
Both branded browser tests verify an actual 2.5x DPR canvas, its backing
dimensions, page retention and returning to the original display density.

### Small-font clarity

The backing canvas dimensions, CSS page dimensions and physical page origin
are aligned to both CSS and physical pixel grids for common fractional
display ratios (e.g. four CSS pixels at 1.25x). PDF coordinates stay unrounded;
the text-selection layer shares the canvas geometry. This eliminates the
avoidable fractional bitmap resize that can soften small glyphs even when
the canvas has enough backing pixels. Restricted large canvases may still
be scaled. The real-browser fixture contains 8pt and 10pt serif text and
compares a visible composed screenshot crop against the corresponding canvas
pixels at 1.25x and 2.5x device density in automatic mode. This checks the
compositor rather than inferring font clarity from canvas allocation alone;
it does not establish identical native Edge font hinting or guarantee
improvement for low-resolution scanned PDFs.

### Theme clarity

The original, warm, green and night modes all rasterize through PDF.js with
the original document colors, without its accessibility HCM pageColors
filter (which applies a luminance conversion and redraws the canvas).
Non-original modes then map each RGB component directly between the chosen
paper and page-ink endpoints using 256-entry lookup tables. This preserves
neutral anti-aliasing coverage, avoids spatial resampling and maintains
stronger text contrast with independent page-ink colors; UI/outline colors
remain unchanged. Light themes tint source colors; night reverses component
polarity, including pictures, rather than preserving original image colors.
Original mode is unchanged. Mapping uses bounded strips and yields between
strips for cancellation and responsiveness; the existing canvas pixel budget
still applies. A partially recolored page is not presented.

The branded browser screenshot acceptance checks 8/10pt text in all four
palettes at 1.25x and 2.5x DPR. The disposable fixture captures the exact
pre-map crop from the already-read color mapping strips and compares it
with the finished canvas (at most one quantization step). It separately
checks total glyph coverage against the white mode and verifies screenshot
composition against the current canvas. Independent PDF render passes can
produce slightly different glyph pixels even at identical dimensions, so
they are not treated as bit-identical source rasters.

The toolbar uses three independent groups: brand and outline at left, page navigation and zoom centered on the entire window, search and palette at right. The PDF title appears only in the browser tab. Narrow windows use compact controls and a second row when needed.

## Selection toolbar and DeepSeek BYOK
Select text from the PDF text layer to copy it or translate it. Translation is available to every signed-in Orna account (including Free), independent of Cloud Sync. Configure a personal DeepSeek API key and model in SwordLab Console → Orna → Reader. Flash and Pro are suggested; any valid DeepSeek model identifier can be entered. The extension requests permission for the exact DeepSeek HTTPS origin upon an explicit translation click; its background worker obtains an account-bound credential from SwordLab over HTTPS and sends only selected text directly to DeepSeek. The key never enters page UI or extension persistent storage. No text or translation history is persisted. DeepSeek bills the user. The default target language follows the plugin language; users can change it in the translation panel. Closing the panel discards pending results. Copy, search, and paper colors do not depend on a configured key.

## PDF highlights

Select text in Orna Reader and choose **Highlight**. Click a mark to change
its color or remove it. The Reader paints a separate layer only on mounted
pages. It stores PDF coordinates, so zooming or changing the reading palette
keeps the highlight aligned. These marks stay outside the source PDF and
are not visible in the browser's native viewer or a downloaded copy.

- Each account and bookshelf entry has its own local IndexedDB snapshot.
  A mark stores a random ID, color and one or more PDF rectangles with page
  numbers. The snapshot also contains a fingerprint derived from PDF.js file
  identifiers and file length. No selected text, page image or PDF bytes are
  included in the annotation request. A different fingerprint blocks replay.
- Each PDF supports up to 100 marks and 32 KiB of serialized annotation data,
  with up to 512 rectangles per selection. A long selection can reach the size
  limit first. Removing the book also removes its local highlights.
- The Reader loads local data without holding up the first page. Only an
  acknowledged, live PDF entry in the signed-in account's active cloud
  catalog is eligible for background synchronization. PDF file storage and
  subscription checks follow the existing bookshelf policy. Marking text
  never enrolls a book, uploads a PDF or asks for cloud consent.
- The worker coalesces edits for two seconds and sends one versioned snapshot
  to the existing entry. On conflict it replays adds, color changes and
  removals by ID against the server copy. A remote deletion wins over a
  recolor. If the merged snapshot exceeds the cap, local edits stay pending
  without truncating either copy. The next catalog sync or reopen retries
  outstanding edits, including those made before the entry reached the cloud.
- The API requires the [server change](https://github.com/SwordInfra/swordlab-website/pull/316)
  and its database migration. Older servers leave local edits pending.

## Translation language

Each new selection starts with the language chosen in Orna settings. Automatic
mode resolves the browser UI language using the same rules as the rest of the
extension. Picking a language in the translation panel affects only that
selection. Changing the target clears the old result without sending another
request. Click **Translate** to translate the current selection again.
