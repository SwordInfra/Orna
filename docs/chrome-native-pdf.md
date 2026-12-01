# Chrome native PDF capabilities (#86)

Orna uses Chrome's built-in PDF viewer; it does not replace it, intercept PDF
rendering, require debugger permissions, or alter Chrome's native profile.

## API and source evidence

- [Chromium permission features](https://chromium.googlesource.com/chromium/src/+/main/chrome/common/extensions/api/_permission_features.json):
  `pdfViewerPrivate` is allowlisted for the built-in PDF viewer, not ordinary
  extensions.
- [Chromium PDF viewer](https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/resources/pdf/pdf_viewer.ts):
  the viewer updates its current page from its internal viewport.
- [Chrome extension installation change](https://groups.google.com/a/chromium.org/g/chromium-extensions/c/1-g8EFx2BBY/m/S0ET5wPjCAAJ):
  official Chrome 137+ does not support the command-line unpacked-extension
  installation flag. The CI harness uses the documented [CDP Extensions
  domain](https://chromedevtools.github.io/devtools-protocol/tot/Extensions/)
  in a disposable profile, not in shipped code.

A PDF URL fragment is a requested starting position, not evidence that the
user read that page. Do not infer current progress from it. Chrome's adapter
currently exposes no native capture capability. Existing imported/cloud
progress remains usable and cannot be overwritten by invented observations.

## Real Chrome investigation

The `Linux Chrome native PDF acceptance` workflow installs Google Chrome
stable (not Chromium) and tests the signed-distribution layout with its
stable manifest key, local/online PDF and webpage enrollment, the identity
redirect API, actual PDF viewer page, scrolling vs tab URL, explicit
`#page=N` resume, reopen without a fragment, backup-based restore, and
browser restart. The report records the exact browser version, observed
pages and relevant names in the isolated profile. The test driver alone
uses CDP to observe the viewer; the actual extension never gets that
privilege. Test PDFs are generated locally. This is not yet a claim about
all operating systems or a production cloud acceptance result.

Workflow: [.github/workflows/linux-chrome-native.yml](../.github/workflows/linux-chrome-native.yml).
Remaining #86 work: review the real-browser report, verify authentication
and cloud/R2 workflows and upgrade retention in Chrome. Cross-host and
dual-browser CI gates remain tracked by #87.
