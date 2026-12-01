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
  installation flag. The CI harness invokes Chrome’s own Load unpacked
  flow in a disposable profile. A test-only XDG FileChooser responder
  supplies the package directory inside an isolated D-Bus session;
  Chrome performs the actual installation and retains registration after
  restart. CDP is used only by the test driver, not in shipped code.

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

### Verified result

[CI run 46572087473](https://github.com/SwordInfra/Orna/actions/runs/46572087473)
passed with Google Chrome 158.0.8127.36 and Orna 0.0.20.

- The distribution package installs as an enabled unpacked extension and
  remains enabled after a browser restart without reinstalling.
- Scrolling from page 6 to page 8 leaves the tab URL at `#page=6`.
- Reopening without a fragment starts at page 1, including after restart.
- Local and online PDFs honor explicit page fragments. Imported page 7
  is restored through Orna and preserved with its records after restart.
- The disposable profile contained no PDF-named persistence paths in the
  scan; this is not proof that every Chrome version lacks native storage.

This verifies installation, storage retention and resume, not automatic
capture of current Chrome PDF pages.

Workflow: [.github/workflows/linux-chrome-native.yml](../.github/workflows/linux-chrome-native.yml).
Remaining #86 work: review the real-browser report, verify authentication
and cloud/R2 workflows and upgrade retention in Chrome. Cross-host and
dual-browser CI gates remain tracked by #87.
