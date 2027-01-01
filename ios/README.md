# Orna for iPhone and iPad

Internal test build for iOS and iPadOS 17 or later. This universal app opens the PDFs already in an authorized Orna Cloud library. Use the iOS share sheet to [add a web link, PDF URL or PDF file](SHARING.md). Web pages open externally. There is no public mobile download, purchase, general catalog editor or general-purpose browser.

[TestFlight internal distribution and Apple signing setup](TESTFLIGHT.md)

## Run from Xcode

Use a Mac with Xcode 27 or later, an iOS 27 or later SDK, the iPhone and iPad simulator runtimes, Node 24 and XcodeGen. From the repository root run

```sh
npm ci
bash ios/prepare.sh
open ios/Orna.xcodeproj
```

Select the Orna scheme and an iPhone or iPad simulator. Select a signing team for private device testing. Rerun the preparation script when the shared Reader, dependencies or source list change. Generated projects, compiled scripts and credentials stay out of Git.

For a signed build with the share extension, follow the [two-target signing instructions](SHARING.md). The free personal-team steps below only apply to builds without App Groups.

The [shared Orna API](https://github.com/SwordInfra/swordlab-website/pull/341) must be available at swordlab.dev before interactive login. The shelf requires a verified SwordLab account with Orna enabled, a free device slot, active Plus or Pro cloud rights (including trials or grants) and library sync.

### First access on iPhone and iPad

- Sign in with an existing account or follow the current Orna admission policy. Request an invitation by email when required. An invited reader can create a SwordLab account using the invited address. Open admission skips the invitation step.
- If a verified account needs an invitation, apply with the same email and sign in again after approval. No second registration is needed. A failed sign-up keeps the form open. A delivery failure after sign-up offers a new verification email.
- Registration and the waiting list use the same public endpoints as the website. A temporary, isolated web view loads only the SwordLab verification page and its challenge. Credentials and email stay out of that view. Finish email verification in Mail and return to the app to activate Orna. Leaving the flow or waiting ten minutes clears the pending password from the model. After relaunch, sign in to continue.
- Activation and consent to sync are separate actions on the shared token endpoint. Trial eligibility comes from the server. If prompted, review the scope and opt in to sync the shelf, progress and reading time. This does not switch on local PDF uploads or change the selected file store. A normal sign-in does not alter those settings.
- Before distribution, test with the matching website deployment. Verify the invitation and open modes, expired links, cancellation and retry of the challenge, email delivery and resend, account switching and a second sign-in with consent already recorded. Simulation tests do not send mail or grant entitlements.

## 用个人 Apple 账号在自己的设备上测试

有 Mac 和普通 Apple 账号即可。先安装支持设备系统版本的 Xcode，打开一次并完成组件安装。准备好 Node.js 24 和 XcodeGen（可用 `brew install xcodegen`）。在上面的命令生成工程后，按以下步骤安装。

1. 在 Xcode → Settings → Accounts 中登录自己的 Apple 账号。连接并解锁 iPhone 或 iPad，按提示信任这台 Mac。配对后，按提示在设备的「设置 → 隐私与安全性 → 开发者模式」中启用并重启确认。
2. 打开工程，选中 Targets 下的 Orna → Signing & Capabilities。勾选 Automatically manage signing，Team 选择自己的 Personal Team。个人测试可以用一个自己独有的 Bundle Identifier，例如将 `dev.swordlab.orna.yourname` 的末尾改为自己的唯一标识。记下这个值和所选团队。
3. 在顶部选择 Orna 和已连接的真机，按 ⌘R。按设备提示信任开发者。另一台设备也用同一个团队和标识，切换运行目标后再按 ⌘R。打开 Orna 后用有云同步权益的 SwordLab 账号登录。

### 覆盖更新与续签

Orna 暂无手机端自动更新。用专门克隆的干净 `main` 工作区，先确认阅读进度已同步，关闭 Xcode 工程，在仓库根目录更新。

```sh
git switch main && git pull --ff-only origin main &&
  npm ci && bash ios/prepare.sh && open ios/Orna.xcodeproj
```

重新生成工程会重置 Xcode 中的本地签名选择。重新选回**原来的 Team 和 Bundle Identifier**，选择同一台设备按 ⌘R 即可覆盖安装，无需先删除 App。若标识变了，设备会将它视为另一个 App。

[Apple 免费个人团队的描述文件](https://developer.apple.com/help/account/basics/about-your-developer-account/)有效期为 7 天。只续签、不更新代码时，打开已有工程，连接设备，在 Xcode 中重新构建并运行即可。两台设备都需要续签。Apple 账号、证书和私钥只在本机交给 Xcode 管理。PR 执行未签名设备构建和模拟器验收，正式内测使用独立的 TestFlight 签名流程。

## Data and behavior

The app saves a complete, confirmed shelf and its `library-web` checkpoint in the device's protected cache. On launch the shelf appears immediately. A valid saved session can preview its complete local titles and progress during the live check. The archive must belong to this account, device and reset generation. A preview grants no access to files, links, covers or account details. A tap waits for the same record and URL in the live shelf. Suspending the app or failing verification clears this preview. An unchanged versioned shelf takes one small request. If the server returns no version, a complete, consistent local shelf is still usable for display while a full refresh runs. Opening a book still checks that record. Account or device changes, a damaged snapshot or an unexplained delta require a fresh shelf. Sign-out and access revocation clear the snapshot. Pending pages from the Keychain can be displayed locally. Only a complete verified shelf can reconcile the queue.

- Home shows the most recent readable PDF in a landscape banner, then up to three other recently read PDFs. Recency uses the later of the last read and the last real page operation for the current book. An unopened addition stays off this list. A wide iPad window places these sections side by side. PDF collections include unavailable titles with their reasons and group missing categories under 未分类. Open the complete shelf to find web links, search, or filter by reading status. Switch collections directly in the pinned tab strip. In narrow windows, scroll the strip or tap the arrow to see all collections. A new selection clears the search and status filters. Tap a readable PDF once to resume it. Closing it keeps the shelf selection, search, filter and scroll position. Manage categories on desktop.
- Home previews two category stacks, or four in a wide window. 查看全部 opens a scrollable 分类书架 page with the same cover stacks. Opening a collection there and going back restores the category list position. A second Back restores Home.
- Each PDF opens with only the page visible, including when resuming reflow. Tap the page to show or hide the controls without shifting the text. A scroll hides them again. Back remains available during loading and failed block retries.
- The shared `library/list` response carries category IDs, names, status and reading clocks. Categories and records share pagination, a catalog cursor, removals and the same protected snapshot. A rename or move can update the shelf without reloading all books.
- Reading Activity shows the current week, month or year and an average per active day. Phones show a 30-day trend and wide windows show a calendar for the year. Tap 查看 to open both charts and inspect an individual day on a separate page. The page shares the selected period with the home screen. Going back restores the previous scroll position.
- SwiftUI handles login, library, search, sort, appearance, account and explanations for inaccessible records. Until a layout is selected, narrow windows use a list and wide windows use cards. Layout and sort choices persist on the device across launches. Searches are temporary. The recent book uses the same landscape illustration as the web shelf. Its hit area ends at the visible rounded edge. Up to six first-page books can open after individual verification while pagination continues. Progress stays in the local queue until the complete shelf is available. Backgrounding or losing the initial sync closes this temporary reader and preserves queued pages. Heartbeats verify access even when the shelf version is unchanged. Pull to refresh uses a bounded delta and falls back to full pagination if the catalog and progress versions cannot explain all changes. The shared library/list shelf projection includes web links. Its revision counts catalog and progress changes. A mismatched scope requires a full snapshot. The resume card prefers a readable book with progress. Only the final page displays 100%. Opening rechecks each document. Missing covers use a typeset title until a successful open supplies a small first-page preview. Author search includes names available from PDFs opened during this session.
- Online PDF source order follows the account preference. Only direct HTTPS origins are accepted, using a separate cookie-free client without SwordLab authorization. There is no website login fallback. Cloud copies use the scoped Orna API. Local PDFs require Pro, local file sync and an available cloud copy. Other records remain visible with the reason. After a parser failure, a second authorized source can be tried explicitly. That attempt never falls back to the failed file.
- The packaged Orna Reader uses the shared PDF.js document and view in an ephemeral WKWebView. A private scheme serves allowlisted assets and numbered binary blocks of one authorized PDF. Tapping a PDF immediately shows the Reader title, back button and target page. The progress bar shows the current transfer when the byte count is known. Authorization and layout use an indeterminate indicator. Back cancels loading, and an interrupted block can be retried in place. Documents are limited to 20,000 pages. File diagnostics survive a refresh for the same source and generation. Reader controls provide outline, page jumps, text search, selection, zoom, fit width and four paper palettes. Damaged pages can be retried individually. On phones and portrait tablets, the default original mode measures blank side margins on each portrait page and fits the content with up to 65% extra magnification. Aa switches between content and paper width and supports manual zoom. Each fitted sheet uses its own width and scrolls vertically. Manual zoom allows horizontal panning and pinch zoom anchors both axes. In both original and reflow layouts, tapping toggles the controls over a fixed viewport without moving the text.
- Tap the account avatar to open the profile and return to the same shelf. The profile includes sync and device management, appearance, layout, sorting, reading defaults, translation settings and About Orna with the installed version and SwordLab links.
- Aa → Reflow uses the current PDF text layer and painted page on device. New books start in Original unless a different profile default is set. The first successful paint saves these defaults for the book. Font sizes range from 14 to 32 in steps of 2, default 20. The device stores the mode, font size and paper palette separately by account, book and enrollment. Choosing a search result temporarily reveals the source for exact highlighting. The PDF page number remains the unit of progress.
- Each page is evaluated independently. There is no minimum word count. The Reader follows the main text direction, groups columns and separates article sections. A notice in Aa identifies partial extraction. Headings, smaller text and captions follow relative source sizes. Recognizable illustrations and vector diagrams are cropped from the rendered page. Tap one for a larger crop with 1× to 3× zoom. A separate render is only requested while inspecting a figure. Nearby panels can share one crop. Use Original to check complex layouts, rotated illustrations, tables and equations. A scan without a text layer, a page number alone, an ambiguous layout or a page exceeding 20,000 unique runs or 160,000 text units keeps the original with zoom. Other pages still reflow. If text extraction fails, tap Reflow again to retry.
- The foreground timer starts on the first painted PDF page and pauses when the reader is closed, covered or inactive. Same-page reading uses a sparse `library/push` update for recency, preserving actual page progress. Thirty seconds of reading or a turn beyond page one promotes an unread PDF. The first qualifying event sets a separate status timestamp, so a later same-page sample cannot overwrite a manual reset. A finished PDF stays finished. Re-adding a URL never promotes or opens an old page that predates the new enrollment. Activity is split at local midnight and sent through `reading-activity/sync` as account-level daily seconds. The device persists each batch ID before sending and reuses it after interruption. No per-book durations or open counts are sent. A separate, explicit share can add a book or link. Device tokens, a proposed rotation and pending observations live in the device-only Keychain. A foreground heartbeat revalidates access. A valid shelf lease permits immediate return. Documents and expired leases remain covered during verification, and the reconnect action appears only when recovery is needed. Returning to the shelf deletes the temporary file. A temporary device limit or disabled sync locks the library and retains pending progress for the same account and reset generation. A revoked device or explicit sign-out clears it. An in-flight request invalidated by a credential rotation can retry once in the same session. An expired refresh replay is stored before one additional rotation. Explicit sign-out warns if observations are pending, clears the local session and revokes the device.
- A page observation includes the library key and creation time, original operation time, revision and mutation ID. Conflicts retain the newer operation, with the cloud winning ties. Rejections are matched by mutation ID. A rejected page stays marked as unsynced after reopening. The client rechecks the document before retrying and never submits a new page count. Loading, restoring and resizing do not record page turns. An explicit jump to the current page updates the operation time. Scrolling within that page leaves it unchanged. There is no offline download library.

- The home screen, shelf and Reader outline share a local thumbnail cache. A live shelf grant is required. A hit skips the cover download and PDF page rendering. A miss uses the remote cover or a first-page JPEG generated after opening the PDF. Only compressed thumbnails are stored in file-protected Caches, up to 512 images, 32 MiB total and 128 KiB each. The cache checks account, device, reset generation, enrollment, source, URL and file and cover versions. A title or progress change preserves the image. Deletion, loss of access and sign-out discard it. An unversioned URL cannot signal a replacement at the same address until the catalog identity changes.

- The selected source controls the network transfer. Orna Cloud requests 1 MiB ranges using the authorized catalog version and X-Orna-File-Version. Reopening validates access, version and length with HEAD. Legacy cloud snapshots are limited to 128 MiB.
- External URLs stream a whole file to disk in one GET without a range probe. A validated copy can be reused after If-None-Match (including weak ETags) or If-Modified-Since. Entries without a validator or marked no-store are never reused. The protected block cache holds 128 MiB for up to 30 days. Larger external files remain temporary. Both external downloads and cloud ranges support documents up to 1 GiB.
- Regardless of network source, WebKit reads only the local or remote blocks requested by PDF.js. The iOS worker looks up individual leaves directly in flat page trees to avoid loading unrelated image blocks. Review this build step on PDF.js upgrades. Layout, fonts, outlines and full-text searches can still require many blocks.
- Once the initial canvas is visible, iOS can render two nearby pages concurrently. In the original PDF layout, completed pages within three positions may keep their canvas, text and highlights for short reversals. Retention never requests extra pages and shares the existing 48-million-pixel budget. Zoom, palette changes and closing the book release obsolete layers. Reflow keeps its existing article window to preserve scroll anchoring.

- Parsed Orna Cloud PDFs with a verified file version can be reused across launches. The private, file-protected Caches directory retains up to 32 PDFs or 256 MiB, evicting the least recently read first. Every reopen still checks the live book and its source permissions. A cloud hit requires an authenticated HEAD on the content endpoint with the same version and length and a matching local SHA-256 checksum. Old servers, missing copies and damaged bytes use the normal download path. Original URLs follow the existing source order and never receive Orna credentials. The Reader gets a separate temporary file. Removing a book, replacing its file, losing access, signing out or resetting the account invalidates the affected copies.

## Reader data and privacy

In a PDF, open **Highlights** to see the read-only list, then tap a reference to jump to the passage. Select text to copy or translate it. The phone shows a bottom sheet. A wide iPad keeps the document beside the panel. Split View can switch layouts while reading. Translation defaults to the app language. Changing the target clears the previous result and requires a new tap to translate. Use **Show original** to return to the passage.

These features use the same endpoints as the extension. Cloud access for the two read operations requires the shared grant change in SwordInfra/swordlab-website#343. CI uses generated PDFs and stubbed replies without production keys. Before distribution, verify real synchronisation and account isolation, selection handles and the system edit menu on both device sizes. Check sign-out during a request, missing configuration, offline reading, and copying and locating a passage after rotation.

The selection and annotation adapters use the same device APIs and PDF identity as the extension. The page cannot choose the account, record key, API origin or model provider.

- **Highlights.** Once the PDF is visible, the bridge can read `GET annotations/{key}` for the confirmed document and its creation time. The native reader hashes the PDF.js fingerprints and original byte length, then compares the response before returning any marks to the page. Read failures and mismatches leave the document readable. A page number, color and rectangles describe each mark. Resolve text excerpts on demand inside the reader and omit uncertain matches. The reader has no annotation write path.
- **Translation.** A user action can submit one selection of up to 6,000 UTF-16 code units and a supported target language. The native app reads the account configuration from `GET translation/config` and sends only the selection and translation instructions to DeepSeek over HTTPS. The PDF, document URL, shelf metadata and Orna token stay out of that request. Never return provider credentials to the page. Do not log user text or provider responses. A replacement selection or a closed reader invalidates the pending result.

Use generated PDFs and a stub model transport for tests. No production account, API key or network model call is required.

### Find in the current document

Open Search and tap an excerpt. The page slider becomes a compact find bar. Use the arrows or Enter and Shift+Enter to step through matches. Tap the query to reopen the excerpts without opening the keyboard. The close button clears the search and leaves the current page visible. The return arrow goes back to the position before the first match. Following a search result or highlight from Reflow temporarily shows the PDF. Returning restores the previous layout and size unless you changed them in Aa.

### Share a bookmark

Drag either system selection handle to adjust the excerpt. Only a PDF body selection uses Orna's toolbar in place of the system menu. Search and page number fields retain normal editing. The web view sends the native menu controller a Boolean scope flag. The excerpt stays in the Reader. Sliding off the bookmark button cancels the tap.

Select text in the original PDF or in Reflow and choose **Bookmark**. Pick a layout, typeface and photograph. English excerpts offer Garamond, Lora, Inter and Caveat. **Layout** controls size, alignment, vertical CJK text, title, date and QR code. Save and share are available in both editing and preview. Tap the card or **Preview bookmark** to see the same artwork at a larger scale. **Edit** keeps the choices, **Reset** restores the initial style, and **Cancel** or **Done** returns to the same passage. Longer excerpts extend the card vertically. If the selection cannot fit, reduce the text size or select less text.

The editor creates a 1080-pixel-wide PNG locally from the selection, book title and Orna artwork. Page numbers, personal notes and account details stay out of the image. Only **Save image** requests permission to add to Photos. **Share** opens the system share sheet, anchored on iPad. With QR enabled the image includes a code for https://swordlab.dev/products/orna/ and the share sheet also receives this fixed website URL. A receiving app may accept only one item. Turning QR off removes both the code and link. Cancelling the sheet leaves the preview open. Closing the reader discards the in-memory card. Check both actions with a generated sample, including denied Photos permission, then return to the book and verify the reading position.

## Checks

```sh
node --test test/pdf-annotations.test.mjs test/reader-highlight-ui.test.mjs test/reader-translation.test.mjs
swift test --package-path ios
bash ios/ModelTests/run.sh
npx playwright install chromium webkit
ORNA_TEST_READER=1 node --test ios/Reader/*.test.mjs
ORNA_TEST_READER=webkit node --test ios/Reader/*.test.mjs
```

On macOS, run `bash ios/verify.sh` to generate the project, compile an unsigned Release build for the device SDK and check the bundled Reader resources in both builds. The script launches the Debug app on temporary iPhone and iPad simulators and runs the Orna scheme tests on each. These exercise the packaged WKWebView bridge with a generated PDF, including restore, metadata, navigation and close. The UI tests also tap the account, sort and resume controls by screen position and relaunch after changing layout and sort. They check recent books, category and status filters, activity details and the empty shelf. Their sample shelf is available only in Debug simulator builds. CI retains light and dark home screenshots of this sample shelf for three days. No account or production data is used by tests.

The download tests use a temporary in-process HTTP listener bound to loopback. It deliberately leaves responses open to test cancellation and size enforcement before end of file. The model tests use the production Swift model with deterministic service and Keychain substitutes. They also type-check it against the real transport.

The [Orna iOS workflow](../.github/workflows/ios.yml) queues Linux Reader tests, iPhone and iPad together on relevant pull requests or manual dispatch. Each Mac compiles the Debug simulator build for its own CPU architecture before booting its temporary device. The iPhone job also checks the unsigned Release app and Share extension. The iPad job runs the macOS Swift package tests. Each device uploads its two screenshots under `ios-home-previews-iPhone` or `ios-home-previews-iPad`. The `simulator` check requires Linux and both devices to pass. This workflow never signs or distributes the app.

For internal acceptance, start at page 42 on desktop, continue to 57 on iPad, reopen on iPhone and turn back to 36. Verify page 36 on desktop. Read on one page for 30 seconds and check the recent list, status and day totals across devices. Leave the reader in the background and confirm the pause. Rename a category on desktop, move a PDF and remove the category. Check the collection counts and filters after each refresh. Repeat after network interruption, device revocation, Pro to Plus downgrade, cloud reset and switching users. Check split view, rotation, large PDFs and CJK text on real hardware before distribution.
