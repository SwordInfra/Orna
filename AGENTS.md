# Repository workflow

- Never push directly to main. Use a dedicated branch and pull request; merge only after required CI checks pass.

## CI runner selection

- Prefer Linux runners for CI. Run platform-independent checks, unit tests, browser tests, linting, and builds on Linux by default.
- Avoid macOS-hosted runners whenever an equivalent Linux workflow is possible. Use macOS only when native macOS-specific validation, installer packaging, signing, notarization, or a release genuinely requires it.
- Scope necessary macOS jobs to relevant changes, explicit dispatches, or releases where practical. Do not run macOS jobs on every push or pull request by default, and do not skip required platform-specific validation solely to reduce cost.
- Explain any new or expanded macOS CI usage in the pull request, including why Linux is insufficient.
