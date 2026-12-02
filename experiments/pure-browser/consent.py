#!/usr/bin/python3
"""Exercise a real native permission prompt on the isolated experiment display.

Never pre-grant permissions, edit browser preferences, or act on unrelated
dialogs. Fail closed if the accessible browser prompt cannot be identified.
"""
import re
import subprocess
import sys
import time
import pyatspi

decision = sys.argv[1]
assert decision in ("allow", "deny")
wanted = {"allow": {"allow", "allow this time", "allow while visiting"},
          "deny": {"don't allow", "don’t allow", "block", "deny"}}[decision]
title = re.compile(r"allow.*(?:edit|save|write|change).*files|allow.*(?:edit|save|write).*folder", re.I)
owner = re.compile(r"127\.0\.0\.1(?::\d+)?|orna.*isolated browser update experiment", re.I)

def walk(node, depth=0):
    if depth > 22:
        return
    try:
        yield node
        for index in range(min(node.childCount, 400)):
            yield from walk(node.getChildAtIndex(index), depth + 1)
    except Exception:
        return

def showing(node):
    try:
        return node.getState().contains(pyatspi.STATE_SHOWING)
    except Exception:
        return False

def text(node):
    try:
        value = node.name or ""
        if not value:
            content = node.queryText()
            value = content.getText(0, min(content.characterCount, 500))
        return value.strip()
    except Exception:
        return ""

deadline = time.monotonic() + 60
while time.monotonic() < deadline:
    desktop = pyatspi.Registry.getDesktop(0)
    for app in desktop:
        if not re.search(r"chrome|chromium|edge", app.name or "", re.I):
            continue
        for node in walk(app):
            if not showing(node) or not title.search(text(node)):
                continue
            parent = node
            for _ in range(5):
                if parent is None or parent.getRole() in (pyatspi.ROLE_APPLICATION, pyatspi.ROLE_FRAME, pyatspi.ROLE_DOCUMENT_WEB):
                    break
                visible = [child for child in walk(parent) if showing(child)]
                labels = " ".join(text(child) for child in visible)
                if title.search(labels) and owner.search(labels):
                    for button in visible:
                        if button.getRole() == pyatspi.ROLE_PUSH_BUTTON and text(button).lower() in wanted:
                            bounds = button.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
                            if bounds.width > 0 and bounds.height > 0:
                                subprocess.run(["xdotool", "mousemove", str(bounds.x + bounds.width // 2),
                                                str(bounds.y + bounds.height // 2), "click", "1"], check=True)
                                print("Approved real browser dialog:", decision, flush=True)
                                sys.exit(0)
                parent = parent.parent
    time.sleep(.25)
raise SystemExit("No matching visible Orna file permission dialog; refusing to override browser permissions")
