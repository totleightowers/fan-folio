# Fan Folio v6 Preview

## Try it alongside v3

[Download Preview alpha.6](https://github.com/totleightowers/fan-folio/releases/download/v6.0.0-alpha.6/fanfolio.apk). If you already use Preview, install the APK over your current Preview and skip the import. The new icon shows an open book under a gold star.

For a first install, follow these steps.

1. In v3, open **Settings → Library & backup → Back up library**. Keep this file.
2. Install the preview APK and open **Fan Folio Preview**. Its Android package is `org.fanfolio.v6preview`.
3. On the first screen, choose **Import your library** and pick the backup. Leave v3 installed. The preview has separate storage, settings and sign-in. The first preview import pauses copied jobs and disables automatic downloads.
4. Back up Preview separately before removing it. Changes in Preview do not sync back to v3. Choose a different backup filename to keep both copies.

### Importing a large backup

Update Preview in place. If the library already opens, you do not need to import it again. On the welcome screen choose **Import your library** and keep Preview open while it works. Leave enough free space for the backup copy plus database updates.

The import screen shows elapsed time and bytes copied. A percentage appears when the file provider reports a size. Checking, preparing and opening the database are separate stages after copying reaches 100%. These stages can take several minutes. A failed import leaves a message on screen. After an interrupted first copy, reopen Preview and select the same original backup to start again.

### Resuming after an import

Preview uses the saved scroll offset from a v3 backup when opening a chapter. A different font or screen width can move the text around that point. After reading in v6, Preview also remembers the paragraph so it can follow layout changes.

A full library merge keeps reading positions already on this device. **Transfer preview reading data** accepts a newer position only if the chapter exists here. Notes and visits for existing works can still transfer independently. Transferring the same backup again keeps each visit once.

## Read several works

Tap a saved title to read or reuse its tab. Tap **Details** to see the summary first. To keep browsing, open the work’s **⋯** menu and choose **Open in background**. Tap the numbered button for open works, pinning, reordering, closing and reopening. On tablets, use the tab strip or the reading sidebar. The default startup setting reopens the last active reader if you left the app while reading.

Preview asks the reader to save your place when Android pauses it. If Android reclaims the reader window, Preview can rebuild it from the saved workspace. If the window crashes, Preview opens Home so you can choose which saved tab to reopen. A second failure within 30 seconds offers **Reopen** to avoid a crash loop.

The percentage and slider show progress through all published chapters, weighted by word count when available. Drag to preview the destination chapter and release to jump there. For an archived chapter, the slider stays within that copy.

The reader's **⋯** menu offers bookmarks, notes, position history, focus mode and comparison on wide screens. Select a passage to highlight it. Use the dock's magnifying glass to find text across chapters and close Find to return to your place. Private reading keeps the work out of tabs, local visits, progress and reading statistics. Explicit online actions still use the signed-in account.

## Browse and customise

- **Explore** starts with your local library. The AO3 tab shows your sign-in state and uses the same request queue as downloads. A countdown appears while AO3 requests are spaced out. Results respect removals and author blocks, including the library rule for collaborations. Changing accounts clears the previous search.
- Choose **Read** or **Background tab** to save a local copy and open it. Works marked **Saved** reuse the local copy. Background tabs keep your current place until you switch.
- Use a work’s **⋯ → Choose cover image** to set artwork. Preview stores the resized cover with your library. Choose **Restore illustrated cover** to remove it.
- Use **Collections** to make shelves. Apply your filters and select **Save collection** for a smart collection. The collection editor controls shelf order, sort and display.
- **Appearance & layout** controls interface and reading colours, the dock, presets, tab behaviour, cover size and Home shelves. The Android preview starts in Charcoal on a fresh install. Pick a separate page colour such as Linen for light prose.
- **Statistics** and the yearly view use local reading activity recorded from v6 onward. Word counts and time remaining are estimates. The opt-out is under Appearance.

## Development and release

Run `bash android/build.sh` for a local preview and verify the generated package name before installing. Alpha, beta and release candidate builds use the preview package. The stable package is reserved for a stable v6 version. Keep the stable signing key and verify upgrades on a copy of a production library before shipping.

SQLite holds personal records, including the workspace, chapter anchors, collections, annotations, artwork and daily reading activity. **Transfer preview reading data** merges personal records, visits and newer progress for existing works without replacing stable text, queued downloads or account details. Back up both databases before testing a transfer. Reading preferences are device-local.

## Alpha.6 performance and upgrade checks

On a private 2.5 GB library copy, the median time to the Home reading card fell from 2,249 ms in alpha.5 to 509 ms in alpha.6. Library rows appeared in 106 ms after a tap, down from 130 ms. Chapter text took 195 ms versus 187 ms in alpha.5. These are ten fresh Chromium sessions per build on the local server. Timing ends on the first animation frame with the requested content present. Android startup and a larger library still need measurements on a device.

The [Android 15 upgrade rehearsal](https://github.com/totleightowers/fan-folio/actions/runs/51698287809) passed with two synthetic libraries. The released alpha.6 APK updated alpha.5 alongside v3.25.0. The emulator displayed each library's own title and preserved chapter text, reading position, visits and the Preview note across cold starts. The test also checked a landscape restart. For the stable upgrade simulation, the runner signed a copy of v3 and a v6 build with a temporary key, updated the copy, and verified both libraries again. This workflow cannot publish a release.

## Remaining checks before stable

The automated tests exercise the SQLite merge, the native transfer and recovery logic, and the shared interface. Browser tests use a simulated archive connection. Run the device checks with separate backup files, keeping the original v3 installation and library intact.

| Area | Automated coverage | Still to verify on Android |
| --- | --- | --- |
| Installation and upgrade | Signed Preview update alongside v3 and simulated stable upgrade on Android 15 | Repeat with a production-sized test library and the final release candidate on a physical device. |
| Large libraries | Large streamed copies, incomplete files and database merges | Back up and restore a production-sized copy through the device file picker. Compare works, notes, covers and places. Check interrupted imports. |
| Transfer | Repeated transfers, missing chapters, conflicting places and visits | Transfer between two test copies. Confirm that the newer place wins and text, jobs and sign-in stay intact. |
| Reading | Tab order, pins, paragraph restoration, private reading and renderer recovery | Test a full Android process stop, low memory, rotation and returning during downloads. Verify that closing Find restores the original place. |
| Covers | Choose, reload, reject a damaged image and reset | Try the system picker, including cancellation and a large photo. |
| Explore | Signed-in responses, filtering, pagination, background tabs, waiting and account reset | Search while signed in, open a restricted work, check saved offline reading and sign out. |

Keep v3 stable until the device checks and upgrade rehearsal are complete. Read-aloud remains outside the v6 plan.
