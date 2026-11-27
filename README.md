# Violet Pocket PS1

[Play on GitHub Pages](https://wyu6609.github.io/violet-pocket-ps1/)

A skin-free PlayStation player with keyboard, touch controls, fullscreen, volume, pause and 2× fast-forward. It uses a pinned EmulatorJS 4.2.3 build with the PCSX-ReARMed WebAssembly core. Games and saves you import stay in this browser.

## Set the default game

1. [Create a release](https://github.com/wyu6609/violet-pocket-ps1/releases/new?tag=crash-disc&title=Crash%20Bandicoot) with the tag `crash-disc` on `main`.
2. Attach one Crash Bandicoot CHD, ISO or PBP, or a ZIP/7z containing one image or a CUE and all its BIN tracks. Keep the original filename. CHD is the most compact choice for mobile.
3. Publish the release. The Pages workflow downloads the asset during deployment, converts archived CUE/BIN to CHD, and serves it from the same origin as the player. If you replace an attachment on an existing release, manually run **Actions > Publish PS1 player > Run workflow** if a new build does not start.

The first visit boots Crash Bandicoot when the disc is deployed. Returning players reopen their last game. Before the release exists, **Load disc** opens a local game. Imported games are remembered when storage permits. The emulator uses its built-in BIOS emulation by default. Select a local, region-matched BIOS in **Controls & BIOS** if your game needs it. BIOS files remain on your device.

## Saves

- The player captures an automatic checkpoint every 10 seconds during play. Switching games waits for a successful write. Pausing, hiding the tab, switching apps and locking a phone trigger another checkpoint when the browser signals the transition.
- A backgrounded session stays paused until you choose **Resume**. An abrupt process kill can interrupt the final write. The last committed checkpoint remains available.
- Each disc and BIOS combination has separate manual and automatic slots in IndexedDB. Returning to a game restores its newest intact slot. **Load state** restores your manual save. Clearing site data deletes local saves and imported games.
- Use the same browser, site address and BIOS to continue. A different disc revision gets its own saves.

The bundled Crash disc is about 464 MB. The first visit stores verified 4 MiB parts in IndexedDB. Later visits read the saved parts locally and download only missing parts. The disc library shows whether the full disc was saved. When space is limited, the player can use temporary parts for that session and reserves space for checkpoints when the browser reports a quota. Clearing site data removes both the disc and saves. Loading the website itself still requires a connection.

## Development

Serve `site/` via localhost or HTTPS. Development loads the pinned engine from the EmulatorJS CDN. The Pages build packages the same engine with the site. No frontend build or package install is required.

The browser smoke test runs an original PS-X executable on the actual core, checks game RAM across a save and load, and exercises per-game switching, reload, background events and storage failure. The test program runs only in the test browser.

[EmulatorJS 4.2.3 source and license](https://github.com/EmulatorJS/EmulatorJS/tree/v4.2.3) · [PCSX-ReARMed source and license](https://github.com/EmulatorJS/pcsx_rearmed) · [EmulatorJS core build scripts](https://github.com/EmulatorJS/build)

## Offline play, backups, and recovery

Open the player online and wait for **Ready offline** before disconnecting. The browser stores the player and its pinned core in Cache Storage and keeps disc parts in IndexedDB. Browser data removal or storage eviction can remove them. Imported discs and local BIOS files must also be present on the device.

**Export save** downloads the current position as a `.vps1save` file. On another device, open the same game with the same core and BIOS, then choose **Import save**. The player checks the file before asking to restore it. Import replaces the current autosave and preserves the manual slot.

**Autosave history** lists up to three earlier checkpoints per game and BIOS, spaced at least five minutes apart. The current autosave still updates every ten seconds while playing and when the page is backgrounded. Boot tries the newest readable checkpoint, including history.

Open **Diagnostics** to see disc downloads, offline readiness, the last checkpoint, estimated site storage, and the latest error. **Copy report** includes recent events. The latest error is retained for the browser tab; ROM, BIOS, and save contents are excluded.

## Copyright and game distribution

Violet Pocket PS1 is an independent PlayStation emulator project built on EmulatorJS and PCSX-ReARMed. The public `crash-disc` release contains Crash Bandicoot, and the GitHub Pages player downloads that disc on first launch. The player uses built-in BIOS emulation by default. Disc images and optional BIOS files you import from your device stay in your browser.

EmulatorJS and PCSX-ReARMed are distributed under their respective open-source licenses. The game and any proprietary BIOS remain subject to their respective copyrights. If you republish the Crash Bandicoot release or host its disc data in your own deployment, confirm that you have permission to distribute the game to the public.
