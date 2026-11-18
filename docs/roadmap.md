# WebLibrary Roadmap

## M0 — Native reader + opt-in enrollment

- [x] Verify Edge restores the last viewed location for a local PDF.
- [x] Confirm the internal current page is not available through documented extension APIs.
- [x] Create a Manifest V3 prototype with local-only metadata.
- [x] **Replace auto-discovery/enrollment with a deliberate Add Current PDF action.**
- [x] Support online and local PDF source labels, plus an explicit online URL entry flow.
- [x] Ensure opening an untracked/removed PDF cannot create a reading record.
- [x] Add unit and background event regression tests, wired to CI.
- [ ] Smoke-test toolbar enrollment for both online and local PDFs in real Edge.
- [ ] Confirm Edge native resume after reopening books from the shelf.

## M1 — Reliable bookshelf

- [ ] MIME detection for online PDFs with extension-less URLs.
- [ ] Shelf rename/delete and improved record editing.
- [ ] Export/import metadata and explicit data removal control.
- [ ] Multi-window, idle-time, and tab-switch timing regression tests.
- [ ] Storage schema migrations and compatibility tests.

## M2 — Distribution

- [ ] Accessibility, polish, localization.
- [ ] Validate Chrome native PDF resume independently.
- [ ] Edge Add-ons packaging and extension permission review.

Out of scope: custom PDF rendering, debugger inspection, automatic progress percentage, cloud backend.
