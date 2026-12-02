# Installer desktop acceptance

Apply this matrix to the same PR build, before merging a change to the
installer experience. Native UI smoke snapshots alone do not prove OS-level
drag-and-drop into a branded browser.

| Desktop | Chrome stable | Edge stable |
| --- | --- | --- |
| Windows 10/11 x64 | Required | Required |
| macOS 12+ | Required | Required |

Use disposable browser profiles or a disposable desktop. Record the native
installer build version, browser version, OS version and result; attach the
installer and real browser screenshots to the PR. Do not change a customer's
browser preferences, remove their existing profiles, or use a fake browser
or command-line extension install in place of the drag step.

For each browser with Developer mode initially disabled:

1. Start the downloaded native installer and click Install.
2. Select the browser. The developer-mode guide shows the correct switch
   location and its own Open Chrome/Edge Extensions button. Click it; the
   real browser opens and the guide remains visible. Open Orna is disabled.
3. Manually enable Developer mode in the real browser. Verify the installer
   automatically transitions to the drag guide without a Next button, floats
   alongside the browser and opens the matching Extensions page once.
4. Drag the purple Orna folder from the installer into the actual browser's
   Extensions page, not into the illustrative drop target. Verify the managed
   folder is registered under the pinned Orna extension ID. If testing the
   fallback separately, use Load unpacked and the copied path.
5. Confirm the wizard enters verification and does not enable Open Orna
   before a matching running-version native acknowledgement arrives. Once
   all selected browsers are verified, the completed page stays visible.
6. Click Open Orna; the companion opens with Software Update, Browsers,
   Advanced, and the original SwordLab wordmark. Closing the wizard or
   installer instead must not open the companion.
7. Repeat with both browsers selected, then with one selected. The wizard
   automatically advances to the next incomplete selected browser; a closed
   previously verified browser is labelled Last verified rather than Active.
8. Interrupt after the native files are written but before the first browser
   is registered. Reopen the same installer and click Set up browsers; it
   must resume setup. Repeat with a newer native installer (Update).
9. Disable or remove the extension during verification. Finish must remain
   disabled until the actual registration and native acknowledgement return.
10. Verify the Load unpacked fallback, high-DPI or small-screen scrolling,
    both themes where supported, and the SwordLab logo and spelling.

Record whether the actual drag and native acknowledgement were observed,
rather than only whether a UI fixture reported ready.
