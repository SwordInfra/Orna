# Roadmap

## M0 — Native PDF proof and prototype

- [x] Verify Edge restores the last viewed position of a local PDF.
- [x] Confirm the built-in PDF viewer does not expose current page through documented extension APIs.
- [x] Create a local-first Manifest V3 bookshelf prototype.
- [ ] Validate real Edge installation and `file://` access.
- [ ] Add automated storage and event-handling tests.

## M1 — Reliable bookshelf

- [ ] Robust PDF detection (including URLs without `.pdf` suffix).
- [ ] Durable storage schema, concurrency-safe mutations, migration tests.
- [ ] Shelf rename/delete, title edits, archive/ignore workflows.
- [ ] Metadata export/import and data privacy UX.
- [ ] Multi-window and idle-time accounting regression tests.

## M2 — Distribution

- [ ] UI/accessibility refinements and localization.
- [ ] Validate Chrome native PDF resume independently.
- [ ] Edge Add-ons packaging and permission review.

Out of scope: custom PDF rendering, debugger inspection, progress percentage, cloud backend.
