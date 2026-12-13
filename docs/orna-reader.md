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

The initial modules are deliberately not wired to an extension page or MIME
registration. They do not fetch arbitrary URLs, access accounts, create records,
persist progress or change the native viewer. The future authorized source
adapter supplies PDF bytes; the document session owns the PDF.js loading task
and closes it on cancellation, load failure or caller teardown. Password
challenges are delegated to the caller; the core never stores a password.
Use only packaged resources, no remote code or PDF action execution.

The page renderer limits individual canvas pixels, supports cancellation, and
returns the logical viewport independently from the raster resolution.
It currently renders original document colors. Applying the four palette
tokens to the entire workspace and applying non-destructive page color
treatment while preserving images is a subsequent view/appearance task.
An individual canvas cap is not a document-wide memory guarantee: the view
must virtualize pages, cancel stale work and release offscreen allocations.

The model validates page anchors, selects the most visible page and resolves
internal PDF outline destinations without executing external actions. Its
palette tokens are shared by the future page, surrounding workspace and outline.
Page progress must be emitted only from an authorized session for a tracked
record, through the existing progress service (#272).

Remaining work: actual reader view, selectable text and search, authorized
source/MIME routing, tab identity, account lifecycle and settings, progress,
palette fidelity, complex/password PDF and memory acceptance, and distribution.
The observed Edge fallback refetch requires special care for POST and single-use
sources. Real branded browsers and platform distribution still gate release.

## Validation

- `node --test test/reader-*.test.mjs`
- `node test/browser-reader-core.mjs` (Linux CI's installed Chromium; isolated
  unpacked test extension and packaged synthetic PDF). This tests real document
  loading, page-7 render, text, viewport and cleanup, not MIME handling or account
  authorization. The existing `npm run test:browser` includes it.
