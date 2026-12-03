# Repository workflow

- Never push directly to main. Use a dedicated branch and pull request; merge only after required CI checks pass.

## CI runner selection

- Prefer Linux runners for CI. Run platform-independent checks, unit tests, browser tests, linting, and builds on Linux by default.
- Avoid macOS-hosted runners whenever an equivalent Linux workflow is possible. Use macOS only when native macOS-specific validation, configuration profile acceptance or a release genuinely requires it.
- Scope necessary macOS jobs to relevant changes, explicit dispatches, or releases where practical. Do not run macOS jobs on every push or pull request by default, and do not skip required platform-specific validation solely to reduce cost.
- Explain any new or expanded macOS CI usage in the pull request, including why Linux is insufficient.
- CRX macOS acceptance is change-scoped: allocate macOS only when the CRX package/profile generator, release transport, common payload builder, native harness, or its workflow/scope logic changes, or when explicitly dispatched. Ordinary PRs for extension versions, business logic, documentation and Linux-only follow-up fixes use Linux CI. Every new production CRX release must pass fresh macOS Edge and Windows Edge native acceptance on the same release commit before signing or publishing. Release calls bypass PR change scoping; skipped, failed or cancelled required jobs fail the release gate. Evaluate incremental PR pushes; new or reopened PRs compare the full diff. Both real branded browsers must pass standalone macOS acceptance when required; the release gate covers the publicly supported Edge only. A skipped job is not fresh evidence. The native harness uses real signed R2 downloads and disposable identities; never expose the production signing key to PR jobs.

- Windows native CRX acceptance is change-scoped for Edge on a real Windows runner. Shared CRX transport and harness changes run both native platforms; Windows-only changes run Windows, not macOS. Ordinary PRs for business logic and version changes use Linux; real Windows Edge acceptance is mandatory for every new production CRX version. Windows Server runner acceptance does not establish unmanaged consumer Windows 11 compatibility; retain that distinction until real consumer verification. Never use production signing keys, forced install, domain enrollment or broad browser-security changes for acceptance.

- Native Windows uninstall and authorization revocation have their own change-scoped dual-Windows CI in `test/crx-windows-uninstall/`. This qualification installs a signed fixture once; it is not called by the production release workflow. Preserve all existing install/update release gates. Uninstall-only changes must not allocate the regular native acceptance runners.

## Chrome and Edge architecture

- Treat Google Chrome and Microsoft Edge as first-class supported browsers. Maintain one extension codebase, manifest, distribution payload, and shared browser-managed CRX distribution workflow; do not fork product features or introduce separate browser builds without a demonstrated platform requirement.
- Share UI, business logic, record and progress models, persistence, account, cloud synchronization, PDF storage, and native PDF reading workflows. Use standard Chromium extension APIs directly where their behavior is shared; do not wrap or duplicate them merely because the browser brand differs.
- Use the browser-native PDF reader exclusively. Do not introduce an Orna-owned PDF viewer, replacement reader, or duplicate rendering UI. PDF.js may remain for cover generation. Unsupported native progress capture must degrade safely; do not fabricate page numbers.
- Isolate genuine browser-specific behavior (e.g. internal settings URLs, native PDF progress sources, profile discovery, browser installation identifiers) in small, focused adapters. Prefer capability detection when possible; centralize browser identification where identity is necessary. Keep browser checks and private implementation details out of shared business logic, UI controllers, and cloud protocols.
- Normalize adapter outputs to shared domain types. Unsupported capabilities must degrade explicitly and safely without inventing data, losing existing reading progress, or disabling unrelated shared features.
- Reuse the same unit and browser acceptance scenarios across both browsers. Test browser-specific adapters independently, and verify browser-dependent behavior on actual Chrome and Edge where applicable; bundled Chromium alone does not establish branded-browser compatibility. Prefer Linux runners unless a native macOS integration genuinely needs macOS.
- When changing a feature, review for avoidable browser-specific branching and duplicated logic. New browser-specific behavior must have a documented reason and focused tests.
