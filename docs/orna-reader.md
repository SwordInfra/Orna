# Orna Reader

Status: incremental implementation of [#267](https://github.com/SwordInfra/Orna/issues/267).
This is developer documentation, not a claim that Reader or Chrome is available to customers.

## Decisions

- [#268](https://github.com/SwordInfra/Orna/issues/268): real Edge and Chrome 158 each
  passed 18 disposable feasibility cases ([CI](https://github.com/SwordInfra/Orna/actions/runs/49088087838)).
  Use one shared MIME Handler + packaged PDF.js route, initialized disabled.
- [#269](https://github.com/SwordInfra/Orna/issues/269): approved minimalist UI.
  The purple toolbar remains fixed; the entire workspace, including outline,
  follows the selected reading palette. Retain continuous reading, page jump,
  zoom/fit-width, collapsible hierarchical outline, search/select/copy and
  accurate progress. No print, download, thumbnails or duplicate library UI.
- Chrome Plus/Pro (qualifying trial/grant included) always uses Reader.
  Edge Plus/Pro follows the account preference, set in Console regardless of
  the Console browser. Edge Free keeps its native viewer; Chrome Free has no
  Orna access. Activation is part of #271 and release acceptance, not this core.

## Core boundary (#270)

The shared reader core does not fetch arbitrary caller-provided URLs. The
actual extension MIME entry consumes only the browser-provided stream after
checking the existing account settings. The authorized source adapter supplies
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
The observed Edge fallback refetch requires special care for POST and single-use
sources. Real branded browsers and platform distribution still gate release.

## Validation

- `node --test test/reader-*.test.mjs`
- `node test/browser-reader-core.mjs` (Linux CI's installed Chromium; isolated
  unpacked test extension and packaged synthetic PDF). This tests real document
  loading, page-7 render, text, viewport and cleanup, not MIME handling or account
  authorization. The existing `npm run test:browser` includes it.

## Integrated Reader activation

The normal Orna manifest declares the MIME handler disabled. The background
reconciles the account-scoped settings snapshot (including the authoritative
Reader entitlement expiry and saved preference), not the Console browser.
Missing or expired policy disables it; the initial offline bound is one hour
and never extends past the server entitlement expiry. Edge follows the saved
preference; eligible Chrome activates regardless of that preference. Opening
a Reader page revalidates access before consuming the MIME stream. Existing
account and record storage remain unchanged; direct observations are routed
through the serialized library controller for already enrolled PDFs only.
Native samplers are suppressed while the custom Reader is effective, and direct
page writes mark the native restore baseline pending.

The account preference is managed in Orna Console > Reader (Website #253).
Deploy its additive migration before enabling a normal release; no separate
QA extension, new login or manual test configuration is required.

The real-browser integration workflow builds the actual Orna payload with a
local fixture account API and verifies initial disabled state, entitlement
activation, MIME rendering, text, palette, page progress, search and logout.
This does not substitute for the release gate or prove production entitlement
and complex-document acceptance.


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
Cross-device cloud acceptance remains open.


## First release feedback

The toolbar is a purple overlay that hides 1.2 seconds after interaction
ends and appears when the pointer moves into the upper edge. Keyboard focus,
text input and open search/palette popovers hold it visible. Hiding does not
resize the scroll viewport. Initial zoom uses a bounded automatic scale (see the following section).

A MIME handler runs in a browser-managed frame. Its document title does not
reliably control the outer browser tab (the built-in PDF viewer has a private
title API). For an entitled cloud-backed saved record, open a normal Orna
Reader extension tab with only the record ID and session fence in its URL.
The title is the saved record title, with a decoded filename fallback.
Resolve the actual bytes through the existing authorized PDF storage service.
A short-lived one-use in-memory handoff reuses freshly signed URLs from
continue-reading; after worker restart/reload, request a fresh URL. Never
store signed download URLs in browser history or accept a caller-supplied
arbitrary URL in this route. Preserve record identity and the original
progress model; old account sessions cannot reopen or update a record.
A recognized cloud MIME navigation may transition to that route before
consuming the stream. Ordinary online/local PDF navigation keeps the MIME
stream, including single-use URLs and POST, and may retain a browser-generated
outer tab title. The public MIME API exposes no title setter. No new
permissions or database migrations are required.

Browser integration checks inspect the outer tabs API title, fit dimensions,
overlay stability and tab reuse with a disposable signed-URL transport
fixture. Production document bytes and credentials are not used.


## Reading layout and opening feedback

Automatic zoom uses the PDF.js viewer convention: 96/72 CSS pixels per PDF
point at 100%, fit available width for portrait pages with a 125% cap, and
fit both dimensions for landscape. This is an explicit Orna policy, not a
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
and single-request MIME behavior remain unchanged. Streaming first-page
render before the entire PDF has arrived is not implemented here.
