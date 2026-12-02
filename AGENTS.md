# Repository workflow

- Never push directly to main. Use a dedicated branch and pull request; merge only after required CI checks pass.

## CI runner selection

- Prefer Linux runners for CI. Run platform-independent checks, unit tests, browser tests, linting, and builds on Linux by default.
- Avoid macOS-hosted runners whenever an equivalent Linux workflow is possible. Use macOS only when native macOS-specific validation, installer packaging, signing, notarization, or a release genuinely requires it.
- Scope necessary macOS jobs to relevant changes, explicit dispatches, or releases where practical. Do not run macOS jobs on every push or pull request by default, and do not skip required platform-specific validation solely to reduce cost.
- Explain any new or expanded macOS CI usage in the pull request, including why Linux is insufficient.
- CRX macOS acceptance is change-scoped: allocate macOS only for a new or changed CRX package format, profile generator, common payload builder, or native acceptance harness, or explicit workflow dispatch. Linux-only follow-up fixes and routine extension versions must not requeue macOS merely because earlier commits in the PR changed CRX infrastructure. Before first production cutover, and when acceptance execution/policy changes materially, require successful native Edge and Chrome evidence; a skipped job is not new acceptance evidence.

## Chrome and Edge architecture

- Treat Google Chrome and Microsoft Edge as first-class supported browsers. Maintain one extension codebase, manifest, distribution payload, and shared installer workflow; do not fork product features or introduce separate browser builds without a demonstrated platform requirement.
- Share UI, business logic, record and progress models, persistence, account, cloud synchronization, PDF storage, and native PDF reading workflows. Use standard Chromium extension APIs directly where their behavior is shared; do not wrap or duplicate them merely because the browser brand differs.
- Use the browser-native PDF reader exclusively. Do not introduce an Orna-owned PDF viewer, replacement reader, or duplicate rendering UI. PDF.js may remain for cover generation. Unsupported native progress capture must degrade safely; do not fabricate page numbers.
- Isolate genuine browser-specific behavior (e.g. internal settings URLs, native PDF progress sources, profile discovery, native installer browser identifiers) in small, focused adapters. Prefer capability detection when possible; centralize browser identification where identity is necessary. Keep browser checks and private implementation details out of shared business logic, UI controllers, and cloud protocols.
- Normalize adapter outputs to shared domain types. Unsupported capabilities must degrade explicitly and safely without inventing data, losing existing reading progress, or disabling unrelated shared features.
- Reuse the same unit and browser acceptance scenarios across both browsers. Test browser-specific adapters independently, and verify browser-dependent behavior on actual Chrome and Edge where applicable; bundled Chromium alone does not establish branded-browser compatibility. Prefer Linux runners unless a native macOS integration genuinely needs macOS.
- When changing a feature, review for avoidable browser-specific branching and duplicated logic. New browser-specific behavior must have a documented reason and focused tests.
