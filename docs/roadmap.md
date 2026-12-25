# Orna Roadmap

## M0 — Native PDF proof and opt-in prototype

- [x] Confirm Edge can restore last viewed PDF location.
- [x] Verify standard extensions cannot access native PDF viewer's current page.
- [x] Support online and local PDF manual enrollment.
- [x] Add categories and reading metadata; ignore untracked PDFs.
- [x] Add automated metadata / background-event tests.

## M1 — Records UI and first-page covers

- [x] Popup enrollment; full library defaults to **我的记录**.
- [x] Rename UI vocabulary from bookshelf to categories.
- [x] Custom category selector that creates categories inline and selects them.
- [x] Atomically create a category and enroll or move the current PDF into it.
- [x] Use a consistent custom dropdown for the My Records source filter; remove redundant in-tab Add Record navigation.
- [x] Auto-add an active untracked PDF when a new category is created in the popup.
- [x] Group record rows by category, add local/online indicators and management controls.
- [x] Bundle PDF.js for opt-in first-page JPEG thumbnails, with local IndexedDB cache.
- [x] Keep cover failures from blocking enrollment and reading.
- [x] Move auto-cover generation into a background offscreen document to survive popup closure, and expose cover errors / retries.
- [x] Declare local file host access for cover reads, and retry generation after website permission is granted.
- [ ] Verify real Edge installation, local-file cover generation, online origin permission prompts, and Orna Reader resume.
- [ ] Test GUI edge cases, file URL settings and accessibility.

## M2 — Reliability and polish

- [x] Bilingual first-install welcome page with optional website and local file access; no upgrade prompts.

- [x] Real Chromium extension cover regression, hidden-document rendering fix and automatic old-job/cache recovery (v0.4.1).

- [x] HTTP(S) webpage bookmarks alongside native-viewer PDF records, with type filtering and v1/v2 backup compatibility.

- [ ] Handle exceptionally large / encrypted PDF covers and restricted online URLs.
- [x] Reading status and smart views for webpages/PDFs, manual override and backup v3 compatibility.
- [x] Category creation, in-place rename and safe deletion; records migrate to Uncategorized. Type filtering is scoped to the selected category.
- [x] Manual, versioned JSON record/category export and non-destructive restore (historical; retired in 1.0.89 in favor of Console cloud metadata export); safe in-place upgrade guidance.
- [ ] Browser store packaged extension with stable identity, following a safe one-time migration.
- [ ] Full browser regression test suite for online/local workflows.
- [ ] Potential Recently Browsed filter **within My Records**, if requested.
- [ ] Cross-browser resume compatibility and extension store publication.

## M3 — Orna Cloud

- [x] Opt-in account-scoped online PDF page sync, with a local restore guard.
- [x] Revision-based conflict handling, offline retry and bounded batches.
- [x] Orna product sync mode and provider dispatch via SwordLab settings; native provider only.
- [ ] Deploy the SwordLab D1 migration and verify two real devices.
- [ ] Cloud progress purge/retention controls and operational limits.
- [ ] Cross-device local PDF identity by content hash, with explicit file access.
- [ ] Webpage reading anchors.
- [ ] User-owned storage providers.

## Orna Reader

- [x] Share [Orna Reader](orna-reader.md) across Chrome and Edge for guests and all account plans.
- [x] Use the browser’s MIME handler for standalone PDFs and keep enrollment explicit.
- [ ] Verify original addresses, embedded PDFs and library fallback across browser versions.
