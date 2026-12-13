# Orna Reader Preview

A deliberately separate, unsigned unpacked QA extension for manual reading feedback.
It only consumes the current browser-provided MIME stream. It has no account, Orna
record database, cloud access, production signing key, or host permissions. It is
not a replacement for the installed Orna extension and does not satisfy release
or paid entitlement acceptance.

1. Download the GitHub Actions artifact **orna-reader-preview** and unzip it into
   its own directory. The directory must contain manifest.json.
2. In Chrome or Edge 158+ (actual MIME API support required), use a separate test
   profile. Open chrome://extensions or edge://extensions, enable Developer mode,
   choose Load unpacked, and select that directory.
3. Open or reload a local or online PDF. The preview automatically handles inline
   top-level PDFs. Test scrolling, page jumps, zoom, outline (if the PDF has one),
   text selection/search, and all four reading palettes.
4. Disable/remove only **Orna Reader — Preview** to restore the native viewer;
   this does not remove the normal Orna extension or its data.

Current limitations: no saved-record or cloud integration, no account switch or
entitlement integration, no production rollout. Page colors use PDF.js pageColors;
complex image fidelity still needs acceptance. Search identifies matching pages
and visible matching text runs, not an exact hit count. Preview caps source data at
128 MiB and 20,000 pages; the production large-file policy is still open.
Use repeatable PDF sources when testing exceptional native fallback: Edge may
issue a second GET. Attachment downloads and embedded PDFs remain native.
