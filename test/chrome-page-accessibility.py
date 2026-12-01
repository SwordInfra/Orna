#!/usr/bin/python3
"""Read-only feasibility probe for Chrome's native PDF page control via AT-SPI.

Run only in a disposable test desktop containing synthetic PDFs.
Print only the numeric value of the uniquely visible page-number control.
Do not inspect document text, click, or modify the UI.
"""
import json
import re
import sys

import pyatspi

def walk(root):
    stack = [root]
    count = 0
    while stack and count < 2000:
        node = stack.pop()
        count += 1
        try:
            role = node.getRole()
            # Do not traverse the PDF document content itself.
            if role == pyatspi.ROLE_DOCUMENT_TEXT:
                continue
            if node.name == "Page number" and node.getState().contains(pyatspi.STATE_SHOWING):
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
for app in desktop:
    if app and app.name.lower() in {"google chrome", "chrome", "chromium"}:
        values.extend(walk(app))
print(json.dumps({"page": values[0] if len(values) == 1 else None, "matches": len(values)}))
