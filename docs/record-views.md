# My Records display modes

The full library has two display modes beside the search field. List is the default and retains the existing detailed layout (10 records per page). Card is a compact four-column desktop grid (24 records per page); narrower windows reduce the column count without enlarging the shared library panel. The card shows its cover, title, source and PDF cloud status, actual PDF progress (if available), category and reading status. Web records show the domain instead of PDF progress.

Select the cover or title to open the original record using the same action as the list. Saved PDFs open in Orna Reader. Rename directly with the pencil beside the title (Enter saves; Escape or blur cancels). The overflow menu groups details (full source URL, reading history and duration), the three mutually exclusive reading states, moving category and removing the record. The current reading state uses the violet selection treatment; deletion uses the theme danger color. PDF cover and cloud-storage retry actions remain independent. Both views use the existing filters, search, sorting and pagination; changing mode returns to page one. The chosen mode is stored locally as a display preference, not synchronized or included in cloud metadata export. Both modes use the existing light/dark/system themes.

The card overflow action uses a fixed-size vector ellipsis centered inside a square control in both themes, independent of system font metrics.

## Toolbar popup

Both tabs share a 420 × 512 pixel window. On smaller screens the content scrolls within the space the browser provides.

- In **Add Record**, check the page title and source or paste another link. The category list opens above the selector. Scroll through categories while the New category action stays in place. Confirming a name selects it for the next save. Adding the record commits the category and record together. For an existing record, choosing another category changes the action to Move.
- In **My Records**, filter by reading status and select a cover or title to resume reading. Use the status button to change reading status or the ••• menu to resume, rename or move the record. Open full bookshelf stays at the bottom while the records scroll.
