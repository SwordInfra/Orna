#!/usr/bin/python3
"""Read-only feasibility probe for Chrome's native PDF page control via AT-SPI.

Run only in a disposable test desktop containing synthetic PDFs.
Print only the numeric value of the uniquely visible page-number control.
Do not inspect document text, click, or modify the UI.
"""
import json
import re

import pyatspi

def walk(root, diagnostics):
    stack = [root]
    count = 0
    while stack and count < 2000:
        node = stack.pop()
        count += 1
        try:
            role = node.getRole()
            diagnostics["visited"] += 1
            # Do not traverse the PDF document content itself.
            if role == pyatspi.ROLE_DOCUMENT_TEXT:
                continue
            if node.name.casefold() == "page number":
                diagnostics["pageControls"] += 1
                if not node.getState().contains(pyatspi.STATE_SHOWING):
                    continue
                try:
                    text = node.queryText()
                    value = text.getText(0, text.characterCount)
                except NotImplementedError:
                    value = ""
                if re.fullmatch(r"[1-9][0-9]*", value.strip()):
                    yield int(value.strip())
                continue
            for i in range(min(node.childCount, 300) - 1, -1, -1):
                child = node.getChildAtIndex(i)
                if child is not None:
                    stack.append(child)
        except (RuntimeError, LookupError):
            continue

desktop = pyatspi.Registry.getDesktop(0)
values = []
diagnostics = {"applications": [], "visited": 0, "pageControls": 0}
for app in desktop:
    if app:
        diagnostics["applications"].append(app.name)
        if "chrom" in app.name.casefold():
            values.extend(walk(app, diagnostics))
print(json.dumps({"page": values[0] if len(values) == 1 else None, "matches": len(values), "diagnostics": diagnostics}))
