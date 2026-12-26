# Standalone 3D export and Windows player

Schema 93 [prefab placements](PRODUCTION-WORK.md#build-a-linked-prefab) reach the
player as ordinary authored nodes. The exporter omits the template library and includes
3D dependencies used by live nodes. Hidden spawn roots and their descendants
travel with the game. The offline player reconstructs their runtime copies from ordered
progress records without reading scene source files. The package format is unchanged.

<!-- describes: src/electron/GamePackageExport.ts, src/player3d, src/runtime/PackageProfile.ts, src/app/ElectronAPI.ts, scripts/package-game.js, scripts/playerExeEvidence.js, scripts/check-player-exe-evidence.js, scripts/packageSignature.js, scripts/check-package-signature.js, scripts/check-world-partition.js, scripts/smoke-player.js, scripts/smoke-player-blockout.js, scripts/smoke-player-acceptance.js, scripts/smoke-player-startup.js, package.json -->
<!-- Reviewed 2026-12-19. Version tags now package the editor. Standalone game packaging and its Windows acceptance requirements are unchanged. -->
<!-- re-read 2026-10-20: the 3D player draws schema 91 fog, particle emitters and light strings through the same buildFrame3D and emitWebGL3D path as the editor. Package version 1 and the EXE evidence gate are unchanged. F1 stays open. -->
<!-- re-read 2026-10-04: the editor can author save migrations on the document. Provenance stamps null publisher, signature and certificate. check:package-signature fail-closes when any of those are missing. --world-partition attaches a caller-supplied cell table after --stream. The packaged player does not page those cells from the camera. Package version 1 and the EXE evidence gate are unchanged. F1 stays open. -->
<!-- re-read 2026-10-02: package.json records test:progress-crash. The desktop slot may read package-declared predecessor hashes.
     --stream writes buffer/image/HDR chunks beside the player. Models, fonts, embedded cues and
     screen-space text stay on their existing paths. check:player-exe-evidence scores a clean-machine
     record and does not sign or launch the EXE. -->
<!-- re-read 2026-09-28: package.json also records authoring benchmarks and smoke:crash-relaunch.
     readRecovery can decline or preserve a snapshot. 3D export packages custom fonts, diagnostics and unsigned provenance. -->

Implemented 2026-09-12 as bounded Q03–Q05 work in the [engine roadmap](ENGINE-ROADMAP.md).
This delivers a real offline host for the existing 3D runtime, not Unreal-level feature parity
or a completed F1 clean-machine release gate. The initial slice retained schema 78; the subsequent
[gameplay foundations](GAMEPLAY-FOUNDATIONS.md) use schema 79. App version remains 0.0.5.

## Export from the editor

[Logic](BEHAVIOR-GRAPHS.md#build-your-first-graph) writes ordinary behavior graphs
that run in the exported 3D game. Node positions and test runs stay in the editor.
Check input, collisions and spawned actors in Play before exporting.

Save the project, open the export drawer, and choose **Export offline 3D game (HTML)…**.
Choose a folder without an existing `game-3d.html`. The exporter refuses an existing file;
it does not replace an earlier export. Open the resulting HTML in a modern Chromium browser.
No editor, local server or source asset folder is needed to play that artifact.

The entry uses the current editor document, including unsaved edits. Linked levels use their
saved files. Cyclic return links resolve to the current entry, not an older disk snapshot.
The 2D HTML player shares the Controls panel. SVG, PNG and Tiled exports are separate.

Only declared 3D asset records, glTF/GLB buffer/image dependencies, HDR environments, ordinary
scene images and reachable typed level links are collected. Unreferenced folders are not scanned.
Local ordinary images are embedded as PNG/JPEG/WebP/GIF; external URLs and unsupported formats
fail. Source reads are bounded and confined to each level's directory, including real-path
junction checks. Case aliases that refer to different files are refused rather than merged.
Concurrent edits/replacement of source folders are not a supported export workflow.

The exporter applies the [v1 package limits](GAME-PACKAGE.md#limits) and validates the complete
manifest with the independent reader before writing. Source files are never modified.
The native HTML write uses exclusive creation; a disk/write failure can leave an incomplete new
export, which should not be distributed. No existing file is overwritten. Validation currently
runs synchronously in bounded portions; background-worker validation remains future performance work.

## Game build cache

Desktop exports use `game-build-cache-v1` under the editor’s user data directory.
The command-line packager uses `Canvas-Fogworks/game-build-cache-v1` under the
per-user cache directory. Use `--cache-dir DIR` to put `game-build-cache-v1`
under a different, private directory outside the output. Use `--no-cache` or turn
off **Use game build cache** in the editor to bypass both reads and writes.

The cache stores 2D transition targets, 3D level analysis, model dependency lists
and package provenance. Keys include the exporter fingerprint, input content and
relevant options. Builds still read source files and sidecars, enforce path and size
limits and validate the final package. A sidecar edit changes the final package even
if the model’s dependency list is reusable.

The cache checks each record before reuse. Damaged records are rebuilt and unavailable
storage falls back to uncached work. Entries over 8 MiB are skipped. After publishing
a record, the exporter trims the cache to 512 records and 64 MiB. Delete the cache
folder between builds to reclaim space. Keep the cache private and out of distribution.

## Build a standalone Windows executable

From the repository, using a **new**, nonexistent output directory whose parent exists:

```powershell
npm run package:game -- "reference-projects/animated-3d.vde" "D:\game-builds\owned-demo" --desktop --fonts "D:\game-builds\fonts"
npm run package:game -- "reference-projects/animated-3d.vde" "D:\game-builds\owned-demo" --desktop --stream --fonts "D:\game-builds\fonts"
npm run package:game -- "reference-projects/animated-3d.vde" "D:\game-builds\owned-demo" --stream --world-partition "D:\game-builds\cells.json"
```

`--stream` moves `buffer`, `image` and `hdr` payloads into `app/streams/<id>.bin` and records their
SHA-256 in the manifest. glTF/GLB JSON, custom fonts, embedded sound cues and screen-space text stay
inline. The desktop host reads a chunk only when the active level asks for it and checks the hash
before the renderer sees the bytes. A browser that opens that HTML directly has no stream bridge, so
use the default command when the artifact must play from the HTML alone. `--stream` does not raise
the 32 MiB payload budget and does not sign the executable.

`--world-partition` reads a JSON cell table and stamps it after streaming. The file must name an
anchor and cells whose `file` ids are streamed `buffer`, `image` or `hdr` payloads. Without
`--stream` the command refuses the table. Omitting the flag leaves the package without a partition.
The command does not invent cells, a certificate or a publisher.

`--fonts` is a directory of `.ttf`/`.otf` files, not a recursive asset scan. Only faces whose family
is used by a packaged level are embedded. The editor export uses faces registered in that session
instead of a directory. This command reads the saved entry from disk; save current editor changes first. Without
`--desktop`, it generates HTML, the manifest, provenance and the desktop host staging app without bundling
Electron. It does not rebuild or replace the editor installer. Output:

| Path inside the new output directory | Purpose |
|---|---|
| `game.cfgame.json` | Validated inline package for inspection/future hosts |
| `game.provenance.json` | Unsigned hashes, packaged faces and profile warnings; not a signature |
| `app/game.html` | Self-contained browser player, embedded package and the same provenance |
| `app/main.cjs`, `app/progressPreload.js`, `app/package.json` | Dedicated Electron host and bounded progress bridge |
| `app/streams/<id>.bin` | Optional streamed buffer, image or HDR chunk when `--stream` is supplied |
| `desktop/win-unpacked/Canvas Fogworks Game.exe` | Windows x64 player when `--desktop` is supplied |

Distribute the **entire `win-unpacked` directory**, not the EXE alone. It contains Electron's
runtime libraries, resources and license notices. This is an unpacked app, not a single-file
portable executable or installer. No Node installation is needed on the player's computer.
The build uses the repository's installed Electron version and never publishes artifacts.
Build failures can leave a partial new output directory; choose another new directory on retry.

Distribution remains unsigned and does not identify a personal publisher. `game.provenance.json`
records `publisher`, `signature` and `certificate` as null. Missing-author/default
icon warnings are expected. Windows reputation warnings can still occur. No certificate, signing
service or publisher identity was added. Only original repository fixtures were used in verification.

## Controls and lifecycle

Open **Controls** to change the [input settings](GAMEPLAY-FOUNDATIONS.md#named-input-actions).
The three input methods control the same player. Defaults are shown below.

| Action | Keyboard | Standard gamepad | Touch |
|---|---|---|---|
| Move on X/Z | WASD or arrows | Left stick or D-pad | Drag the stick |
| Move up / down | E / Q | Right / left bumper | Up / Down |
| Run (speed 7 instead of 4) | Shift | Right trigger | Run |
| Interact with the nearest eligible target | F | West (X) | Interact |

In **Gamepad**, press a button to check the live display and use the menus to remap buttons.
In **Touch**, choose **Always show** to try the overlay with a pointer on a desktop.
Preferences stay local to the browser storage available to the player.

- Restart reloads the entry. Stop releases the session/GPU resources; Start creates a fresh run.
- Set checkpoint and Respawn preserve runtime changes on the current level.
  Save progress and Load progress use a versioned, package-bound slot. Restore
  leaves the 3D player paused for Resume. See [save limits](GAMEPLAY-FOUNDATIONS.md).
- Blur or visibility loss clears held input and pauses. Choose **Resume**, release the
  buttons and center the stick before moving again. Hidden-page startup also begins paused.
- Typed level transitions load automatically. A load failure preserves the prior world and frame,
  pauses, and offers an explicit Retry level. It never retries on every animation frame.
- Rendering failure is visible and paused; Restart is the recovery action. Page exit removes
  listeners, cancels scheduling and releases the session and GPU resources.

The host reuses `PlayerSession3D`, shared loaders, the fixed-step solver and WebGL renderer.
It has no React/editor/Action dependency or editor preload. The desktop window enables sandboxing,
context isolation and web security, with Node integration disabled. It denies permissions,
downloads, new windows and navigation. Requests are limited to the game HTML and embedded data/blob
resources. The HTML CSP also denies network connections. The desktop host loads the same file URL
that it checks for requests and main-frame IPC. The preload allows reads and writes to the game's
bounded save slot and reads of declared package streams by ID. The main process selects the paths.

SHA-256 verification checks the embedded package bytes before starting the player. The expected
digest is in the same HTML: it detects accidental damage, **not authenticity** against an attacker
who can replace both data and digest or replace the player program. The standalone JSON manifest
does not itself carry a digest. `game.provenance.json` repeats that manifest hash, per-file hashes,
the app version and an optional source revision. It is release provenance for inspection, not a
signature or a trusted-update mechanism. Anonymous unsigned distribution is unchanged.

## Verification and remaining gates

`npm run smoke:player-blockout` exports into a path containing `~`, as found in short Windows
profile names. The test opens the game, saves progress, reopens it and restores the saved position
to exercise both file loading and progress access under that path.

`npm run smoke:player` builds an owned two-level export, moves its source directory away, and
loads the actual standalone desktop window. It checks WebGL presentation, keyboard-driven level
transition, blur/pause, restart, Stop/Start, cleared input, absent Node/editor authority, denied
network/window/navigation actions and damaged-payload refusal. It also interacts, spawns, saves
through real IPC, closes/reopens the window, restores progress and refuses a corrupt save while
preserving the active level. It is included in `ci`.
Unit tests cover collection/path/size failures, graph identity and player event/error lifetime;
the browser dependency gate includes the actual standalone entry bundle.

For a generated executable:

```powershell
npm run smoke:player-startup -- "D:\game-builds\owned-demo\desktop\win-unpacked\Canvas Fogworks Game.exe"
```

This launches the actual EXE with an isolated temporary profile and hidden window, verifies its
renderer/WebGL presentation and Stop, then exits. Disposable startup profiles may remain under
the selected temp directory. This is host-machine verification, not clean-machine certification.

Initial standalone verification on 2026-09-12: 2,260 Jest tests across 46 suites; 24 package/profile Node tests;
typecheck, module headers, build and Open–Edit–Save/level/authoring/standalone-player smokes passed.
The unsigned artifact at `release/player-verified-20260912/desktop/win-unpacked/` passed the
actual executable startup smoke. Its ASAR contains only `game.html`, `main.cjs` and `package.json`;
no editor, preload, reference folder or ignored asset pack is included in that earlier artifact. The earlier generated
`release/player-baseline-20260912/` build remains, as do existing editor installers.
The history-based documentation gate still flags uncommitted ENGINE-ROADMAP, GAME-PACKAGE,
PLAYER-RUNTIME and STANDALONE-PLAYER documents plus the pre-existing FEATURE-AUDIT/PLANNED-FIXES
source-history flags. Links, backlog JSON and whitespace checks pass. No commit or push was made.

Gameplay follow-up: 2,287 Jest tests across 48 suites, typecheck, headers, build and
file-workflow/level/authoring/player smokes pass. The new unsigned example at
`release/gameplay-foundation-20260912/desktop/win-unpacked/` passes actual executable startup.
This build adds only `progressPreload.js` to the earlier three-file ASAR allowlist. Existing
artifacts were retained; full process-crash/relaunch save acceptance is not claimed.

Screen-space `core.text` is drawn on a transparent canvas over the WebGL view, using the same
typesetter as the 2D player and any packaged font faces. Text that also has a 3D transform is not
projected as glyphs. Embedded sound rules use the shared Web Audio player. A cue that fires before
the context is running is held until the next click or key. Stop and Restart discard the
remaining cues in a batch even when a previous cue is still decoding. See the
[shared playback limits](PLAYER-RUNTIME.md#shared-audio). Closing Controls cancels a
pending key assignment.

`npm run smoke:player-acceptance` packages an owned scene that uses a custom face and an embedded
sound cue, deletes the source project and font directory, and launches the HTML under an isolated
profile. It checks WebGL presentation, registration of the packaged face, overlay text drawn with
that face, playback of the embedded cue, absent Node/editor authority, and a provenance record that
matches the HTML and contains no host path. The test uses the pause control to unlock audio and
lets the first simulation step deliver the start cue. On Linux it shows the player without taking
focus so the compositor continues sending frames. It is included in `ci`. The harness asks Electron for SwiftShader so a blocklisted host GPU
still has a context; that is clean-profile acceptance of the unpacked player, not hardware-GPU
certification or a signed Windows image on a separate computer.

A packaged game may declare `saveMigrations`. The desktop progress bridge reads a missing current
slot from those previous hashes only; the renderer still cannot choose a game id or path. Loading
that older slot does not write the new one. `npm run test:progress-crash` is the writer-kill check.

`npm run check:player-exe-evidence` scores a recorded `result.json` from a clean Windows machine.
The record must list WebGL, Stop, the packaged font, overlay text, the embedded cue, path-free
provenance, a level transition and a streamed payload, and it must keep `signing` and
`publisherMetadata` false. `--plan-out` writes `OPERATOR.txt`. With no result file the command
exits 2. That exit is the open manual gate, not a pass. This repository does not contain such a
result, and the checker does not launch the EXE or apply a certificate.

`npm run check:package-signature` verifies a detached statement when a certificate, a publisher
string, a signature and a byte-identical trust-anchor certificate are all supplied. With any of
those missing it exits 2. That exit is not a pass. The certificate subject is not used as a
publisher. `npm run check:world-partition` exits 2 when no cell table is supplied, and that exit
is not a pass. A declared table can be streamed by `createWorldPartitionSession` around a caller
focus: in-range cells load, a cancelled read is dropped, the anchor stays when a neighbor fails,
and residency cannot exceed 32 MiB. The packaged player does not pass the camera into that session.

Still open: a recorded clean Windows-machine pass of the unpacked EXE,
portable save files and multiple slots; long-session/GPU/device-loss evidence;
a real release certificate and publisher, camera-driven world-partition paging, trusted updates and broader platform support. F1 remains partial.
Asset redistribution and attribution remain the game author's responsibility: an ignored pack
does not become redistributable just because a project references it.

The editor installer lifecycle is separate from this player package. It still omits personal publisher metadata and signing; see [Installer lifecycle testing](INSTALLER-TESTING.md).

Implementation was checked against [Electron security](https://www.electronjs.org/docs/latest/tutorial/security),
[request interception](https://www.electronjs.org/docs/latest/api/web-request),
[Node bounded file reads](https://nodejs.org/api/fs.html#filehandlereadbuffer-offset-length-position),
[browser SHA-256](https://developer.mozilla.org/en-US/docs/Web/API/SubtleCrypto/digest) and the installed
electron-builder 26.15.3 API/types at the time. The current build uses Electron 43.10.1 and electron-builder 26.18.1. The clean Windows player test still requires a separate run.
