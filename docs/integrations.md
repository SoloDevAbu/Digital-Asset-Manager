# Collect assets locally

Open a library, then choose **External integrations** next to Import. Press Ctrl+V (Command+V on Mac) outside a text field, or choose **Paste files or image**. On a board, use the clipboard button for system files or screenshots. Ordinary paste still accepts board objects and PNGs. Copied files use the local OS file list, up to 1,000 regular files. Pasted pixels become a PNG up to 16 megapixels and 8,192 pixels per side. Paste into a folder or collection assigns newly imported items there. Existing duplicates remain unchanged.

From the selection bar, use **Copy image** for an editable raster, **Copy managed paths**, or **Reveal managed file**. Drag the dotted grip and hold while copies are prepared. A recipient can move or edit the verified temporary copies without changing managed originals. Finish copying before the next drag or library switch. Use Export for durable linked files, selections above 100 or over 1 GiB. Drag support depends on the receiving app, the compositor and the OS. Do not grant additional permissions if the recipient rejects a drop.

## Install the development connector

Use the matching **collect** artifact from the same commit as the desktop build. Extract it to a stable location in your own account, keeping COLLECT-NOTICES.txt. Linux's archive also includes the three independent extension ZIP files, usable on all three operating systems. The host is a separate executable, launched only by the browser. Installation is per user. No administrator account or service is needed.

| Platform | Registration | Example in the extracted directory |
| --- | --- | --- |
| Windows x64 | HKCU Software under Google Chrome, Microsoft Edge or Mozilla NativeMessagingHosts | ` .\dam-connector.exe install edge` |
| macOS ARM64 | ~/Library/Application Support under Google/Chrome, Microsoft Edge or Mozilla | `chmod +x dam-connector && ./dam-connector install firefox` |
| Linux x64 | XDG config under google-chrome, microsoft-edge or chromium, Firefox under ~/.mozilla | `chmod +x dam-connector && ./dam-connector install chrome` |

Choose **chrome**, **edge**, **firefox** or **chromium** as the final argument. Restart the browser after installation. Use **repair** instead of **install** after moving the executable. Use **remove** for each browser before deleting the connector. Remove the extension in that browser and disconnect in the desktop. Browser policy, app sandboxes, OS signing gates and managed profiles may prevent loading unsigned builds or reaching a native host. Respect those restrictions.

| Browser | Load locally | Configure shortcuts |
| --- | --- | --- |
| Chrome 127+ | Extract dam-chrome.zip. In chrome://extensions enable Developer mode and Load unpacked from the folder containing manifest.json. | chrome://extensions/shortcuts |
| Edge 127+ | Extract dam-edge.zip. In edge://extensions enable Developer mode and Load unpacked. | edge://extensions/shortcuts |
| Firefox desktop 140+ | Extract dam-firefox.zip. In about:debugging → This Firefox → Load Temporary Add-on, choose manifest.json. Reload after restarting Firefox. | about:addons → gear → Manage Extension Shortcuts |

In the desktop enable **Browser capture** for the current session. Pin **Collect**, open a regular HTTP(S) page and use the toolbar or Alt+Shift+D. Click the connection indicator to retry. Enable only for a trusted browser profile. Connection ends when you change libraries or close the app.

* **Website** saves a visible-page image with attribution. **Viewport** saves only the screenshot and any description or tags you enter. **Region** crops the captured pixels from the preview. It does not scroll or reconstruct the full document.
* **Images** lists up to 1,000 distinct loaded HTTP(S) image addresses from the main document. Filter by intrinsic dimensions and filename extension. Select all applies to the filtered list. The final format comes from the MIME type and signature. Broken, lazy, embedded, background, restricted and cross-origin images may be unavailable. Use a permitted viewport capture where appropriate.
* Right-click a page or image for a direct action. In **Description & preferences**, opt into quick save and save once. Confirmed tags and up to three recent destination pairs are reused for this desktop session. Cross-site images can require interactive optional permission. If host access or anonymous download is unavailable, saving fails. Revoke optional grants in browser settings.
* Keep the popup open until completed. Cancel stops further items and interrupts uncommitted chunks. A submitted item may complete. A timeout can leave the result uncertain. Repeating the save safely checks the digest. The popup lists the first 150 folders and collections in name order for each type.
* Use JPEG, PNG, WebP or GIF up to 24 MiB per browser item, 32 megapixels and 16,384 pixels per side. Filenames are normalized. Capture time is the asset's Added date. Source is editable in the Inspector. Title, domain and sanitized direct image link accompany the description. Clear the source before saving to omit automatic attribution. Review the filename, description and visible pixels too. Remove stored attribution in the Inspector by editing both source and description. No rights are inferred.

## Watch a folder

Set optional extensions (comma separated, exclusion wins), tags, logical folder, collection and recursion before choosing a native directory. Check **Import existing files** for a backfill. Use up to eight non-overlapping external folders. Choose a narrow source. Keep it separate from the library, app settings, temporary files and export destinations. A folder containing the current library or app settings is rejected. Pause and resume per folder. Edit saves new defaults for future events. Remove forgets the rule. Files in the library and source are retained. Activity is bounded to 30 entries in the current session.

