# Fan Folio v6 Beta 2

## Try it alongside v3

[Download the Beta 2 APK](https://github.com/totleightowers/fan-folio/releases/download/v6.0.0-beta.2/fanfolio.apk). If you already use Preview, install the APK over your current Preview and skip the import. The icon shows an open book under a gold star.

For a first install, follow these steps.

1. In v3, open **Settings → Library & backup → Back up library**. Keep this file.
2. Install the preview APK and open **Fan Folio Preview**. Its Android package is `org.fanfolio.v6preview`.
3. On the first screen, choose **Import your library** and pick the backup. Leave v3 installed. The preview has separate storage, settings and sign-in. The first preview import pauses copied jobs and disables automatic downloads.
4. Back up Preview separately before removing it. Changes in Preview do not sync back to v3. Choose a different backup filename to keep both copies.

### Chapter search after a library merge

Beta 2 fixes a search problem after merging a backup into an existing library. When a chapter changed or disappeared, searching for old words could still return that chapter. Full merges now rebuild chapter search from the current text.

If you see stale results from an earlier merge, pause downloads, finish any EPUB imports and choose **Settings → Library & backup → Repair chapter search → Rebuild chapter search**. Leave Preview open until it finishes. The repair works offline and can take several minutes on a large library. It only changes the search index. You can skip this step if your searches work normally.

If the database check detects this specific index error during import, Preview repairs the temporary copy and checks it again. The original backup stays untouched.

### Repairing earlier EPUB imports

In Preview, open **Settings → Library & backup → Repair EPUBs**. This checks older local imports for a linked AO3 title page and a matching sequence of chapters. It works offline from the saved books. You can run it again safely.

When the library already has a downloaded copy, it stays in the reader and the EPUB appears under **Earlier versions**. Otherwise the corrected EPUB becomes the readable copy. The repair moves reading places, annotations, visits, tabs and collection memberships to the AO3 work. If both copies have reading progress, the later chapter wins, with ties going to the existing AO3 entry.

New imports recognize this layout automatically. The chapter list skips the title page and standalone note pages. Opening and closing notes stay with the story. Unrelated EPUBs and books without a verified work link are left alone by the repair.

### Importing a large backup

Update Preview in place. If the library already opens, you do not need to import it again. On the welcome screen choose **Import your library** and keep Preview open while it works. Leave enough free space for the backup copy plus database updates.

The import screen shows elapsed time and bytes copied. A percentage appears when the file provider reports a size. Checking, preparing and opening the database are separate stages after copying reaches 100%. These stages can take several minutes. A failed import leaves a message on screen. After an interrupted first copy, reopen Preview and select the same original backup to start again.

### Resuming after an import

Preview uses the saved scroll offset from a v3 backup when opening a chapter. A different font or screen width can move the text around that point. After reading in v6, Preview also remembers the paragraph so it can follow layout changes.

A full library merge keeps reading positions already on this device. **Transfer preview reading data** accepts a newer position only if the chapter exists here. Notes and visits for existing works can still transfer independently. Transferring the same backup again keeps each visit once.

## Download queue

Alpha.11 shows which jobs are running, how many are waiting and the countdown between queued AO3 requests. The time spent downloading and saving a work counts toward that interval. AO3 rate limits still pause the queue.

A subscribed-author check waits behind the current job before scanning more pages. The lightning bolt lets a waiting job share turns with the current one. Pause the current job to give the next one priority. Each WIP counts as checked when its download, comparison or skip finishes. Reading an author's list can add many pending works without increasing the download count.

Preview updates the existing download notification as the count changes. If Android stops the app and refuses to restart the download service, Preview keeps the queue and posts **Downloads interrupted** when notifications are allowed. Open Preview to resume. The normal AO3 request spacing still applies.

## Opening an AO3 link

When you open a work or chapter link in Preview, **Downloading story** shows the source and current step. The story details open automatically after saving. Use **Back** to return to the chapter you were reading.

Choose **Stay here and keep downloading** to read on without switching. Preview saves the work to Library and confirms when it finishes. If a download fails while the panel is open, the link stays in **Add to your library** for retry or sign-in.

## Import recommendations

Share a public X/Twitter post to Preview or paste its link under **+ → Add link**. Alpha.10 removes the 100-check limit for threads and reply pages. Preview uses FxEmbed to collect AO3 links in public quotes and read the author's replies when a list branches. It follows linked threads through level four and continues through level six for the original author's nested lists. The shared thread counts as level one.

Large lists can take time. You can pause or stop a scan in Downloads. Downloads flags partial results if posts are unavailable, a service limits requests or more than 256 t.co links need expanding. To revisit a list scanned on an older build, share the post again. Preview skips works you already have.

If you have a plain text list, choose **+ → Import AO3 links**. Select a file up to 1 MB with one AO3 work URL per line, review the count and tap **Queue downloads**. Preview skips duplicates, works already saved and works you previously deleted.

## Read several works

Tap a saved title to read or reuse its tab. Tap **Details** to see the summary first. To keep browsing, open the work’s **⋯** menu and choose **Open in background**. Tap the numbered button for open works, pinning, reordering, closing and reopening. On tablets, use the tab strip or the reading sidebar. The default startup setting reopens the last active reader if you left the app while reading.

Preview asks the reader to save your place when Android pauses it. If Android reclaims the reader window, Preview can rebuild it from the saved workspace. If the window crashes, Preview opens Home so you can choose which saved tab to reopen. A second failure within 30 seconds offers **Reopen** to avoid a crash loop.

The percentage and slider show progress through all published chapters, weighted by word count when available. Drag to preview the destination chapter and release to jump there. For an archived chapter, the slider stays within that copy.

Focus and side-by-side reading keep the same paragraph in view, including inside nested EPUB sections. Narrowing the window to phone size closes comparison and leaves the other work in its tab. The progress bar shortens its labels to fit the space available. Find stays accessible even with the controls at the top.

The reader's **⋯** menu offers bookmarks, notes, position history, focus mode and comparison on wide screens. Select a passage to highlight it. Use the dock's magnifying glass to find text across chapters and close Find to return to your place. Private reading keeps the work out of tabs, local visits, progress and reading statistics. Explicit online actions still use the signed-in account.

## Browse and customise

- **Explore** starts with your local library. The AO3 tab shows your sign-in state and uses the same request queue as downloads. A countdown appears while AO3 requests are spaced out. Results respect removals and author blocks, including the library rule for collaborations. Changing accounts clears the previous search. A late response from the previous Explore session cannot save a new copy or reopen the tab. Previously saved works stay in your library after sign-out.
- Choose **Explore → AO3** to search by title, author, fandom, relationship or word count. Select a completion status and sort by date updated, words, kudos, bookmarks, comments or hits. **More filters** includes characters, additional tags, crossovers, single chapters, kudos and update dates. Previous and Next keep the submitted search until you select **Search AO3** again. **Clear** cancels a queued search and resets the form.
- Choose **Read** or **Background tab** to save a local copy and open it. Works marked **Saved** reuse the local copy. Background tabs keep your current place until you switch.
- Use a work’s **⋯ → Choose cover image** to set artwork. Preview stores the resized cover with your library. Choose **Restore illustrated cover** to remove it.
- Use **Collections** to make shelves. Apply your filters and select **Save collection** for a smart collection. The collection editor controls shelf order, sort and display.
- **Appearance & layout** controls interface and reading colours, the dock, presets, tab behaviour, cover size and Home shelves. The Android preview starts in Charcoal on a fresh install. Pick a separate page colour such as Linen for light prose.
- **Statistics** and the yearly view use local reading activity recorded from v6 onward. Word counts and time remaining are estimates. The opt-out is under Appearance.

## Development and release

Run `bash android/build.sh` for a local preview and verify the generated package name before installing. Alpha, beta and release candidate builds use the preview package. The stable package is reserved for a stable v6 version. Keep the stable signing key and verify upgrades on a copy of a production library before shipping.

SQLite holds personal records, including the workspace, chapter anchors, collections, annotations, artwork and daily reading activity. **Transfer preview reading data** merges personal records, visits and newer progress for existing works without replacing stable text, queued downloads or account details. Back up both databases before testing a transfer. Reading preferences are device-local.

## Beta checklist

Beta 2 updates the same Preview app and keeps its separate library. The stable v3 installation stays in place.

The automated checks below passed. Two hands-on checks remain open for the beta period. The physical-device measurements and live AO3 results have yet to be recorded.

- [x] Queue the reader's independent database queries together and load the chapter with the work. Cover missing chapters, stale navigation, private reading and saved tabs in automated tests.
- [x] Add completion, advanced filters, sorting, paging and cancellation to Explore. Test account changes and request spacing with simulated AO3 responses.
- [x] Use Find to move from chapter 2 to chapter 1, close Find and verify chapter 2 returns. Reopen the same chapter after a process stop and rotation on Android 15. Preserve the pinned background tab, tab order and visit count in the [emulator rehearsal](https://github.com/totleightowers/fan-folio/actions/runs/53300996366/job/165066574521).
- [x] Handle a cancelled or unavailable Save dialog. Retain the previous successful backup timestamp and let the reader retry.
- [x] Import, transfer the same reading data twice, cancel and retry Save, then restore the exported file on Android 15. The [signed Beta 2 test](https://github.com/totleightowers/fan-folio/actions/runs/53300996366/job/165066574190) checked both databases for integrity, unchanged local text, both notes, the newer position, one copy of each visit and the original paused download despite a different queue in the incoming library.
- [x] Cancel the [Android cover picker](https://github.com/totleightowers/fan-folio/actions/runs/53300996366/job/165066574558), then select a synthetic 4096 × 3072 PNG. Verify the saved 360 × 540 JPEG, reopen Beta 2 and restore the illustration.
- [x] Stop [signed Beta 1 during an import](https://github.com/totleightowers/fan-folio/actions/runs/53298349660/job/165058267856) after 512 KiB of a 128 MiB test file. Reopen, verify that the partial file is gone and check the original database, chapter, offset and note before transferring reading data from the same file.
- [x] Retry a [full import after interruption](https://github.com/totleightowers/fan-folio/actions/runs/53300996366/job/165066574505) in signed Beta 2. Confirm the saved place survives, previous versions remain readable and only the current chapters match search. Import a backup with obsolete search entries, compare the source file byte for byte, run the repair from Settings and verify text, position, search results and SQLite integrity.
- [x] Fix clipped sort and completion options on narrow phones and tablets in alpha.9.
- [x] Verify [background download recovery on Android 15](https://github.com/totleightowers/fan-folio/actions/runs/53299430763) after a critical memory warning and either WebView renderer loss or app process death.
- [x] Review reader feedback and the phone and tablet layouts in Linen and Charcoal. Check 320, 390, 832 and 1225 pixel widths, 19 and 34 pixel text, top and floating controls, comparison, Find and reopening at the saved paragraph.
- [x] Exercise a [simulated signed-in session on Android 15](https://github.com/totleightowers/fan-folio/actions/runs/53299430763/job/165061680773). The test uses the real WebView cookie store and simulated archive responses. It checks that a reading-data transfer preserves the signed-in session, that both search and download send the test cookie, that a cold start reopens the saved story offline and that a search after sign-out and restart sends no session cookie.
- [ ] Test the production-sized library on a physical device. Measure startup, opening a long chapter and switching tabs. Check interrupted imports, memory pressure and active downloads.
- [ ] Verify a live signed-in AO3 search, a restricted work, offline reopening and sign-out.

### Device checks during beta

Use a copy of the library and keep the original backup untouched. Record the Preview build, device, Android and WebView versions and free storage. Keep titles, account details and cookies out of reports.

1. **Library and reading.** Compare the work count and a few known notes, covers and reading positions before and after import. Time cold launch to usable Home, opening a long chapter and switching between two open tabs. Repeat each five times, recording the median and slowest result. Record whether the first tap gets immediate visual feedback.
2. **Interruption and recovery.** In a disposable Preview installation, interrupt a second import during copying. Reopen and verify the existing library before retrying. Start downloads with a chapter open and a second tab pinned. Background the app, use other apps under memory pressure, then return. Check progress, the same chapter, tab order and duplicate downloads. Record any **Downloads interrupted** notification and whether reopening resumes the job.
3. **Live Explore.** Sign in to AO3 in Preview. Search for a restricted work that has no saved copy. Open it and let the download finish. With networking off, close and reopen Preview and read another chapter. Restore networking, sign out, reopen Preview and check for **Public works**. Repeat the search and verify that the restricted result is absent. The saved copy should remain readable from Library.

### Performance and upgrade checks

For alpha.13, ten fresh Chromium contexts after one warm-up used an isolated 2.5 GB library copy on the local server. At 1225 × 1100 the median time from navigation to the first Home reading card was 550 ms. Opening a tab with a synthetic 1,000-paragraph chapter (about 50,000 words) took 298 ms. Switching to a 60-paragraph chapter took 57 ms and switching back took 150 ms. Tab timings run from tap to the first frame with the expected paragraph. This measures the browser and local server. The Android bridge, device storage and 11 GB library still need a separate run.

On a private 2.5 GB library copy, the median time to the Home reading card fell from 2,249 ms in alpha.5 to 509 ms in alpha.6. Library rows appeared in 106 ms after a tap, down from 130 ms. Chapter text took 195 ms versus 187 ms in alpha.5. These are ten fresh Chromium sessions per build on the local server. Timing ends on the first animation frame with the requested content present. Android startup and a larger library still need measurements on a device.

In a separate comparison of alpha.6 and alpha.7, the median time from tapping a book to seeing its first paragraph was 114 ms and 106 ms respectively. Each build ran 12 times in alternating order after warm-up, with a synthetic 30-work library and an 850 × 1080 Chromium viewport. These timings do not measure the Android database bridge.

The [Android 15 upgrade rehearsal](https://github.com/totleightowers/fan-folio/actions/runs/53300996366/job/165066574521) installed the signed Preview releases in order from alpha.5 through alpha.8, then alpha.14, Beta 1 and Beta 2. The emulator kept the two synthetic libraries separate across cold starts and rotation. It checked titles, text, reading positions, visits and the Preview note. For the stable upgrade simulation, the runner signed a copy of v3.25.0 and a v6 build with the same temporary key, updated the copy and verified both libraries again. The published v3.25.0 and Beta 1 APKs also passed a separate signing certificate comparison. The rehearsal cannot publish a release.

### Background downloads

Two fresh Android 15 emulators each started a two-story download with chapter 2 open in the reader. The test sent a critical memory warning, pressed Home and terminated either the WebView renderer or the app process during the second request. Both queues finished in the background. Only the interrupted request repeated. The service released its wake lock and stopped. Both databases passed integrity checks, with the two expected chapters, no duplicate versions and the original reading visit. Reopening restored chapter 2, tab order and the pinned tab.

The workflow builds a temporary APK with an offline HTTP interceptor for synthetic stories. The download queue, Android service and SQLite storage run as usual. The test injects the warning and interruptions. Actual memory exhaustion, battery restrictions and the 11 GB library still need device testing.

In the [alpha.13 renderer recovery check](https://github.com/totleightowers/fan-folio/actions/runs/52214403179/job/161465520654), both downloads finished in the background. On return, the rebuilt WebView displayed the saved second chapter. The [upgrade rehearsal](https://github.com/totleightowers/fan-folio/actions/runs/52213848985) also covered EPUB repair, duplicate handling and the earlier signed Preview document picker round trip.

In the [alpha.13 Android process recovery check](https://github.com/totleightowers/fan-folio/actions/runs/52214403179/job/161465520775), Android refused to restart the foreground service after process death. Preview reported an interruption and stopped without crashing or taking a wake lock. Reopening resumed the queue. Only the interrupted request repeated. The database, active chapter, pinned tab, tab order and visit count passed verification.

## Remaining checks before stable

Two hands-on checks remain during beta, covering a production-sized library on a physical device and a live AO3 session. The final upgrade rehearsal follows with the release candidate. Keep separate v3 and Preview backups. Use a spare device or test profile for destructive scenarios, leaving the original installation and library intact.

| Area | Automated coverage | Still to verify on a physical device |
| --- | --- | --- |
| Installation and upgrade | Signed Preview updates through Beta 2 alongside v3 and a simulated stable upgrade on Android 15 | Rehearse both package paths with the candidate code and a production-sized test library. |
| Large libraries | 11 GiB simulated stream, incomplete files, interrupted Android import and retry, search repair and a small picker round trip | Back up and restore a production-sized copy through the device file picker. Compare works, notes, covers and places. Check interrupted imports. |
| Transfer | Repeated transfers, missing chapters, conflicting places, overlapping visits, different paused queues and a simulated signed-in transfer | Transfer twice with a paused job and an active sign-in. Check the original job and session, the newer place and a single copy of each visit. |
| Reading | Tab order, pins, nested EPUB paragraphs, Find, focus, comparison, private reading, renderer recovery and Android 15 process restart and rotation | Test low memory, rotation and returning during downloads. Search in a different chapter, close Find and check the original paragraph. |
| Covers | Android picker cancellation, 12 MP PNG, reload and reset. Browser test for damaged images. | Try a large camera photo and check its orientation and crop after reopening. |
| Explore | Simulated signed-in Android search, offline restart, sign-out, late responses, filtering, pagination and background tabs | Search while signed in, open a restricted work, check saved offline reading and sign out. |

### Release candidate rehearsal

1. Install the signed release candidate over the latest beta. Confirm the Preview library, open tabs and notes survive and that v3 still opens its own library.
2. On a separate test device, install v3 with a library copy. Rehearse its in-place update with a private build of the same candidate code using the stable package ID. Both installations must use the same signing key. A Preview APK always installs separately.
3. Check the existing text, reading positions, queue and sign-in. Transfer a separate Preview backup twice and compare the results with the table above. Confirm both original backups remain usable.

Keep v3 stable until the device checks and upgrade rehearsal are complete. Read-aloud remains outside the v6 plan.
