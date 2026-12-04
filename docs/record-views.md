# My Records display modes

The full library has two display modes beside the search field. List is the default and retains the existing detailed layout (10 records per page). Card is a compact four-column desktop grid (24 records per page); narrower windows reduce the column count without enlarging the shared library panel. The card shows its cover, title, source and PDF cloud status, actual PDF progress (if available), category and reading status. Web records show the domain instead of PDF progress.

Select the cover or title to open the original record using the same browser-native reading action as the list. The overflow menu supports title editing, details (full source URL, reading history and duration), changing reading status, moving category and removing the record. PDF cover and cloud-storage retry actions remain independent. Both views use the existing filters, search, sorting and pagination; changing mode returns to page one. The chosen mode is stored locally as a display preference, not synchronized or included in backups. The compact browser popup is unchanged. Both modes use the existing light/dark/system themes.

The card overflow action uses a fixed-size vector ellipsis centered inside a square control in both themes, independent of system font metrics.