Native notifications run only for enabled rules in the open library. A burst is coalesced, then size and modification time must stabilize across 950 ms. Waiting files are rechecked before each 64-file batch. The importer also checks for changes while copying. Prefer atomic renames from .part or .crdownload for long downloads. A writer pausing with a valid intermediate file cannot always be distinguished from a completed file. A catch-up traversal (up to 64 levels) uses creation or modification time and a local bookmark at open, resume and event overflow. Unavailable folders and busy libraries retry with backoff. Some removable drives and network filesystems lose events or preserve old timestamps. Re-select **Import existing files** to reconcile. Symlinks, managed trees, temporary names and incomplete downloads are excluded. No delete or rename synchronization occurs.

## Privacy and implementation

No server, browser history permission, clipboard listener, telemetry, persistent content script or network listener is required. Browser actions use activeTab and on-demand isolated scripts. Image downloads omit credentials and referrers and reject HTTP redirects. No private tabs. Drop URL credentials, queries and fragments. URLs can still contain private path segments, and screenshots may contain sensitive content. Review before saving. Original files may retain embedded metadata. Browser-local preferences contain tags and opaque destination IDs. Page context for a menu click lives in extension session memory and expires for use after five seconds.

The registered host com.solodevabu.dam allowlists Chromium ID ddooojiaemlilfgofbafijnkdbglcmaa and Firefox ID collect@solodevabu.local. The host checks browser launch arguments and accepts version 1 length-prefixed JSON only. Frames are capped at 320 KiB, with 192 KiB acknowledged chunks, one producer and a 45-second idle deadline. Requests use random names, a new session nonce, user-private ~/.dam-bridge-v1 and atomic publication. Only pending requests wait for replies. An opt-in desktop watcher verifies length, signature, dimensions, destinations and session. The running desktop reserves the existing import lease and writes attribution and tags in the asset transaction. Temporary files are removed on transfer completion, disconnect or next enable after a crash. Browser ID checks depend on the browser and the integrity of the local account. They cannot authenticate against another program already running as you. Treat unpacked code and the connector like other trusted local programs.

Watch rules use the current device registration key. After upgrading from path-only rules, copying or relinking, select the external folders and destinations again. Browser capture requires a fresh connection. See [Library Manager recovery](portable-storage.md).

## Build and verify

Use the pinned pnpm installation from the desktop project. Building the extensions does not require a desktop build.

```bash
pnpm extensions
cargo test --manifest-path connector/Cargo.toml --locked
cargo build --manifest-path connector/Cargo.toml --release --locked
pnpm test:rust integrations
```

ZIPs are in extensions/dist. The host is in connector/target/release. On isolated Linux with Xvfb, D-Bus, Python with Pillow, Chromium and the repository's Playwright, use `bash extensions/check.sh --fixture-actions`. This loads the packaged Chromium service worker and checks Native Messaging with a disposable Rust test catalog. Popup actions then use deterministic browser API fixtures. With no flag the test tries an actual X11 shortcut. On machines where loading unpacked extensions is disallowed, `--adapter` exercises the packaged scripts on an isolated loopback fixture without loading an extension. It uses the real host and desktop import path. Add `--soak` for full 100 and 1,000 item saves, duplicates and a separate 1,000-file watch burst. Compare the release import and board-lab workloads in docs/development.md. Check the actual browser popup, authorization prompts, screenshot fidelity, shortcut conflicts and drag recipients separately on each target.

### Concurrent release probe on Linux

Use the same release build with custom-protocol and bench-ui as the board benchmark. Use a fresh, disposable 100K photos fixture, Pillow, psutil, the repository runner and a release connector. From the project root run the following with a new fixture path.

```bash
cargo build --locked --release --manifest-path src-tauri/Cargo.toml --features custom-protocol,bench-ui
python scripts/collect-bench.py /tmp/dam-fresh-100k connector/target/release/dam-connector
```

The isolated home and active library are temporary test inputs. The probe streams 1,000 generated PNGs through one real native host while scrolling the desktop grid and running board gestures at 100, 1,000, 5,000 and 10,000 objects. It checks progress during interaction, all 1,000 source digests and foreign keys. Compare the frame intervals, process CPU, RSS and PSS with board-soak. It exercises the stdio boundary directly. Browser permission prompts and the image picker are separate tests. The Linux extension harness also checks real clipboard pixels and local file references on its private Xvfb display.

During an import burst the UI coalesces catalog invalidations over 240 ms. SQLite busy retries are bounded to acquiring the writer or starting a transaction. A committed mutation or file publication is never replayed by that retry. If contention persists, finish the competing operation and retry the rejected item. Browser capture requires opt-in again after a library switch.

### Dependencies and distribution

WXT provides packaging, hot reload and framework scaffolding. webextension-polyfill wraps callback-style APIs. The supported MV3 versions already expose promises for the APIs used here. This project uses the existing TypeScript compiler, shared scripts, two small background adapters and Python ZIP tooling. It ships no third-party extension framework. The committed Chromium public key stabilizes development IDs and is not a signing credential.

Rust uses notify 8.2.2 (CC0) for OS events, drag 2.2.0 (MIT option) for copy-mode native drags, existing arboard with image support, dirs, url and existing image and staging libraries. The locked connector and desktop additions permit commercial distribution subject to their notices. Include COLLECT-NOTICES.txt with every host and desktop redistribution, alongside existing notices. It contains the applicable permissive, Unicode and MPL terms and the source location for unmodified option-ext. Keep that source available under MPL-2.0, publish changes to covered files under MPL if modified, and retain attribution and disclaimers. No browser store publication or signing is included.
