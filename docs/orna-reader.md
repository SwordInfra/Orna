# Orna Reader

## Decisions

- Use the same Reader in Chrome and Edge for guests and all subscription plans.
  Opening a PDF and saving it are separate actions. Cloud Sync, PDF storage
  and account AI retain their own access checks.
- [#268](https://github.com/SwordInfra/Orna/issues/268) recorded 18 disposable
  feasibility cases in each of Edge and Chrome 158 ([CI](https://github.com/SwordInfra/Orna/actions/runs/49088087838)).
  That prototype predates the current extension integration.
- [#269](https://github.com/SwordInfra/Orna/issues/269): approved minimalist UI.
  The purple toolbar remains fixed; the entire workspace, including outline,
  follows the selected reading palette. Retain continuous reading, page jump,
  zoom/fit-width, collapsible hierarchical outline, search/select/copy and
  accurate progress. No print, download, thumbnails or duplicate library UI.

## Core boundary (#270)

The shared reader core accepts bytes from the browser’s MIME stream or from
an authorized library source. It never accepts arbitrary caller-supplied
URLs. The document session owns the PDF.js loading task and closes it on
cancellation, load failure or caller teardown. The caller handles password
challenges. The core never stores a password.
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

The [MIME handler](https://developer.chrome.com/docs/extensions/reference/api/mimeHandler)
for `application/pdf` receives top-level PDF navigations. The manifest leaves
embedded PDF frames, objects and embeds to the browser. Chrome and Edge use
the same code and have no account setting for choosing a viewer.

- **Direct navigation.** Consume the browser's single-use response stream
  or release it when the current response validates a cached copy. Its original URL stays in the address bar and identifies
  the source. Replaying that URL may fail for single-use links and POST
  responses. A browser may download an attachment or handle a PDF itself
  when the extension does not receive a stream.
- **Unsaved documents.** Render locally, including when signed out. Never
  create a record or upload the file on open. Reading progress, activity
  and persistent annotations require a matching saved record in the active
  library. Users can explicitly save the document from the toolbar popup.
- **Library.** Use the original URL or authorized file path for ordinary
  records. Confirm the live frame, account session and record before
  reusing a tab. A private cloud route must validate the library session
  and record before resolving a signed download. An expired account session
  cannot authorize another library.
- **Cloud copies.** Resolve the authorized download URL inside the extension.
  When a saved cloud route is known, the shelf starts navigation to the
  public catalog notice as the selected progress pull begins. The serialized
  Reader state request waits for the fresh page and grant before displaying
  content. If cloud access fails, use the original source in the same tab
  only while it still points to that notice. Reuse an existing bound tab.
  Keep temporary links out of the address bar, persisted record URL and export.
  These requests omit cookies and reject redirects.
- **Failure.** Keep the record on open failure. A browser fallback can require
  another request when a MIME stream was not fully buffered. Validate this
  separately with POST and single-use sources.

Exercise direct links, local files, embedded documents, untracked and saved
PDFs, refresh, explicit enrollment, resume, account transitions and cloud
sources on both branded browsers.

## Opening a saved PDF

The extension starts the packaged PDF.js module and a per-document worker
in parallel from the document head. The Reader waits for PDF.js's typed
ready message before adopting the worker. A worker that fails to start,
sends an unexpected reply or stays silent for three seconds is terminated
before PDF.js tries its standard startup path. This does not repeat the
download. The Reader also releases its worker on failure or close.
Only packaged code starts early. Document bytes still require the active
session, matching source and cache checks. Once the catalog check passes,
online PDFs can navigate to the public notice during progress selection.
Local PDF copies wait for a grant before opening a cloud tab because the
device may have no usable fallback path. A single-book pull reads cached
sync settings, the identity index and the selected record together. It still
checks the remote revision on every open. If only timestamps differ, the
last persisted sync time stays unchanged. An enabled foreground pull skips
the diagnostic write when every field is unchanged. After the pull, the
controller reads the selected book and its sync baseline together. When a
request also needs account credentials, the final check reads the credential
and its session epoch together, after reading the account's library data.

For a cloud notice the MIME document requests the opening grant and book
state together while resolving the tab fragment and opening its local
library. The controller starts checking the tab and account while the
shelf pull runs. Reading the settled page and consuming the one-use grant
stay in the foreground queue behind the pull. The controller confirms
the live tab and account again before returning the book.
The Reader also requires a matching local session. Ordinary source URLs
keep the separate enrollment path. Reading tools and their styles are not
required to draw the first page.

When the opening page fills the viewport vertically, the Reader starts
rendering the measured page while building the other page placeholders.
Short pages wait for layout so the visible pages share the raster budget.
Both paths use the same scale and cancel stale renders on a jump or close.

Completing navigation to the cloud notice does not count as a visit.
After the first page paints, the Reader reports its record identity. The
background controller checks the live tab, session and enrollment before
updating the last-opened time. This does not advance progress. Switching
back to an open tab still updates recency. The text layer, highlights,
outline, selection, translation and chat initialize after the first canvas
has had a chance to reach the screen.

## Reading a PDF in blocks

For a reusable signed Orna Cloud object URL, the extension requests bytes
0 through 1,048,575 on a cache miss, regardless of file size. A PDF up to
1 MiB fits in that response. Otherwise, the packaged PDF.js worker asks
for the ranges needed for the page tree, cross-reference table and visible
pages. Each network read covers one aligned 1 MiB block, with a shorter
last block when necessary. At most three reads run at once. PDF.js
streaming and automatic fetching are disabled. Adjacent page rendering
still reads ahead, and a full-text search can eventually need every block.

Reader checks the interval, size, encoding, total length and strong ETag
before joining responses. A 401 or 403 allows a single retry after the
worker confirms the live account, enrollment, version and object path.
A later change in identity, length or ETag stops the session. If the
initial range lacks a strong validator, Reader discards it and requests
one complete response from the reusable URL. A server that ignores Range
already supplied that response, so Reader consumes it directly.

Browser MIME streams and third-party tickets are single-use. Reader
consumes the authorized response once and never replays the original
address. These sources require a complete transfer. Beyond the 128 MiB
whole-buffer budget, Reader keeps the response in a browser-managed Blob
and supplies 1 MiB slices to PDF.js. The extension allows documents up
to 1 GiB, matching the cloud upload ceiling. Block size bounds individual
reads. PDF.js can still reserve memory for the full document.

## Local PDF cache

When an online book opens a cloud copy from the shelf, the background
worker can start a local lookup once the tab exists and a fresh signed
version is available. This overlaps progress selection and Reader startup.
The worker prepares at most one book of up to 16 MiB, never downloads on
a miss and retains an unclaimed result for up to five seconds. Larger
books use the Reader's normal lookup.

For a targeted pull, navigation waits for catalog validation. The
background reads the settled page after progress synchronization. When
there is a pending grant it reads the cloud preference with that book,
checks the active credential and recomputes the account-specific PDF
key. A remembered book ID can outlive the grant. A consumed or expired
grant cannot be reused.

The Reader subscribes before establishing its library revision. A
single read-only IndexedDB transaction checks the migration marker
and revision under the shared account and library locks. The session
is verified before and after the transaction. Only a committed or
completed migration can provide a revision.

The Reader can send a private message port alongside its opening request.
A random per-open identifier pairs these two messages. The identifier
alone grants no access. Only a matching MIME tab, enrollment and grant
can receive a one-use transfer. The worker checks the Reader client,
live tab and account before sending the verified buffer. If the port is
late or the identifiers differ, the authorized Reader can redeem a new
one-use ticket over a separate channel. The Reader also checks its local
session and current record before passing any bytes to PDF.js.

A denied transfer stops the open. The 250 ms timeout starts when the
authorized Reader starts receiving the buffer, so the progress pull
does not consume that timeout. If the port is lost or silent, the Reader
must obtain a fresh grant for the same book and version before retrying.
A reset, removal or logout invalidates the pending transfer.

On a lookup the extension obtains metadata and an immutable Blob handle in
the same IndexedDB transaction. Only a matching version and size permit a
byte read. The SHA-256 check overlaps the recency write. Both must succeed
before the final live book check and before PDF.js can see the bytes.

After the first page paints, the extension may retain the bytes of a saved
PDF in IndexedDB. The cache belongs to the active library session. A hit
requires the same book, enrollment time and source version. A checksum
verifies the local copy before PDF.js receives it. The immutable blob can
start loading during the recency update. Both the transaction and integrity
check must succeed before the final record check. Temporary download URLs,
tickets, raw validators, source URLs and PDF passwords stay out of this cache.

- **Cloud copies.** Every new view still requires a current library grant and
  an authorized `open-direct` response. A matching server `cache_version`
  lets Reader reuse verified bytes even when the signed URL changes.
  A changed or absent version uses the authorized download. This includes
  older servers that do not yet provide a version. A failed grant cannot
  open a cached private document.
- **Partial copies.** Each saved block has a SHA-256 checksum. The index
  binds its offsets to the account, record, enrollment, signed version,
  length and hashed strong ETag. After first paint Reader can store the
  blocks it used. Reopening can start from the verified first block and
  retrieve only missing or corrupt blocks. The fast whole-document
  handoff never treats a partial copy as a complete book.
- **Original URLs.** The browser still navigates to the original address.
  Reader can reuse bytes only when that navigation exposes a strong ETag for
  the exact URL, excluding the page fragment. Responses marked `no-store`,
  partial responses and `Vary: *` are excluded. Edge 158 exposed only a
  subset of headers in the local MIME fixture, omitting the source ETag.
  Without a strong validator, Reader consumes the live stream once. Local
  file paths also use the live stream. No additional source request is made.
- **Retention.** The cache holds up to 32 books and 256 MiB in total, evicting
  the least recently used entries first. Full snapshots are limited to
  128 MiB each. Larger ranged documents can keep their first block and
  recently used blocks within the shared budget. Removing a book clears
  its entry and blocks. Library resets, logout
  and account changes trigger cleanup. If local storage is unavailable, full
  or corrupt, Reader can still use the ordinary authorized source.

### Reopening the same page

For a cloud PDF delivered over the early port, the active account worker
can retain one lossless PNG in memory. The first verified byte-cache hit
can populate it after the opening page reaches the screen. A later open
can reuse the pixels if the same book, enrollment, version, cache epoch
and SHA-256 digest match. The worker accepts one response for up to three
seconds. The image expires 30 seconds after the last successful save or
reuse. Worker suspension, removal, reset or logout can discard it earlier.

Every open still requires the normal grant, live book check, byte
verification and a fresh PDF.js document. Only an original-color opening
page at least as tall as the viewport is eligible. The page number, zoom,
device pixel ratio and both canvas dimensions must match exactly. Password
prompts, encrypted files, AcroForm or XFA forms and unconfirmed metadata
disable reuse. The Reader limits the saved PNG to 2 MiB and the source
canvas to eight million pixels. It never downsamples a page to fit.

Metadata checks start alongside the page request. If restoration fails
or takes longer than 80 ms, PDF.js renders normally and a late decoder
cannot overwrite its result. Reader still builds text, search and
annotations for the new document. The PNG excludes Reader overlays and
is never stored in IndexedDB or sent to the cloud. Changing the page
during reading does not update the saved opening page.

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
Validate the library session and operation time before accepting a write.
Regression cases include backwards navigation, reopening without an anchor,
record replacement, account changes and loss of access.

### Returning after a jump

Use the curved return arrow beside the outline in Chrome or Edge, or in
the bottom navigation bar on iPhone or iPad, to return to the position
before an outline selection, page-number jump or search. The iOS Library
button still closes the book. Moving between matches in a search counts
as one trip. Clearing the search starts a new one. Dragging the iOS page
slider records the position at the start of the gesture.

Back restores the page and its vertical and horizontal reading position
at the current zoom. It dismisses search and reports a deliberate page
change through the usual progress rules. Ordinary scrolling, adjacent
page buttons, zooming, rotation and initial resume add no return points.
Each open document retains up to 50 return points in memory. Closing or
reloading it clears them. The history is never sent to another device.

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

The Reader uses the saved book title or a decoded filename. With access to
the site or local file, it uses the scripting API to set the browser tab
title on the top-level PDF wrapper. It checks the stream URL and PDF frame,
then binds updates to the same document. Library renames update the tab
without navigation. Withheld access leaves the browser title unchanged.
Cloud copies require a verified library record before displaying a title.

AI Chat
uses the current paper and ink colors both docked and floating.
Cloud copies use `https://swordlab.dev/orna/pdf/<library-key>.pdf`. The
public response is a one-page locked document notice. No private data is
in that response. Orna validates the active library and tab before fetching
the document using a short-lived download URL. A one-use handoff avoids
a second signing request. After a reload the Reader obtains a fresh grant.
The browser address never contains a session, provider ticket or signed URL.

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
Reduced-motion preferences disable the animation. For range reads the
loader stays indeterminate until the necessary blocks arrive.


## Search and foreground reading (#329)

The extension and iOS Reader search PDF.js text in page order. A shared
normalizer maps each match to its original text items and UTF-16 offsets.
It collapses whitespace and joins adjacent CJK fragments. Each occurrence
gets its own position in the counter. Only mounted pages retain DOM ranges,
which are recreated after zoom or remount. Search leaves PDF text and saved
annotations intact.

In the extension, Ctrl+F or ⌘F opens a single search bar in the paper
palette. The Reader waits for input method composition to finish, then
moves to the first available match. Esc closes the bar. On iOS,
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

Select text in a saved PDF in Orna Reader and choose **Highlight**. Click a mark to change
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
