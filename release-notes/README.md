# Release notes

Every new production version requires `release-notes/<manifest version>.json`.
Write the concise user-facing changes as part of the version bump PR, not after
a successful build. Use the exact version from manifest.json, and all four
supported locales. Each locale has the same three category keys. Empty
categories are allowed; every locale needs at least one actual change.

Example format (illustration only; do not publish this placeholder):

```json
{
  "version": "1.0.98",
  "locales": {
    "en": {"features": ["View release notes before updating."], "improvements": [], "fixes": []},
    "zh-CN": {"features": ["更新前查看版本说明。"], "improvements": [], "fixes": []},
    "zh-TW": {"features": ["更新前查看版本說明。"], "improvements": [], "fixes": []},
    "ja": {"features": ["更新前にリリースノートを確認できます。"], "improvements": [], "fixes": []}
  }
}
```

- Each item is plain text, nonempty, at most 400 characters; at most ten items
  per category and fifteen per locale. Whole published artifact at most 32 KiB.
- No PR numbers, commit dumps, internal-only details, or promises not in the
  release. Keep translations equivalent. Omit empty sections in the UI.
- Production preflight validates the candidate notes before native gates;
  publication validates again, adds the UTC date and predecessor version,
  uploads `orna/crx/notes/<version>.json` and verifies the exact bytes in R2
  before advancing update.xml. Previously published notes are immutable.
- A new version is discoverable only after the signed CRX pointer advances.
  Do not add fabricated notes for past versions or republish an existing CRX.
- Deploy the website endpoint change first, then the plugin release. The
  website returns the ten latest published notes newer than the installed
  version, if available, without authentication or database changes.
