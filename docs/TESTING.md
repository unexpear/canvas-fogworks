# Testing Strategy

## Studio regression checks

`npm run ci` includes the two rendering checks below. `npm run test:package` covers
the packaging and release tools separately.

- `projectFiles`, `ProjectSession` and `RecoveryRestore` exercise external writes,
  conflicting Save As destinations, interrupted replacements, oversize rejection,
  recovery and schema upgrade backups.
- `Play3D`, `Gameplay3D`, `LogicModel`, `LogicEditor` and the player suites check one
  authoritative world per run, parent transforms, trigger approach, contact edges,
  owner guidance and shared frame preparation.
- `GameHtmlExport` and `GamePackageExport` cover linked images, non-overwriting HTML,
  used assets, player save adoption and effects after recovery, upgrade and export.
- `npm run smoke:many-lights` checks 400 tiled lights with both lighting paths and a
  single large surface on the clustered path. `npm run smoke:fog-particles` checks
  the rendered pixels of fog, particles and string bulbs.

Project recovery (2026-10-02): browser restore, a newer-explicit-save refusal, and dependency-copy
rollback are covered in Jest. `smoke:crash-relaunch` kills the built Electron editor after a real
recovery checkpoint and relaunches it twice, once to restore and once to discard, without rewriting
the project file. `test:recovery` kills the isolated writer at editing, partial-write, file-flush,
pre-rename and post-rename checkpoints and after the directory sync attempt. It also checks that
the next replacement removes a temporary file left by a killed partial write. For Save As, the test stops a writer before the first
asset write, during staging and after a hard link is created. Retrying must preserve a restored
file or a same-size in-place edit, report conflicting bytes and remove verified, unchanged copies.
A flushed `filesSynced` record keeps the destination copies even when the test restores that record
after journal removal. These tests cover process exits. Power loss can still drop unsynced directory
entries. `npm run test:progress-crash` kills the gameplay writer during a partial write, after a file
flush, before and after rename and after the directory sync attempt. It parses the last committed
progress record in a fresh process. Both suites reach the final checkpoint even when the host
refuses directory sync. In that case the checkpoint makes no durability guarantee.
See [Production workflows](PRODUCTION-WORK.md).

Behavior timers/reuse/debugging (2026-09-19): **2,326 tests in 52 suites** pass. New coverage
includes 2D/3D delayed repeats, saved continuations, cancellation, runtime bounds, shared-asset
undo, inspector authoring and debugger breakpoint/step/counter controls. The real graph panel
smoke covers asset promotion/detach; the isolated exported-player smoke saves a shared repeat
during a delay and resumes its remaining iterations in a fresh window. See [Behavior graphs](BEHAVIOR-GRAPHS.md).

Behavior graphs (2026-09-16): 2,310 Jest tests in 50 suites pass. `smoke:behavior` checks the real
visual panel, Action edits, cyclic-link refusal and serialized reload in Chromium. Existing
player/authoring smokes now exercise graph-only 3D interaction and 2D enter/victory paths.
See [Behavior graphs](BEHAVIOR-GRAPHS.md) for execution semantics and remaining limits.

Gameplay follow-up (2026-09-12): 2,287 Jest tests in 48 suites, typecheck, module headers,
build and file-workflow/level/authoring/player smokes pass. The player smoke now covers
interaction, spawning, real IPC progress saving, new-window restore and corrupt-save refusal.
The new `release/gameplay-foundation-20260912/` Windows player also passes executable startup.
See [Gameplay foundations](GAMEPLAY-FOUNDATIONS.md) for tested boundaries and remaining gates.

Standalone follow-up (2026-09-12): `smoke:player` builds and runs a real owned two-level 3D
export after removing source-path availability, exercising input, transitions, controls,
WebGL, isolation and payload corruption refusal. It is included in `ci`.
`smoke:player-startup -- "path/to/Canvas Fogworks Game.exe"` separately verifies an actual
unsigned unpacked player executable. See [Standalone player](STANDALONE-PLAYER.md).

Shared-authoring follow-up (2026-09-07): `test:recovery` kills real writer processes at five
editing/save checkpoints and restores with the production session in a fresh process.
`smoke:levels` runs native preload/IPC, 3D asset hydration and WebGL submission; `smoke:authoring`
now completes the original three-level relay and exports the editable pixel/component workshop.
These checks are in `ci`. `benchmark:authoring` and optional `benchmark:gpu` remain informational;
they now also record a mixed soak, noisy 2048 / multi-raster scenes, textured billboards and exact
history JSON retention. `npm run test:benchmark-budgets` locks the budget formula and checks that
samples under `scripts/benchmark-host-samples/` do not move it. Software GL stays labeled and is
not a hardware budget. Workloads, limits and measured budgets are in [PRODUCTION-WORK.md](PRODUCTION-WORK.md).

<!-- describes: .github/workflows/release.yml, scripts/sign-windows.test.js, scripts/sign-linux.test.js, scripts/publish-release.test.js, scripts/game-monitor.test.js, src/core/runtime/Ragdoll3D.test.ts, src/electron/RagdollPlayer.test.ts, src/player3d/AutomaticUpdates.test.ts, src/runtime/GamePatch.test.ts, src/player3d/PatchSource.test.ts, src/core/geometry/ConvexCollider3D.test.ts, src/player3d/DesktopUpdates.test.ts, src/runtime/GameUpdate.test.ts, src/core/geometry/MeshCollision3D.test.ts, src/electron/MeshCollisionExport.test.ts, scripts/smoke-desktop-update.js, src/app/ConflictPanel.test.tsx, src/core/export/ExportPresets.test.ts, src/electron/GameAssetCook.test.ts, src/electron/ExportPresetCli.test.ts, src/core/actions/NestedPrefabs.test.ts, src/core/actions/TransactionAction.test.ts, src/runtime/AssetImportSettings.test.ts, src/electron/GameBuildCache.test.ts, scripts/smoke-library.js, src/core/actions/PrefabAction.test.ts, src/app/ProjectAssetCache.test.ts, src/app/SceneTransfer.test.ts, src/core/tests, src/app/LogicEditor.test.tsx, src/app/PlayInput.test.tsx, src/core/runtime/InputSettings.test.ts, src/core/runtime/InputGamepad.test.ts, src/core/runtime/InputTouch.test.ts, src/core/runtime/InputDevices.test.ts, src/player/index.test.ts, src/player3d/PlayerHost3D.test.ts, scripts/smoke-player.js, src/app/LogicCanvas.test.tsx, src/app/LogicPreview.test.ts, src/app/LogicModel.test.ts, src/app/LogicLayout.test.ts, scripts/smoke-logic.js, src/core/actions/HistoryAccounting.test.ts, src/core/runtime/GameplaySession.test.ts, src/core/runtime/Rules.test.ts, src/core/runtime/World.test.ts, src/core/runtime/World3D.test.ts, src/core/paint/PixelCodec.test.ts, src/app/ProjectSwitch.test.tsx, src/renderer/ImageCache.test.ts, src/renderer/BitmapTextures.test.ts, scripts/smoke-authoring.js, scripts/benchmark-authoring.js, src/app/ProjectFileWorkflow.ts, src/app/ProjectFileWorkflow.test.ts, src/app/AssetImportWorkflow.ts, src/app/AssetImportWorkflow.test.ts, src/app/Asset3DImportWorkflow.ts, src/app/Asset3DImportWorkflow.test.ts, src/app/AppShellControls.tsx, src/app/AppShellControls.test.tsx, src/app/ThreeDInspector.tsx, src/app/ThreeDInspector.test.tsx, src/app/FoldersDrawer.tsx, src/app/FoldersDrawer.test.tsx, src/electron, src/renderer/RenderModel.test.ts, src/renderer/emitCanvas.test.ts, src/renderer/Scene3D.test.ts, src/renderer/EnvironmentIbl3D.test.ts, jest.config.js, scripts/check-module-headers.js, scripts/crash-recovery.test.js, scripts/crash-writer-io.js, scripts/progress-crash.test.js, scripts/mutate-dimensions.js, scripts/smoke-startup.js, scripts/smoke-3d.js, src/electron/GameUpdatePublish.test.ts, src/core/geometry/ConvexDecomposition3D.test.ts, src/core/import/SkeletalLod.test.ts, src/core/geometry/BoneCollision3D.test.ts, src/player3d/UpdateTrial.test.ts -->
<!-- re-read 2026-10-20: ci adds smoke:many-lights and smoke:fog-particles. demo:christmas-house is a manual render, not a gate; its frame time is wall-clock, not a GPU timer. -->
<!-- re-read 2026-10-04: export copies the entry document's saveMigrations list. Loading a listed save still does not write the new slot. 3D export now refuses a publisher or signature and can attach a streamed world-partition table. check:package-signature and check:world-partition are not ci gates; exit 2 is not a pass. Recovery, progress-crash and benchmark checks are unchanged. -->
<!-- re-read 2026-10-02: dependency copies now write a filesSynced journal after payload file
     flushes, and test:recovery kills at those checkpoints. A filesSynced journal keeps the copies.
     That flag is not a power-loss proof. test:progress-crash covers the gameplay progress slot.
     3D export can stamp saveMigrations. The rest of this testing contract is unchanged. -->
<!-- re-read 2026-09-28: player HTML and the 3D host expose named-input Controls. World3D, the 3D
     player host and player-acceptance also cover embedded cues and screen-space overlay text.
     FoldersDrawer stays extracted. The Jest contract and shell source pins are otherwise unchanged. -->
<!-- re-read 2026-09-28 after the folders-drawer extraction: shell source pins now include
     FoldersDrawer.tsx, and the new jsdom suite drives its import, asset and export controls.
     The rest of this testing contract is unchanged.
     api surface pins exact history retention. Benchmark commands above match PRODUCTION-WORK.md. -->
<!-- re-read 2026-09-03 for the Canvas Fogworks rename: test behavior, compatibility identifiers,
     suite count and verification contract remain unchanged. -->

> 🔒 Frozen contract · schema v101 (app v0.0.5) · current through file savepoints/recovery, dependency relocation, multi-animation imports, authored gameplay, offline 2D export, native mesh motion and oriented 3D collision tests. Jest reports the exact current count.

`npm run smoke:authoring` checks exported PNG pixels and offline-game victory in real Electron Chromium. `npm run benchmark:authoring` reports owned 250/1000-node CPU/load measurements, exact history retention, a longer mixed soak, noisy 2048 raster work and larger textured scenes. `benchmark:gpu` adds those textured scenes when a display is available and labels the renderer hardware, software, unavailable, or unknown. `node scripts/record-benchmark-sample.js` stores that JSON beside the frozen budgets. `node scripts/preview-hardware-admission.js` prints a physical-GPU admission for a stored sample and leaves the frozen budgets unchanged. Software GL stays ineligible. These are informational, not hardware-dependent CI thresholds. See [Production workflows](PRODUCTION-WORK.md).

`AnimationPlayback.test.ts` covers inclusive frame timing, independent clocks, priority,
one-shot completion, missing clips, child scopes, Actions, migration, 2D event/outcome
adapters and 3D batch equivalence. `AnimationPanel.test.tsx` authors and edits actual controllers
through DOM controls. The Electron Open–Edit–Save smoke creates a clip/controller through the
panel, observes runtime advancement and checks persisted authoring without transient node frames.
The GPU smoke switches between two cells of an owned atlas and checks actual red/green pixels.

## Engine regressions

- [Logic](BEHAVIOR-GRAPHS.md#build-your-first-graph) tests exercise the editor toolbar,
  selection, menu routing, search, pin gestures, graph layout, local card positions
  and isolated execution. All four templates run through both gameplay profiles.
  `npm run smoke:logic` uses real Electron pointer input to connect a delay,
  undo, redo, save, reopen and test the updated victory path. It then copies and
  deletes a wired group, undoes both edits and compares the serialized project.
  Set `FOGWORKS_SMOKE_ARTIFACTS` to a directory to capture `logic.png`.

- `npm run smoke:library` mounts the editor in Electron with a temporary project and
  a simulated desktop file bridge. It searches for a missing asset, creates a linked
  instance, edits opacity through the Inspector, applies it to all instances, reopens
  the project, reverts one property, detaches and undoes. It also restores a missing
  model, sets its scale and up axis, syncs and undoes a new linked child, adds,
  reorders and removes nested branches and chooses
  a saved hidden spawn template in Logic. Set `FOGWORKS_SMOKE_ARTIFACTS`
  to capture `library.png`, `hierarchy.png` and `conflict.png`. The smoke also resolves
  a file conflict, cancels and retries a prefab conflict and reopens a saved export
  preset before checking the options sent to the desktop bridge. It also normalizes
  a PNG game icon, edits custom LODs and checks the update controls. With
  artifacts enabled it captures `export.png`, `lods.png`, `model-lods.png`,
  `skeletal-lods.png`, `automatic-updates.png`, `game-update.png`,
  `update-channels.png`, `rollout.png`, `monitor.png` and `resume.png`.
- `npm run smoke:desktop` uses the built editor, isolated profiles and a temporary
  output under `release/`. On Windows or Linux it opens both reference games, exports
  branded players through the preload and launches each standalone executable.
  The 2D player saves and restores progress. The 3D player streams a mesh buffer.
  The smoke compares both build IDs with their exported HTML and produces a host
  installer. It leaves the installer unexecuted. It installs and rolls back
  content updates via the native Game menu and verifies 2D save adoption.
  The editor publishes both signed releases into a temporary site. An
  in-memory transport serves the published files to both players. The smoke
  checks that the running game stays active, the next launch uses the update
  and rollback pauses background downloads. Switching to beta and back
  checks the selected directory and separate automatic update preferences.
  Before the 3D release starts, the player retrieves only the announcement.
  A deliberate renderer crash after activation checks that the 2D player
  reopens the previous version automatically and keeps both saves.
  The same test holds an already queued update and checks the opted-in failure report.
- `npm run test:monitor` starts a loopback service, tests the rolling threshold,
  duplicate reports, persistence, channel isolation and operator controls.
  It also exercises retry timing across restarts, operator overrides,
  database upgrades and signed withdrawals. It runs in `npm run ci`.
  The desktop smoke rolls back a confirmed release in a second isolated
  profile and checks both saves and the next offline launch.
- `UpdateTrial.test.ts` checks renderer responsiveness, normal close and
  startup monitoring. `DesktopUpdates.test.ts` covers recovery after an
  interrupted install. Signed rollout coverage includes malformed stages,
  group stability, the payload gate and clock changes before activation.
- `SkeletalLod.test.ts` checks per-joint overrides, weight transfer, bind compatibility and full
  joint movement for collision even when the rendered skeleton is reduced.
  `BoneCollision3D.test.ts` checks generation and simulation of joint boxes.
  `Ragdoll3D.test.ts` and `RagdollPlayer.test.ts` cover delayed activation,
  self-collision, impulses between actors, static constraints, packaged
  simulation and progress recovery. Tests also exercise signed hinge stops,
  mirrored axes, capped animation motors, fade weights, face-down clip
  selection and restoring a streamed game partway through get-up.
- `npm run test:package` includes `publish-release.test.js`. A simulated
  GitHub API drops create, upload and publish responses, leaves a partial
  draft, changes the tag and returns rate limits. The tests check that
  retries preserve matching uploads and reject conflicting content.
  The signing tests check platform configuration, signature handling
  and the release policy. PowerShell 7 runs the Windows certificate tests.
  On Linux install GnuPG to exercise signing and tamper detection with
  a temporary signing subkey. See [release signing](RELEASING.md#configure-editor-signing).
- `GameUpdatePublish.test.ts` exercises file verification, interrupted
  publication, conflicts and retries. `ExportPresetCli.test.ts` packages a
  streamed release and republishes without the signing key.
- `CookMesh.test.ts` covers animated LODs for skinning and morph targets.
  `ConvexDecomposition3D.test.ts` checks openings, disconnected parts,
  limits and contacts.
- `GamePatch.test.ts` and `PatchSource.test.ts` check exact reconstruction
  and streamed source validation. `AutomaticUpdates.test.ts` covers feed and
  key isolation, altered downloads, full fallback, restart and save checks.
  `ConvexCollider3D.test.ts` covers hull generation, validation and contacts.
- `GameUpdate.test.ts` and `DesktopUpdates.test.ts` cover both game formats,
  corruption, identity checks, competing installs, failure before activation,
  save ordering and startup after rollback. `MeshCollision3D.test.ts` and
  `MeshCollisionExport.test.ts` cover fitted shapes and exported gameplay.
- `GameInstaller.test.ts` checks Linux install and uninstall in private data
  directories, damaged downloads, quoted paths, preservation of unrelated files
  and version coexistence. `SaveCompatibility.test.ts` checks previous builds and
  actual restores, including migrated levels, campaign state and streamed assets.
  `ExportPresetCli.test.ts` gates a streamed export on multiple previous files.
- `DesktopExport` tests check Windows resources, runtime file selection, exclusive
  creation and failed-build cleanup. `CookMesh` covers triangle boundaries, attributes,
  GLB, sidecars and camera travel through all three detail levels with picking.
  `CookBc3` and the WebGL texture tests check BC1, BC3 and ETC1 block contents, mip
  dimensions, package limits, upload calls and fallback on unsupported devices.
- `ConflictPanel.test.tsx` and the nested prefab and scene suites exercise multi-page
  review, protected removals, successive decisions, stale reads and undo. The export
  preset suites check JSON, storage and command-line overrides. `GameAssetCook.test.ts`
  checks actual package payloads, resized images, index data, streaming and cache reuse.
- `PrefabAction.test.ts` exercises both Play runtimes, reference remapping, local
  overrides and history. The asset cache tests cover stale reads during a project
  switch, Save As, relink, undo and reimport. Scene transfer tests check dependency
  resolution, import conflicts and the browser picker.
- `GameBuildCache.test.ts` checks reuse, invalidation, corruption and uncached fallback.
  Concurrent writers at either the count or byte limit must evict the oldest record
  exactly once and leave no temporary files behind. A separate test checks that
  another writer respects an active claim and recovers an abandoned one.
  `AssetImportSettings.test.ts` checks model and HDR conversions.
- `NestedPrefabs.test.ts` covers shared children, cycles, overrides, structural edits
  and unsafe removals. `TransactionAction.test.ts` checks child order after moves.
  `SpawnHierarchy.test.ts` exercises both gameplay profiles and saved continuations.
  `PrefabGameExport.test.ts` takes the authoring commands through offline 2D and 3D
  export and player restoration. `AssetReimport.test.ts`, `ExternalScenes.test.ts`
  and `projectSources.test.ts` cover file replacement, failed reads and confinement.
  The sidecar test compares the resolved file with its native path because Windows
  can supply an 8.3 alias for the temporary directory.

- `ProjectSwitch.test.tsx` mounts the editor to verify discard and save guards, exercise
  recovery and Save As. Switching projects during a gesture, import, path lookup
  or export folder selection must leave the replacement document and destination safe.
- `document.test.ts` and `HistoryAccounting.test.ts` exercise paused and consecutive
  strokes, tool changes during a drag, cancellation, history navigation and separation
  from timed edits.
- `GameplaySession.test.ts`, `Rules.test.ts` and `World3D.test.ts` cover hidden and
  despawned actors, spawn templates, simulation stops and sound delivery during catch-up.
- `Asset3DImportWorkflow.test.ts` checks duplicate source reads, retry and HDR replacement.
  `Scene3D.test.ts` covers geometry reuse, skinned reference pixels and depth rejection.
- `World.test.ts` covers independent tile layers, stale coordinates after a resize and
  deterministic animation across layers using the same tileset.
- `PixelCodec.test.ts` compares the encoded bytes with independent version 1 fixtures
  across block boundaries, unaligned input views and the browser path.
- `RenderModel.test.ts`, `ImageCache.test.ts` and `BitmapTextures.test.ts` cover checksum
  compatibility, exact pixel invalidation, PNG reuse, texture limits and eviction.
  With WebGL available, `npm run smoke:authoring` reads back two actual layers and
  checks the upload count on unchanged frames and after a same-checksum edit.
  The packaged 2D game runs in an offscreen Electron window to keep its animation
  clock independent of desktop focus. Victory still requires a simulated key press
  and a completed behavior graph within six seconds.
- `npm run benchmark:authoring` separates `texturedRasters.firstFrameCpuMs` from the
  warmed `frameCpuP95Ms` for the same nine layers. Both cover geometry and display-list
  construction. The `tilemap256` case measures 128 edits and a 16-frame animation
  separately on a 256×256 layer, verifying the grid before timing each pass. GPU
  submission and queries are measured separately by `benchmark:gpu`.

- `HistoryAccounting.test.ts` checks failed commits after undo, coalescing under memory
  pressure, independent restores and exact payload bytes after branching.
- `InputGamepad.test.ts`, `InputTouch.test.ts` and `InputDevices.test.ts` exercise mixed
  input edges, stick thresholds, multiple pointers, rebinding and focus recovery.
  The 2D tests also replay a Jump press and release between simulation steps.
  `PlayInput.test.tsx`, `player/index.test.ts` and `PlayerHost3D.test.ts` cover the hosts.
  The authoring smoke wins an offline game with keyboard input, a simulated remapped
  controller and the on-screen stick. Set `FOGWORKS_SMOKE_ARTIFACTS` for `gamepad.png`
  and `touch.png`. The 3D player smoke verifies that touch and keyboard together trigger
  one interaction. Physical controllers and touchscreens still require hardware checks.
- `RuntimeAudio.test.ts` controls decode timing
  to test voice reservations, eviction and cancellation.
- `World3D.test.ts` compares filtered contact queries with exact pair tests and checks
  high-speed movement against thin walls and along floors. `WorldPartition.test.ts`
  covers a tight-budget teleport and concurrent cells sharing one file.
- `Scene3D.test.ts` covers shared and independent poses plus a 150,000-vertex shadow fit.
  `webGL3DTextures.test.ts` drains 41 textures in bounded batches and checks context loss.
  The Electron 3D smoke fails on any captured WebGL error, including shader reload errors.
- `npm run benchmark:authoring` reports mean edit latency over 50 moves and the 95th
  percentile for a 3D simulation step plus one collision query. The two collision scenes
  contain eight dynamic bodies against 256 boxes and four against 96 rooms.

## Philosophy

The engine's correctness lives in the **core** (document, actions, dispatcher, history,
serializer) — the layer every other layer trusts. That layer is deterministic, pure,
and has no DOM, so it is tested exhaustively with fast unit tests. The renderer's
**pure model** (`buildRenderModel → DisplayList`) is DOM-free too and unit-tested the same
way; the **Canvas backend** (`emitCanvas`) is unit-tested via a recording-mock ctx (its call
sequence IS its output). The **GPU backend** is split so the same rule holds: everything that
turns a shape into numbers (`itemTriangles`, `shapeToWorldRings`, `parseColor`, `viewMatrix`, and
`geometry/Tessellate` beneath them) is pure and tested in the `node` env; only the buffer uploads
and draw calls need a GPU. Only the DOM shims — `emitSVG`'s output, the `renderSVG`/`renderCanvas`/
`renderWebGL`/`renderScene` wiring, and pixel-level parity between the three — stay validated by targeted browser
smoke tests (the Canvas backend was live-verified end-to-end: background, grid, a drawn rect,
selection overlay, and a clean SVG↔Canvas toggle). The Open–Edit–Save Electron smoke also opens a
project-relative glTF and waits until its persisted mesh id reaches the GPU draw list before it
selects the model, performs translate/rotate/scale drags, and verifies those edits plus the timeline
edit in the saved project. It also authors a selected 2D rectangle as a billboard through the live
3D toolbar/inspector and verifies current-schema persistence after save.

**Milestone 0 bar:** no change to a frozen contract lands without a test. Regressions get
a test that is proven to fail before the fix and pass after (see *regression discipline*).

## Commands

See [Publishing Canvas Fogworks](RELEASING.md) to test all five release downloads without publishing. The packaging tests cover tag validation, version stamping, checksums and removal of Electron’s default company from the Windows executable.

The Ubuntu runner tests the generated project with `--software-webgl` under Xvfb. The window stays on the virtual screen so animation frames can upload the fixture’s PNG and advance the authored clip. SwiftShader renders the reloaded mesh for the same viewport assertions. To check the physical adapter separately, run
`npm run validate:hardware-gpu -- --out release/hardware-gpu.json` on the host.
The Electron entry point runs the draw, writes the file and verifies its contents.
Importing the same module in the installer tests only loads the evidence helpers.

For actual installation, synthetic-version upgrade, historical 0.0.4 project migration, assisted GUI and per-machine uninstall tests in an offline disposable Windows guest, see [Installer lifecycle testing](INSTALLER-TESTING.md). `npm run validate:hardware-gpu` is the host hardware-adapter check and is not part of that software-rendered guest. It exits 0 only when `--out` names a `hardware-gpu.json` that re-reads as the host half of the contract. `npm run check:installer-evidence` scores recorded `result.json` and `hardware-gpu.json` files on any host. With no files it exits 2 and prints the operator plan for DESKTOP-2SB8IKI; that exit is the open manual gate, not a Sandbox pass. The Sandbox guest writes `result.json` through `scripts/normalize-guest-result.js` and will not mark that file passed unless the guest half of the same checker accepts it, including the installer hash and smoke stdout. These checks are separate from the unpacked-app smokes. `--historical-migration` on `smoke:startup` opens a legacy project in the built or packaged executable and requires the saved schema.

`npm run test:package` runs Node's test runner against real temporary ASAR fixtures, smoke-profile isolation, installer-lifecycle staging and hardware-renderer classification. CI runs it before packaging. `npm run check:package` verifies the existing `release/win-unpacked/resources/app.asar` (or an explicit archive path after `--`): required bundles must match the current build, package name/version/main must match, publisher metadata and signing configuration must be absent, and application entries must match the release allowlist. Runtime dependencies under `node_modules` are allowed; this is not a dependency-license audit. `smoke:package` runs this gate before launching the packaged app.

Smoke runs wait for both first paint and the completed page load before reporting startup or sending a project to the renderer. Startup and Open–Edit–Save smokes set unique temporary `userData` and `sessionData` paths before Electron is ready, so recovery and Chromium storage are separate from normal authoring. Profiles are retained under `%TEMP%/fogworks-smoke-profile-*` for diagnostics; the D: launcher puts them on D:. This follows [Electron's path override contract](https://www.electronjs.org/docs/latest/api/app#appsetpathname-path). These smokes do not install or uninstall the NSIS package.

```bash
npm test                                   # jest (ts-jest); prints the exact current test count
npm run header-claims                      # ADVISORY: module-header sentences with a shelf life
npm run mutate:check                       # fast mutation-manifest/source preflight used by CI
npx tsc --noEmit                           # typecheck the app
npx tsc --noEmit -p tsconfig.test.json     # typecheck the tests too
npm run lint                               # module-header rule (no ESLint dependency)
npm run smoke:file-workflow                # real Electron Open → Action edit → Save
npm run check                              # typecheck + lint + test + build
npm run ci                                 # also checks docs, mutation targets, recovery and Electron workflows

# Fire a native menu command in the running app (needs the main-process inspector):
npx electron --inspect=9229 dist/electron/main.js --remote-debugging-port=9222
node scripts/menu-command.js --list
node scripts/menu-command.js "Zoom to Fit"
```

- **`scripts/menu-command.js` is how a menu item is verified**, and the indirection is not
  optional. A menu accelerator is handled before the renderer sees the key, so
  `dispatchEvent(new KeyboardEvent(...))` from the page is silently ignored. CDP's
  `Input.dispatchKeyEvent` reaches the browser layer and does work — but only while the window
  happens to be focused, so it fired once here and then quietly stopped, which is the worst
  behaviour a verification tool can have (a green run that means nothing). Clicking the item
  through the MAIN process has no such condition and exercises the real `send()` closure, the real
  channel and the real handler. A missing or disabled item exits non-zero, so a script cannot
  mistake "no such item" for success.

- `npm run lint` also refuses a BACKTICK inside a shader template literal. GLSL lives in template
  strings, so a comment quoting a symbol the way every other comment here does ends the string —
  and it surfaces as a TS1005 pointing at a line of GLSL, which reads as anything but its cause. It
  cost a round twice before the check existed. The check itself was verified by reintroducing the
  bug on purpose: the first version counted matched backtick pairs and passed, because an injected
  backtick simply becomes the closing one.
- Runner: **Jest** via **ts-jest**, `testEnvironment: node` (`jest.config.js`).
- `tsconfig.json` excludes `*.test.ts` from the app build; `tsconfig.test.json` type-checks
  them. Both must be clean.

## What is covered

| Area | Representative cases |
|------|----------------------|
| Document creation / empty-doc edges | version = `SCHEMA_VERSION`, **schema/app version decoupling**, empty round-trip, dispatch on empty doc |
| **Scene graph authoring** | nested add via `parentId`, duplicate-id rejected, reparent + undo, insertion index, self-parent/cycle rejected, `traverseSceneGraph` tree order + cycle safety + orphans |
| **History coalescing / retention** | a 50-event slider run = one undo step; discrete actions not coalesced; **initial revision survives overflow** |
| `AddNodeAction` | adds node, undo removes, rejects width/height = 0, empty type, NaN coords |
| `DeleteNodeAction` | leaf, cascading children, undo restores tree, missing node fails |
| `TransactionAction` | batched moves = one undo entry; failing child rejects all |
| `UpdateNodeGeometry/Style`, `ResizeNodeAction` | partial patches, undo restores, invalid rejected |
| Dispatcher `onChange` | called with `MutationResult`; unsubscribe; ordered; fires on undo |
| History sequences | dispatch-after-undo clears redo; undo to initial; **edit-after-undo doesn't corrupt revisions (R2)** |
| Serializer | unknown schema throws, **newer schema** throws, **legacy semver accepted**, invalid JSON throws, malformed node / key-id mismatch, root-order comparison, variables & metadata round-trip |
| `Serializer.loadResult` | empty vs loaded vs **corrupt** (with backup) — localStorage mocked |
| `ActionDispatcher.loadDocument` | replaces doc, resets history |
| **`Matrix` / `GeometryEngine`** | multiply order; inverse round-trip + singular→null + **non-finite input / subnormal-det → null**; rotated AABB from all four corners; parent rotation propagates to children; `toLocal`/`toWorld` round-trip through a rotated ancestor; rotated hit-test uses true shape not AABB; subtree/selection bounds; dirty reuse by reference + descendant invalidation |
| **`UpdateNodeTransformAction`** | sets rotation/scale, undoable, round-trips, rejects zero-scale/non-finite, allows flip, composes with a move; **load path rejects the same transforms** (shared `transformError`, raw-JSON `Infinity`) |
| **GeometryEngine dirty tracking** | `incremental === full` over a 300-op seeded fuzz; the **pending/preview path** (Escape-cancel reuse, `prevPending` load-bearing, engine's own current-pending clause); a companion proves the equivalence is not vacuous |
| **Restore dirty set** | undo reports only the changed node, not the whole document |
| **Document integrity (load path)** | rejects `opacity: 5`, negative size, dangling parent, ghost root, unclaimed child, parentless non-root; accepts a well-formed nested doc |
| **M2 `LayoutEngine`** (flex-stack math) | row/column packing; gap + padding; cross-axis `start`/`center`/`end` placement and `stretch` (resizes the child); defaults (no gap/pad, `start`); `isLayoutContainer` |
| **M2 layout through `computeGeometry`** | children get computed positions **replacing stored `x/y`**; stretch changes the rendered local size and hit-tests at it; removing the container reverts to stored geometry; **nested containers** compose within a stretched size; a laid-out child **composes through the container's transform** (2× scale scales its computed position + size), so layout does not bypass the matrix pipeline |
| **M2 sibling ripple** | `expandDirtyForLayout` dirties a container from a dirty child (and does NOT drag in a non-container parent); resize / **reparent-out** / **delete** of a child reflows its siblings incrementally though only the acted-on node was reported (each non-vacuous: the sibling genuinely moves); a **pending** resize of a laid-out child reflows siblings in the live preview (pins the `pending?.width` branch, not just the committed fallback) |
| **M2 `UpdateNodeLayoutAction`** | sets/removes a container, undoable, round-trips through the current-schema loader; rejects invalid containers on the edit path **and the load path** (shared `layoutError`, raw-JSON `Infinity`) |
| **M2 `MoveTool`** | a laid-out child records no pending move (position is computed); the container itself stays draggable |
| **M2 intrinsic (hug) sizing** | `measureIntrinsicSizes` folds a hug axis from children (row/column, one-axis, empty→padding); a hug container is **sized to its contents** through `computeGeometry` (stored size vestigial); **hug-cross + stretch** is coherent (pre-stretch measure, no cycle); a size change **ripples up a 3-deep hug chain, halts at the first FIXED container, and reflows its siblings** (incremental === full, non-vacuous); **pending** resize of a deep leaf hugs the chain in the live preview (pins the pending→seed union); reparent **into/out of** a hug container resizes it; measure stays **total** on a missing child; current-schema round-trip + a non-boolean hug flag rejected on **both** paths |
| **M2 flex-grow** | `layoutChildren` distributes leftover main-axis space **proportional to `grow`** (single/multiple growers, gap+padding subtracted first); **inert** with no free space (exact fit or overflow — no shrink); a fixed container grows a child to fill while a **hug-main** container leaves nothing to grow; resizing one child **reflows a growing sibling** incrementally (non-vacuous, only the resized node reported); a **pending resize of a grow child previews the SAME layout as committing it** (regression for the review-found double-apply); **grow overrides hug** on a node that is both a hug container and a grow child; schema-5 round-trip + a negative `grow` rejected on **both** paths (incl. a `{grow}` patch with no container, guarding the early return) |
| **M2 grid** | `layoutGridChildren` auto-flows row-major with fixed + **`fr`** column tracks (share leftover width), a uniform `rowHeight` (px or `fr` equal-share), gaps and padding; **explicit per-row `rows` tracks** size each row with `rowHeight` as the IMPLICIT fallback beyond the list, and a single case pins explicit-wins + implicit-fallback + prefix-sum row-Y + fr-shares-leftover-after-px at once; **`rows` absent is byte-identical to the uniform-`rowHeight` path** (backward compat); a grid **sizes children to cells** through `computeGeometry` (stored size ignored); deleting an item **reflows survivors** into earlier cells incrementally; **adding to an `fr`-row grid reflows every existing row's height** incrementally (pins the grid's dirty-climb path — a `px`-row grid or a delete cannot); `isLayoutContainer` recognises a grid; resizing a grid item **stays in its cell** (a pending patch on a laid-out child is absorbed, not leaked to its stored x/y — review regression); a transaction that sets **container then grid keeps the grid, not neither** (review regression); **grid ⊕ container mutual exclusivity** enforced in the write delta and on read; current-schema round-trip + malformed `TrackSize` / empty `rows` / both-set rejected on **both** paths |
| **M2 constraints / anchors** | `resolveConstraints` per-mode math (left/right/left-right/center/scale × top/bottom/top-bottom/center/scale) on a grown parent; static fallback (absent, or `ref ≤ 0`); **source (a)** a direct `ResizeNodeAction` on a plain parent moves its right-pinned child incrementally (non-vacuous, only the parent reported); **source (b)** a flex-grow-driven parent resize moves its constrained grandchild (the responsive cascade); `UpdateNodeLayoutAction` **auto-captures `constraintRef`** from the parent's stored size; constraints **inert** under a flex/grid parent; a damaged-tree constrained child of a container parent stays static (the `!isLayoutContainer` gate); a **later mode edit does NOT re-capture the frozen `constraintRef`** (review regression — a second edit must not un-freeze the reference and teleport the anchored child); schema-7 round-trip + bad mode / non-positive `constraintRef` rejected on **both** paths |
| **M2 margins + absolute** | `layoutChildren` uniform margin spaces on the main axis and insets on the cross (incl. stretch − 2·margin and grow after margins); a **hug container's size includes child margins**; an **absolute child is out of flow** (siblings ignore it, it uses its stored geometry, and it does not contribute to hug size); an absolute child of a container **can still be constrained** (pins to the parent box); `MoveTool` keeps an absolute child **draggable** while an in-flow sibling is not; schema-8 round-trip + a negative `margin` / bad `position` rejected on **both** paths |
| **M2 flex-shrink** | `layoutChildren` shrinks overflow weighted by **`shrink × base`** (even/weighted/**unequal-base** cases — the last distinguishes `×base` from `shrink`-alone), clamped at 0; **inert** without overflow, and a child with no shrink factor overflows unchanged; grow and shrink are **mutually exclusive by the sign of free space** (a child with both grows when it fits, shrinks when it overflows) incrementally; schema-9 round-trip + a negative `shrink` rejected on **both** paths |
| **M2 grid measure-integration** | `auto` COLUMN sizes to the **max child own-width** (a narrower child stretches to fill), `auto` ROW to the max own-height; `auto` + `fr` coexist (**fr shares the leftover AFTER auto's content**); **`hugWidth`/`hugHeight` size the grid to `2·pad + Σtracks + gaps`**, pinned by the **fuzz-blind `hug-size == sum-of-cells`** structural check; **`fr` collapses to 0 on a hugged axis**; a resize / a **pending** drag of a grid child in an `auto` column **ripples the grid's hug up to a hug-flex root incrementally** (guards the `containerHugs` grid arm — the climb), and a non-hug grid reflows its column; an empty hugging grid stays **total**; `resolveGridTracks` never throws on an `auto` track (the `"px" in t` footgun) and clamps a 0-column grid; schema-11 round-trip + `{auto:false}` / non-boolean hug flag rejected on **both** paths |
| **M2 flex wrap** | `breakFlexLines` break predicate (strict `>` keeps an exact fit; first-child-always-fits; margin/gap accumulation; empty → `[]`; nowrap → one line); a **`hugHeight` wrap row sizes its height to the stacked lines** and that equals the cells (the **fuzz-blind `cross-hug == Σ line heights`** structural check); **grow is distributed PER LINE**, not across the container; a **single wrap line still fills the container cross** (nowrap-preserving band); wrap is **inert under a hugged main axis**; **column-direction is symmetric**; a **grown wrap container wraps against its OWN main, not the stretched main** (the measure/position consistency guard); a **grown hug-MAIN wrap container still grows its children** (the measured-main override is gated on `effectiveWrap`, not `wrap` — review-found); a resize / **pending** drag that pushes a child onto a new line **grows the container incrementally**; schema-12 round-trip + a non-boolean `wrap` rejected on **both** paths |
| **M2 grid spans** | `placeGridItems` sparse forward placement (a `rowSpan` pushes later items off occupied cells; **sparse — a gap is NOT backfilled**; derives `rows > ceil(n/cols)`); **`colSpan > cols` clamps** (and would otherwise loop forever — a totality guard); fractional/non-positive spans clamp to 1; empty / 0-column total; a pathological `rowSpan` **clamps to `GRID_SPAN_MAX`**, and — **review regression** — many WIDE-spanning children in a WIDE grid stay **bounded (no `Set`-cap throw)** via the column-count + derived-row caps, while a tall thin grid is not over-restricted; a **spanning cell covers its tracks + internal gaps**; a **spanning item does NOT drive `auto` sizing** (single-span only); a `rowSpan` **grows a `hugHeight` grid** and the height **== the cells** (fuzz-blind); deleting a spanning item **reflows survivors incrementally**; schema-13 round-trip + non-integer / out-of-range spans rejected on **both** paths |
| **M2 per-side + grid-cell margins** | `resolveMargin` (a number is uniform; an object is per-side; omitted/negative sides → 0); per-side margins in a **ROW map left/right → main, top/bottom → cross** and a **COLUMN transposes** them; a **hug row's main size includes the asymmetric margins**; a **grid-cell margin insets the child within its cell**, and an **`auto` track grows to fit child + margins**; `breakFlexLines`'s `marginMain` **changes where lines break** (non-vacuous: same items wrap only once the margin is added); schema-14 round-trip + a negative side / non-object rejected on **both** paths |
| **M2 align-content + wrap-reverse** | `alignContent` distributes wrapped lines in leftover cross space (start/center/end/space-between/space-around/stretch — exact offsets on a fixed-cross container); `stretch` grows each line's band (feeding `alignItems: stretch`); `wrapReverse` reflects the lines from the far edge; both are a **NO-OP on a cross-hug container and a single line** (`freeCross == 0`); validation + schema round-trip |
| **M2 grid auto-flow** | **dense** backfills a gap sparse leaves empty; **column flow** fills down-then-across, deriving the column count (a `colSpan` under column flow spans COLUMNS — pins the transpose, which 1×1 items can't); a `hugWidth` column-flow grid derives its `auto` columns from the children; validation + round-trip |
| **M2 grid explicit line placement** | a fully-pinned item takes its `[start,end)` lines and **auto items flow AROUND it**; lines span `end − start` tracks; single-axis placement **auto-flows** (deferred, and does not throw on the missing axis); a pin **grows a `hugHeight` grid to its row** (hug == cells); validation (`start<end`, integer, in-cap) + both-paths rejection |
| **M2 fuzz** | `incremental === full` over a 300-op seeded sequence that adds **hug flags, flex-grow/shrink, WRAP (+alignContent/wrapReverse), GRID (per-row `rows`, `auto` tracks, hug, `colSpan`/`rowSpan`, `autoFlow` row/column/dense, explicit `gridColumn`/`gridRow` pins), constraints, margins (uniform AND per-side), absolute escapes, container toggles, reparents and deletes** to the M1 op set (nesting + reparent build multi-level hug chains; resize drives grow/shrink by sign, constraints from both sources, and — now that wrap and grid enter the measure pass — a child's size feeds its line/`auto` track and the container's own hug size; spans exercise the placement in both passes) |
| **Depth / mesh / lighting (schemas 40–42)** | `depth` drives display ORDER, the GPU's clip **z**, and PARALLAX (an unlayered doc returns BY REFERENCE, so a pan costs nothing); a warped node resolves to an ordinary `core.path` and is **clickable where it is drawn**; a rest mesh is the identity and is skipped; bilinear is **exact at the control points** and clamped outside the box; `lambert` is **clamped at 0** so a second light can never darken; a flat mesh faces the viewer *exactly*; a MIRRORED patch still faces the viewer; the shadow a light casts is **derived** and an explicit `style.shadow` still wins; every one validated on **both** paths + a migration from the previous schema |
| **SVG/Canvas lighting parity** | The shared pure factor sums ambient and coloured directional Lambert terms exactly like WebGL, rejects the same non-hex light colours, and treats zero valid lights as unlit. SVG emits an explicit-sRGB `feComponentTransfer`; Canvas uses the same self-contained filter before existing blur. Emitter tests prove content receives it while chrome does not, and `smoke:lighting` verifies the expected pixel in production Electron Chromium. Mesh-relief per-fragment normals and self-occlusion remain WebGL-only |
| **Discrete mode (schema 55)** | WHICH END a non-interpolatable value takes is the caller's question, and both answers are pinned against each other so neither can quietly become the other: a timeline STEPS (a drawing appears on its own keyframe) while a state transition SWITCHES (a hover means it now), asserted side by side on one fixture — without that pairing, a `blendNode` ignoring the parameter entirely would pass the timeline half. `switch` is proven to be the DEFAULT, so a caller that has not thought about it keeps what transitions were written against. `text` is the field that proves the rule generalised: it was never special-cased and behaves correctly because the rule covers it, replacing a per-property list that had already grown a clause for `src` and another for `sourceRect`. The STYLE half needs its own case — `text` is a node field, so a mutation ignoring the mode for `style` alone left every text assertion passing — using a numeric slot with a TOKEN on one end, which cannot be averaged and so falls through to whichever end the mode chose. And the CHANNEL blend needs its own again, since it is a second call site with its own argument to keep in step |
| **On-canvas text editing** | the component is React and untestable here, so what is pinned is the two answers it SHARES with the renderer, which is where a divergence would actually hurt: `overlayTransform` (a world matrix with every term distinct, so a transposed or zoom-less one is visible) and `resolveTypography`. The last test is the one the extraction exists for — it asserts that what `buildRenderModel` puts on a text shape IS what `resolveTypography` answers for the same style, so the field and the render cannot drift. Five defaults written twice is five chances for one to drift, and the drift is invisible until somebody types into a node that uses that slot. The rest was verified in the running app: the field lands on the node to the pixel at 146% zoom AND under a 30° rotation (its CSS matrix is the node's SVG matrix times the zoom), Delete and the tool keys stay in the field rather than deleting the node being typed into, and both Escape and blur close it |
| **One chord, one owner** | a chord the native menu CLAIMS is handled before the renderer sees the key, so binding it in both places leaves one copy dead and both looking authoritative — which is what I wrote first when adding Zoom to Fit. A test parses every `accelerator:` out of the electron menu and asserts none of them resolves in `resolveShortcut`. Its second half is the part that makes it worth having: it proves the check can SEE a collision (`CmdOrCtrl+D`, `Delete` and `Esc` are all bound in the renderer and must be reported), because a broken accelerator parser would otherwise let everything pass. The Edit menu shows Ctrl+Z and friends in its LABELS and sets no accelerator — the same rule from the other side, and correctly invisible to this check |
| **Zoom to fit** | the `contentBounds` fixture went blind first time and is worth the note: a node with a NaN `geometry` never reaches the guard at all, because `computeGeometry` DROPS such a node — so the mutation that deletes the finiteness check survived while the test passed for the wrong reason. A NaN in the TRANSFORM is the reachable case, and the test now asserts reachability (the node is computed, its bounds are non-finite) before asserting the behaviour. The exporter's frame is checked to be the shared bounds plus its own margin, so the two cannot drift back apart. A structural test also pins every `send("…")` in the electron menu against a `case "…"` in App.tsx — this codebase has already shipped TWO dead menu items, where the command was sent and nothing matched it, and neither side's own tests could see a gap that is BETWEEN them |
| **Skinning arithmetic** | the fixture that carries the whole idea is a bone drawn ALREADY ROTATED and still at that angle: it has not moved, so its point must not budge. Using the bone's matrix instead of `posed · rest⁻¹` snaps the artwork onto the axis on the first frame, and only a non-identity rest can tell the two apart — an identity-rest fixture passes either way. The other deliberate ones: a scaled bone carries its point outward from the BONE and not from the world origin (a `posed`-only implementation looks right at the origin); weights of 5 and 5 must deform exactly like 0.5 and 0.5, because exported weights routinely miss 1.0 by a rounding error and trusting them moves the point by the surplus; and a degenerate rest must contribute NOTHING rather than a NaN that spreads through the average. One mutation survives — skipping a zero-weight bone is a fast path contributing `moved * 0`, kept for the 4,225 points of a 64x64 mesh and noted as a measured no-op |
| **Nine-slice (schema 57)** | THE SWEEP IS BLIND HERE, and that is the lesson. All three backends call `nineSliceRects`, so a cross-backend pixel comparison proves they AGREE and can never prove they are right — mutating the shared arithmetic moves the sweep by exactly zero, which was measured rather than assumed. So the expected rectangles are computed BY HAND. Two of those hand fixtures exist only because the first eight were all 9x9: "clamp the vertical against the width" survived twice, and the pair is now in `mutate:dimensions` where that family belongs. What the SWEEP is for is the seven cases where the backends could differ — a tall box, a box smaller than its own border, asymmetric insets, an atlas region, a rotation — all within 1 channel. And what NEITHER could see: setting the field from the inspector did nothing, because `UpdateNodeContentAction` validated `nineSlice` and then built its delta field by field. A geometry test cannot see a gap in the plumbing and a backend comparison cannot either; only asking the document what it now holds can, which is the test that now exists |
| **Skinning (schema 58)** | Ten mutants, ten killed, and the run is scripted rather than remembered. The reachability problem here is sharper than usual: posed can only differ from rest through a step the REST chain does not run, so every fixture keyframes its bone — writing a different number into `geometry` moves BOTH documents and deforms nothing, which is a fixture that passes while testing air. The arithmetic is hand-computed (a bone drawn at x=10 and posed at x=30 is a +20 translation, so the bound corner lands at exactly 20), and each test carries its own falsifiable half — at frame 0 the same node must still be a `core.rectangle`. Three claims no rendering assertion could reach: that a point bound to a bone which moved exactly as its own node did stays PUT (the rest-out/posed-back cancellation), that the rest document is built ONCE for a scene with two rigged meshes rather than once per node, and — the nine-slice lesson applied before it could cost anything — that dragging a control point in the editor keeps its bindings, which only asking the document afterwards can see |
| **Authoring a binding** | Two defects here were reachable only by DRIVING THE APP, and both were invisible to a green suite. Pressing a control point recorded the pick and did not redraw, so the panel appeared on the NEXT event — every other thing a press starts only becomes visible once the pointer moves, so nothing else had ever needed the refresh. And deleting a bone left the points that named it dangling: `Integrity` runs on LOAD rather than per action, so the delete succeeded, the canvas looked right, and the file would not reopen — measured before it was fixed, not assumed. Eighteen mutants across `MeshEdit`, the delete cleanup and the pick, all killed; one started as a SURVIVOR because the fixture bound its nested bone to a mesh that was itself inside the deleted subtree, so there was nothing left to clean and the test passed against a cleanup that only looked at the id it was handed. The end-to-end check is a real click in the layers panel, a real press on the canvas, a real change event on the dropdown, then Save — and reading the FILE, because a panel that reports what it meant to store is the thing being tested |
| **Auto-binding** | Every distance is HAND-COMPUTED, because the arithmetic is the feature: a bone 40x40 at (0,-70) has its joint at (20,-50), 53.85 from the origin, and 1/50 against 1/100 normalises to two thirds and one third. The blend boundary is tested as a PAIR — a second bone at exactly 2x the nearest distance is kept, at 2x plus one unit it is not — because a rule that always kept two would pass the first alone. Ten mutants, ten killed, but one started as a SURVIVOR: every fixture used 0x0 bones, so a bone’s joint and its corner were the same point and "measure to the corner" was invisible. The fix is one bone with a real box, plus a non-default `transform.origin`, which is the only thing that distinguishes the joint from the centre |
| **Autotiling** | CONSTRUCTED fixtures, and that limitation is the finding rather than an excuse: the corpus holds no terrain data at all (no `<wangset>`, no `<terrain>`), and asking whether its maps were drawn *as if* autotiled gives 0.69 agreement for the dual grid over 22,198 cells — with the best-scoring layers using only FOUR of the sixteen masks, so their high score measures tile popularity rather than autotiling. What the tests do check is self-consistency, and the sharpest one is geometric: `flipMask`'s corner permutation is verified by pushing each corner's position through `flipMatrix` — the matrix the backends actually draw with — rather than by transcribing the same idea twice. Six classes are DERIVED by orbiting the masks and asserted to partition all sixteen; each table entry must satisfy `flipMask(entry.flip, maskOfItsOwnArt) === maskItIsFiledUnder`. Nine mutants, nine killed, including mirror-before-transpose |
| **The tile brush** | Driven in the RUNNING app as well as in jest, because the half that matters is the wiring: the Map workspace, the panel appearing for a selected tilemap, the sheet picker, a drag, Ctrl+Z, erase and alt-click, with every answer read back out of the SAVED document rather than from the action's return. A click on the real 968x526 sheet at column 3, row 2 of its 57-column 1px-gutter grid selected tile **117**, and a drag laid a contiguous 6-cell run that one undo removed. Nine mutants, nine killed, plus one CONTROL mutant that should survive and does — a battery where everything dies has not been shown to discriminate. The one failure in the whole exercise was the harness's: a selector matching both `aria-label` and a workspace tab's `title` made "click Paint" switch WORKSPACE, which read as the app ignoring the button |
| **The weight brush** | Every falloff is hand-computed against `(1 − t²)²`: a point 100 away under a 200 radius is t = 0.5, so the profile is 0.5625 and the step is that times the flow. Nineteen mutants, all killed — but FIVE started as survivors and each was a bad probe rather than a missing guard, which is its own lesson. Two mutants were no-ops I had written myself (`t >= 1` vs `t > 1`, where the formula already gives zero); one guard turned out to be genuinely dead and was DELETED rather than documented, because the unchanged-weight check below it already covered the case; and the coalescing probe passed against a first dab that coalesced, because history keys by `ActionId:nodeId` and I had put a GEOMETRY edit in front of it — only a mesh edit on the same node can merge, so only that proves anything. The rescale test needed an UNEVEN pair for the same reason: two equal weights stay equal under any rule that touches them |
| **Clipping (schema 59)** | Fourteen mutants, all killed, and FOUR started as survivors — every one a blind fixture rather than a missing guard. No auto-layout, so the computed box equalled the stored one and "use stored geometry" was invisible; no childless node, so "a leaf clips too" was; and nothing drawn AFTER a clip closed, so removing the restore from the layer transition still balanced. Two real bugs came out of writing them: the renderer clipped the frame’s OWN ink while `hitTest` did not — a node is in its own layer chain, which is right for a fade and wrong for a clip — and a clip left open at the end of a frame leaked its `save` into the overlay. The oracle for the second is frame-wide save/restore BALANCE, not position: every item draws inside its own pair, so the last restore says nothing. Verified live on all three backends, which implement it three different ways |
| **Blend modes (schema 60)** | The MEASUREMENT is the design: 65 of 5,279 SVGs blend, naming only overlay/multiply/screen, and all 92 Aseprite layers are normal — so three modes, not eighteen. Seven mutants, all killed, and the falsifiable halves matter more than usual here because a backend that set ONE mode on everything would pass every "does it blend" assertion: each backend is checked both for setting it and for LEAVING IT ALONE when the shape is unblended, and chrome is checked separately because a handle tinted by the art beneath it is unreadable. `Paint.blendMode` is REQUIRED rather than optional, which is why eleven paint literals had to name it — the compiler asking each one is the opposite of the field-by-field rebuild that dropped nine-slice. The WebGL gap is a test of its own: the header must SAY it does not blend |
| **Blending on the GPU** | The oracle is CROSS-BACKEND PIXEL EQUALITY, measured by capturing 1x1 screenshot clips and decoding them — `readPixels` returns zeros here because the context has no `preserveDrawingBuffer`, which the first attempt reported as "the blend draws nothing" and would have been believed if the screenshot had not disagreed. All three backends now return 68,95,0 / 255,228,204 / 136,190,153 for the same four pixels, which is the W3C formula to the channel. What jest CAN hold is the mode table: `BLEND_CODE` must cover exactly `BLEND_MODES` and map them to distinct numbers, because a mode added without a code would silently render as multiply |
| **`core.tilemap` (schema 61)** | Thirteen mutants, thirteen killed, and the fixtures are deliberately NOT square: the grid is 3x2 so reading it column-major shows, and the sheet has margin 2 and spacing 1 so the per-tile arithmetic is checkable on paper (tile 5 of a 4-wide sheet is at 19,19). The window tests pin the INCLUSIVE far edge in both directions — a window ending one unit into a cell shows it, one ending exactly on the boundary does not — because flooring instead leaves a one-tile gap that only appears while scrolling. Unifying the slicing with the Tiled importer’s copy immediately broke three of ITS tests: the importer had guarded a degenerate sheet and the shared version had not, so `index % 0` produced a NaN source rect. That is the argument for one implementation, made by the tests of the one that already existed |
| **A `.tmx` with SEVERAL tilesets (schema 67)** | The oracle is the IMPORT, not the XML. `tilemapForLayer` finds a cell's set BY GID RANGE, so re-reading the exported file answers "which picture does this layer draw from" without being told — and both halves are asserted, because the indices alone say the arithmetic is right while only the SHEET says the layer landed on the set it came from. The two fixture sets are cut DIFFERENTLY (4 columns against 2) for exactly that reason; with equal cuts, a layer resolving to the wrong set is invisible. A third layer naming the first set again is what proves a set is entered once per SET rather than once per layer. The object fixture carries one tile object from EACH set, or a document where every object belongs to the last one would pass with the sets simply swapped. Eight mutants, seven killed and one the deliberate control — and the eighth had to be RETARGETED: replacing the `!set?.sheet` guard with `!set` does not compile, because `Tileset.sheet` is nullable and `used[]` cannot be built from a set without one, so tsc enforces the guard's existence and what needed a fixture was the REASON. A layer dropped in silence is the failure this codebase keeps finding. **INDEPENDENTLY CHECKED AGAINST REAL FILES**, which the jest fixtures cannot be: Tiled's nine `sewer_automap` rule maps are the only real two-tileset maps here whose LAYERS separate by set (34 layers over 2 sets each). Each was imported the way `App.tsx` imports one, exported and read back — every cell of every layer identical, every layer resolving to its own sheet, no notes, and `rule_006` writing `firstgid=1 tilecount=6` and `firstgid=7`, which is the second gid the ORIGINAL file states. The check is falsifiable and was falsified: with the one-firstgid behaviour put back, all nine fail. They are NOT vendored — this repo deliberately does not carry Tiled's bundled example data (see `test-fixtures/tiled/README.md`), so the structure lives in synthetic fixtures and the real run is a measurement, not a suite |
| **A COLLECTION tileset drawn (SVG + Canvas)** | THE FIXTURES' TILES ARE THREE CELLS TALL, and that is the whole design: a collection tile is anchored BOTTOM-LEFT of its cell so art taller than the grid stands over the row behind it, and a fixture whose tiles are exactly cell-sized cannot tell that from top-aligning. The corpus is nowhere near cell-sized — 256x352 and 256x512 art on 232x110 and 256x128 cells. The flip fixture uses **FLIP_V, not FLIP_H**, for the same reason and it was found by a surviving mutant: `flipMatrix`'s translation term for H is the width either way, so an H-only fixture cannot tell the TILE's box from the CELL's, while V puts the height in the answer (48 against 16). A second survivor came from the sheet-backed CONTROL having no per-tile records — a sheet set may carry `tiles` for weights alone (25 in the corpus), so an empty array satisfied "no pictures" for the wrong reason. Four mutants, all killed after those two fixtures were fixed. Verified live: SVG emits six `<image>`s at the overhung y-positions, Canvas's own pixels put the tall tile's white cap two cells above its row, and the row below's overhang correctly covers the tile behind it. THE CROSS-BACKEND DIFF WAS BLIND FIRST — clipped at the window's corner it compared two identical LAYERS PANELS, 233,289 pixels and zero differing, not one of them the map. Re-clipped to the canvas: 0.9% differing, worst channel 101, all of it the top edge row — and the SHEET-backed control differs MORE (2.9%, worst 202), so that is a pre-existing rasterizer edge difference rather than anything this added |
| **Tile anchoring** | The assertions are the two files that PROVE the rule, with their real numbers: `perspective_walls` is 64x64 art on 31x31 cells declaring `<tileoffset y="0">`, and `isometric_grass_and_water` is 64x64 on 64x32 declaring `y="16"` — both small, which is only possible if the default anchoring already stands the art up; top-alignment would have needed `-33` and `-32`. The fixture that matters most is the one that must NOT move: cell-sized art is asserted unchanged, because 45 of the corpus's 53 layers are exactly cell-sized and a fix that shifted them would be a regression dressed as a correction. Measured on real files: 348 tiles move 4px in Scribble Dungeons' `sampleMap.tmx`, 51 move **384px** in `isometric-sample.tmx`. Three mutants, all killed — including one that measures the cell's WIDTH instead of its height, which is identical on every square grid and only an isometric fixture can see |
| **A tileset that states neither its columns nor its image size** | THE SWEEP IS THE TEST'S AUTHOR here. 46 `<tileset>` declarations in the tree, 32 with no usable `columns`, 6 of them collections, and of the 26 sheet-backed ones **25 already worked** — `deriveGrid` recovers the count from a DECLARED image size, which is why the sewer maps round-trip. Exactly ONE file states neither, so the fixture is that file's own XML rather than an invention. Its `<tileoffset>` is asserted to SURVIVE the re-derive, because a rebuild that reassembled the record field by field would drop it — the failure this repo has now paid for five times. The half that keeps it honest is the negative: a set that declares its own size is asserted to come back IDENTICAL (`toBe`, not `toEqual`), so a measured bitmap can never contradict the file. Measured end to end: 0 → 79 cells for `perspective_walls.tmx`, and 2,530 / 26 / 400 / 10,618 unchanged for four maps that already worked. Three mutants, all killed — the third only after two rewrites, because `if (false)` and `entry.loaded` both fail to COMPILE (TS18048: `img` is what got narrowed, not `entry`) |
| **The runtime's first slice (M18)** | EVERY NUMBER IS HAND-COMPUTED from the two constants: gravity 900 px/s² and a step of 1/60s, so one step adds exactly 15 px/s and moves a resting body 0.25 px. A second's fall is asserted as **457.5 px**, which is the DISCRETE integral — 450 is the continuous one, and a test asserting it would be quietly wrong about what a fixed step does. The collision fixtures are built to be able to fail: the seam test puts two floor tiles edge to edge because resolving both axes at once snags exactly there, and mutating the code to do so fails it (checked). A KNOWN LIMIT IS PINNED RATHER THAN LEFT TO BE FOUND — collision is discrete, so a solid thinner than one step's travel is passed straight through, measured at a 2px floor letting a body reach y=11,287; the same test asserts a 24px floor catches it, which is the rule that makes a real level safe. VERIFIED LIVE, three consecutive runs: a crate falls **590/596/602 ms** against a hand-computed **589 ms** and lands exactly on the floor's top. The probe found its own bug first — an in-page rAF sampler hangs when the window loses focus, and an unthrottled CDP poll fired 2,443 evaluations in four seconds and starved the very loop it was measuring. **SLICE 2 (input)** adds the numbers a player feels: a walk is a SET speed, so 60 steps at 220 px/s is exactly 220 px and releasing stops it dead; a jump is stated as a HEIGHT (`v = sqrt(2gh)`) because a height is what a level is built from, and the peak is asserted within a step's worth rather than at the continuous number. THE EDGE IS THE INTERESTING TEST: holding jump for two seconds must produce exactly ONE landing — without the edge a body bunny-hops for as long as the button is down — and releasing then pressing again must jump a second time, or the edge would be a one-shot. Driven live with real key events: the crate walked **132 px in 600 ms** (220 px/s, exactly), jumped, and came back. The keyboard guard was checked BOTH WAYS, which is what showed my first claim about it was wrong: `w` is not a tool shortcut at all, but an ARROW is `Nudge by 1`, which dispatches a `TransactionAction` — five presses while stopped moved the crate 268 → 273, and the same key while playing moved the body and left the document alone |
| **Per-tile collision (M18 slice 3)** | THE FIXTURE IS A LEVEL WITH A HOLE IN IT, and that is the whole design: a tilemap is ONE node, so a body standing over the gap would prove the collision reads the LAYER, while one that falls through proves it reads CELLS. Its floor is also a row of separate solids — slice 1's seam problem once every 16px — and the walk test crosses four of them at constant y. AND EVERY TILE FIXTURE HERE WAS SQUARE, which cannot tell `col * tileWidth` from `col * tileHeight`, the exact swap this battery is named for; a 32x8 grid was added for it, where a mistake on either axis moves the cell 24px, and the swapping mutant dies on that fixture alone. MEASURED on a real 10,618-cell map with every sheet tile solid: **0.0285 ms a step for one body** (0.17% of a frame), 0.79 ms for fifty, and `tileSolidsNear` is 6 microseconds a box — the cost scales with BODIES, not with the level. Verified live: a crate lands on the tile floor at exactly the row's top, walks across four seams, and falls through the hole at precisely the screen x the hole occupies |
| **Surface friction (M18 slice 4)** | THE MEASUREMENT PICKED THE FEATURE AND KILLED ITS NEIGHBOUR. `friction` is the corpus's second most-declared property and **44 of its 45 sit on STATIC objects** — it describes what you stand on. `floating` is third (24) and every one of its 24 is static too, so a body that never moves cannot be exempted from a gravity that never touches it: measured, and NOT implemented. Applied as Coulomb, `a = mu*g`, which is why the slice brought no new constant — the distances belong to the model rather than to taste: 220 px/s on mu=1 slides 26.9px, on 0.45 it slides 59.8px, on 0 it never stops. THE FIXTURE THAT MATTERS MOST IS THE DEFAULT: a surface saying nothing is GRIPPY, because 44 of 45 say 1, and the mutant that flips it to ice makes every level in the tree frictionless — the loudest wrong default and the easiest to ship. And `Number("")` is 0 AND FINITE, so an empty value sails past an isFinite check and becomes ice; the corpus really holds one. The comment beside that code warned about it and the first version did it anyway, so that mutant pins a defect that shipped rather than a hypothetical |
| **Regions and events (M18 slice 5)** | THE CORPUS DEFINED THE RULE, not me: **26 objects carry a class and no `bodyType`** (coin, spikes, exit, Trigger, Location, NPC, Sign) and **51 carry a `bodyType` and no class** — the collision geometry — and NOT ONE carries both. So "classed, and not a body" is the data's own split. The tests are about EDGES rather than states: a coin is collected once, so entering is asserted to fire exactly once across ninety steps inside it, and the mutant firing it per-step dies on that alone. Leaving is asserted to survive the region being DELETED under the body — a collected coin that vanishes must still report the leave, or a counter drifts up by one every time something is removed. `player-start` is a real POINT with no width or height, so a zero-area region is asserted to be skipped: a position is not a volume. And a region is asserted NOT to stop a body, because reporting is not colliding. Verified live to the status line: "enter coin" as the crate falls in, "leave coin" as it walks out |
| **World space (M18 slice 6)** | NOT A FEATURE — A DEFECT THAT HAD SHIPPED, and the header had called it hypothetical. A node's `geometry` is stated in its PARENT's space and the runtime read it as the world's, so a floor stored at (10,200) inside a frame at (100,50) was collided against fifty pixels above its own art. It is not exotic either: the Tiled importer puts every object of an object layer INSIDE a frame, which is how the corpus's collision geometry arrives. EVERY FIXTURE IN THIS FILE WAS A FLAT DOCUMENT until then — all roots, where stored space and world space are the same thing, which is the purest way to be blind to it. The tests nest TWO levels deep, because one level passes by accident under several wrong compositions; they assert the SYMMETRIC half (a body's position is written BACK into parent space, or a nested body gains the frame's offset every frame and accelerates away); and they assert what is REFUSED — a rotated or scaled ancestor, an auto-layout container whose children have no stored position, a missing parent and a cycle, each named by `runtimeExclusions` rather than dropped in silence |
| **One-way platforms (M18 slice 7)** | THE FIRST INVENTION in this module rather than a reading of the corpus, and it says so: nothing in the tree declares a platform you jump up through, so `bodyType=oneway` is a CHOICE — a new VALUE on an existing field, because an unknown word is already not a body and a level written before it behaves identically. TWO FIXTURES WERE WRONG BEFORE THEY WERE RIGHT. The "passes up through it" test jumped from ON TOP of the platform, where a body starts exactly on the surface and moves AWAY — nothing overlaps, the rule is never asked, and a mutant survived it untouched; the body has to rise INTO the slab for the case to exist. And the mutant that survived turned out to be EQUIVALENT rather than a gap: `vy > 0` is implied by "was above", since the only motion between the two tests is `y += vy * dt`. The term was DELETED rather than tested around, and the mutant retargeted at `<=` against `<` — the boundary where a body resting on the surface has `was.y + h` exactly equal to the platform's top, and `<` drops it through the thing it just landed on |
| **The GPU tilemap** | The oracle is again CROSS-BACKEND PIXEL EQUALITY, and the fixture is built to make one sampled pixel a complete answer: a generated 2x2 sheet of FLAT colours, so every pixel of a cell should be exactly its tile’s colour and any bleed, shear or off-by-one shows as a colour that is not on the list. Six cells sampled — including a deliberately EMPTY one, which must show the page through it rather than tile zero — and SVG, Canvas and WebGL return the same six. Five mutants on the index packing, four killed; the fifth is a measured no-op kept for readability (`& 0xff` cannot differ from plain assignment into a `Uint8Array`) and says so in the code |
| **Cell orientation (schema 62)** | Nine mutants, nine killed, and the fixture design is the point twice over. In jest each matrix is checked by where it sends TWO corners, because the transpose leaves (0,0) alone and a one-corner check cannot tell it from the identity — and one assertion demands all eight combinations give eight DISTINCT arrangements, which is the property the feature rests on. Live, the tile is QUARTERED into four colours rather than flat: a flat tile cannot tell one orientation from another, and sampling two quadrants of each of eight cells gives eight distinct pairs, identical on SVG, Canvas and WebGL. The first live probe sampled ONE quadrant and could not separate 0 from 4 or 3 from 7 |
| **The eyedropper** | Eleven mutants, all killed — one after a fix, and it is the familiar shape: every gradient axis in the fixtures ran along x, where a projection and a plain distance ratio give the same answer, so "ignore the axis direction" survived until a DIAGONAL axis was added. Three of my own expectations were wrong before the code was: a ramp 1% along really is #030303 not #000000, a blend of 127.5 rounds UP, and the two radial formulas I claimed differed happen to agree exactly at the point I picked (both 0.5) — so that assertion was wrong AND backwards. Driving the app found two more: over a `core.image` the pick fell through to the placeholder fill underneath the bitmap, and the swatch the tool writes to only rendered when a raster was selected, so the pick worked and had nowhere to show |
| **Handles on a posed mesh** | REPORTED FROM A SCREENSHOT — a rigged shape deformed and left its control points behind in a grid. Measured before fixing: the ink’s corner at x=80, the handle at x=0. Chasing it turned up a SECOND defect that predates rigs entirely: the drag added a world delta to a stored fraction, so on a 90° node a +10 pull moved the handle (−4.5, +8.9), away from the pointer — and the comment beside it claimed rotation was "refused rather than silently skewed", which it was not. Both are now solved against the same map, seven mutants all killed. The ordering guard for the picker chain broke twice while fixing this and is worth the note: it sliced 500 characters from the call site, which four lines of new comment overran, and then reading to the next semicolon landed INSIDE a comment containing one. It strips comments now — a guard that fails when somebody explains the code is a guard that gets deleted |
| **No gesture breaks the file** | THE ORACLE IS THE RELOAD, not "did the action succeed" — and that distinction is the finding. Sweeping the five operations that can move or remove a node against a rigged document, THREE left a document `deserializeDocument` refuses: dragging the shape into a group, dragging the bone out of one, moving the shape to the root. Every one reported success and left a canvas that looked right. The sibling rule had been a refusal in `Integrity`, which put an unopenable file one ordinary gesture away; it now lives in `resolveMeshes`, where a binding can be INERT instead of invalid. The sweep is a real test now, one case per gesture, plus its other half — that the binding SURVIVES every gesture that leaves the mesh standing, because a regrouping must not cost the author their weights. The companion audit found nothing: every write to inspector-visible editor state already redraws, so the missing-refresh defect really was one instance rather than a family |
| **Module headers** | Swept all 151. **One was stale**: `emitWebGL` declared shadow and blur "ignored … needs a render target this backend does not allocate" long after it grew the render targets — and nothing could have caught it, because the claim and the code share a file, so `doc-drift` has no pair to compare. `npm run header-claims` lists the sentences that CAN rot (absence-claims about this codebase’s own backlog, not statements about the world); it is advisory like `doc-drift`, with a measured rate of 1 stale in 8, and it is verified by reintroducing the emitWebGL sentence and watching it fire. The baseline is 6, each read and still true. A SECOND check was built and THROWN AWAY: "every symbol a header names must still exist" gave 8 hits and 0 defects — six were other projects’ names (`NinePatchRect` is Godot’s, `JOINTS_0` is glTF’s), one was a path into `docs`, and one was this codebase naming a dead predecessor on purpose. A rule whose entire yield is correct prose punishes recording provenance, and a check that cries wolf gets switched off. It was also VACUOUS on the first run — the haystack included the headers, so every token matched the sentence being checked; found by injecting a symbol that existed nowhere and watching it pass |
| **Rasters on the GPU (schema 55)** | the surface is FOUR SOLID QUADRANTS, so a flipped or transposed upload is unmistakable — a single-colour fixture would pass whatever the orientation. Two more cases exist only to make specific mutations fail: TWO different rasters in one frame, because one texture object is shared and a key that does not distinguish two payloads paints the second shape with the first one's pixels (a single-raster case cannot tell that from correct, and it is the only case that mutation breaks); and a 2x2 surface blown up to 180x100, which puts the quadrant boundary in the middle of the shape so LINEAR filtering has nowhere flat left to hide. The gap it closed was total: a painted canvas drew NOTHING on this backend, 229 channels from the other two, because a raster's href is an identity key and `resolveImage` had nothing to fetch |
| **Opacity groups on the GPU (schema 32)** | a stack of render targets, one per nesting depth, verified only by pixels — twelve cases now agree to within 2 channels where the group ones were 137 apart. Every mutation breaks exactly its own cases, and the misses are as informative as the hits: removing the feedback-loop unbind breaks three group cases but NOT the one whose child has a shadow, because that item's effect detour already unbinds; sharing one target across depths breaks only the NESTED case; dropping the end-of-frame close breaks every case that ends inside a group and spares the one with a sibling after it. One mutation SURVIVES and is kept anyway — forcing the depth test on inside a layer changes nothing, because GL says a depth test against a framebuffer with no depth attachment always passes. It is written out for the reason the effect detour gives for its own `disable`: relying on an attachment nobody asked for is worse than one redundant call per layer |
| **Backend divergence (the sweep, not a jest test)** | with the gradient oracle built, the same comparison was pointed at everything that already existed — fills, strokes, dashes, corner radius, opacity, translucent hex, ellipse, both fill rules on a self-crossing star, shadow, blur, rotation, opacity groups. Twelve of thirteen agreed to within 2 channels. The thirteenth, an opacity GROUP, was 55 channels off on Canvas and 137 on the GPU: Canvas folded each group's alpha into its items (a stated approximation, but wrong in the ordinary case, since a group is usually a group because its parts touch) and the GPU ignored `model.groups` entirely and undocumentedly. Canvas now opens a real offscreen layer per group run and the GPU a stack of render targets; all three agree. The lesson worth keeping: a sweep is cheap once the harness exists, and pointing it at the OLD features is where it pays |
| **GPU gradients (schema 56)** | a fragment shader cannot be unit-tested and a broken one leaves `gl.getError()` at 0 while painting nothing, so the ramp is verified by PIXELS against the SVG backend — eleven cases, worst channel difference 1–2 (the GPU rounds where the other two do not). Every mutation breaks exactly its own case: swapping the box fold spares userSpaceOnUse, ignoring the focus breaks only the off-centre radial, dropping stop-opacity only the fading one. TWO fixture gaps had to be closed before the sweep discriminated: a case with BOTH a box fold and a `gradientTransform` (with either an identity the two commute, so a reversed composition survived — and the same gap was hiding it in the Canvas backend), and a case with node opacity below 1 (everything else multiplied by one). A third case exists only for the GPU: a flat shape drawn AFTER a gradient one, because uniforms are sticky and a draw that says nothing inherits the previous ramp — the `setLineDash` leak again, one backend along. Edge pixels are excluded by asking the REFERENCE whether its own neighbourhood is flat: three rasterisers antialias a boundary differently and always will, and before that mask a rotated node read as a 34-channel disagreement that was entirely edges. The CPU half — the fold, the inverse, the caps, every reason the backend refuses a ramp — is ordinary jest |
| **Opacity group layers (schema 32)** | `layerTransition` is the sequencing all three backends share, and its fixtures are the cases a naive implementation passes anyway: a shared prefix that must STAY open (closing and reopening composites a group in two pieces), equal-length paths that are DIFFERENT groups (a `prev.length !== next.length` check calls that a no-op), and the same id at a different depth (matching by membership leaves a layer open the item is not inside). The canvas half needed one more fixture than it looked like: with a single group and nothing after it, deleting the in-loop close still passed, because the end-of-frame sweep composited the layer anyway — a SIBLING after the group is what separates "closes when the run ends" from "closes eventually" |
| **Canvas gradients (schema 56)** | verified TWICE, because the unit tests can only see the call sequence. A browser harness rendered the same `DisplayList` through both backends, rasterised the SVG and compared pixels: seven cases — objectBoundingBox, a diagonal axis on a non-square box, userSpaceOnUse with a sheared `gradientTransform`, a radial ellipse, an off-centre focus, stop-opacity, and a rotated node — all pixel-identical, worst channel difference 0. And it is FALSIFIABLE: flattening the ramp again puts all seven at 255, swapping the box fold breaks exactly the five objectBoundingBox cases and leaves userSpaceOnUse at 0, skipping the ramp's transform breaks only the case that has one, and ignoring the focus breaks only the off-centre one. The harness lied at first — it polled for a result global a previous run had left behind, so every number was one step late, which made a real regression read as a pass. In CI the mechanism is pinned on the call log, including that `save`/`restore` stay BALANCED: deleting the ramp's own restore passed every ordering assertion, because the item's outer restore also comes after the fill, while what it actually leaves is a CTM leaking into every shape drawn afterwards |
| **Gradient handles (schema 56)** | the fixture node is at (40,70) and 200x50 — NOT at the origin and NOT square — because a handle that dropped the world placement or swapped the box axes lands on the right answer for a 100x100 shape at (0,0). The `userSpaceOnUse` case carries a matrix scaled 2 in x and 1 in y, so an ignored `gradientTransform` and a symmetric one cannot look alike. The picker is asserted to agree with the producer at every handle it draws, which is the drift `vertexHandleAtPoint` was written against. The PICK ORDER is a structural assertion over `ToolController.ts` source — gradient over mesh over vertex over corners — since no unit test of four pickers can see which is asked first. And a live drag found what none of it could: the SVG backend's `line` branch spells its paint out by hand and had never emitted `stroke-dasharray`, so the axis drew solid while Canvas and the exporter dashed it — no line in the display list had asked for a dash before |
| **GradientEdit** | the operations are unit-tested and the PANEL is not — a React component has no fixture here, and both of this slice's real bugs were found by driving the running app. One: the drag handler fed every move the gradient from the render that installed it while advancing the index against the NEW list, so the moment a drag reordered the stops it started moving a different one. Two: `withKind` centres a radial on the linear axis's midpoint, and SVG's default axis lies on y = 0 — so "radial" pinned the highlight to the shape's top edge. Neither is visible to a unit test of the operations, both were obvious in ten seconds of dragging, and the fix for the second went into `gradientFromColor` (a linear ramp does not record where it sits perpendicular to itself, so a conversion cannot recover it — but a new gradient can be authored down the middle). The fixture for the operations has three stops at three offsets with three colours and two distinct opacities: two stops cannot see a helper editing the wrong end, and equal opacities cannot see one that carries the colour and drops the alpha |
| **Importing a gradient (schema 56)** | the corpus MEASURED the coverage and then disqualified itself: 2,785 imported shapes carry a real ramp and 99.78% land on the part of the ramp that paints them (the sweep maps each node box back into gradient space and reads the parameter t, which is falsifiable — dropping the node-normalisation fold takes it to 24%). But NOT ONE of the 2,491 gradient fill references in 5,279 files uses `objectBoundingBox`, so three mutations of the box fold survived the whole sweep. Everything about that fold is asserted on hand-computed arithmetic instead, on a box that is neither square (8×20) nor at the origin (4,5) under a group that is moved — the three properties a swapped dimension, a dropped origin and a reversed composition each need in order to show. A sweep that passes is not coverage; what it exercises has to be counted |
| **A gradient as a fill (schema 56)** | the round-trip test is the one that earns its place: `isValidNode` still required a STRING fill, so every gradient document would have loaded as "malformed" — and no amount of model or renderer testing would have found it, because both sides of the seam were correct. The load-refusal test is its twin, proving the serializer's shallow gate hands the semantic half to `gradientError` rather than restating it. Every ramp in the fixture has four DISTINCT coordinates and stops with distinct offsets, colours and opacities, so a swapped axis or a dropped `stop-opacity` cannot hide behind symmetry. The `<defs>` test asserts the REFERENCE as well as the def: a file that defines a gradient nothing uses renders as no fill at all, and asserting only the def would pass on it. Token resolution is asserted under the DARK theme, since the light value is also a legal hex string and a one-theme fixture could not tell resolution from a lucky pass-through |
| **Import panel (live only)** | UI wiring, so it is verified in the running app rather than by unit tests — the same rule the other DOM shims follow. Driven end to end over CDP: load the tile-sheet demo, select its image with a MOUSE event (the tool controller listens for mousedown on the canvas container, so a PointerEvent on the SVG reaches nobody — an hour lost to that), open Import, enter an 8px cell, slice. The panel reports `2x2 = 4 cells, 3 frames apart`, a timeline appears running to frame 9, and scrubbing steps the node's region `0 0 8 8` → `8 0 8 8` → `0 8 8 8` → `8 8 8 8` at frames 0/3/6/9, holding between them — a sheet turned into a playing animation entirely through the UI, with the demo's other two nodes untouched. The atlas path is driven the same way: pasting an irregular descriptor lists its sprites by name and picking one sets the region fields to 3,3,5,5, both the odd position and the odd size landing |
| **OBJ geometry and materials** | the fixture that matters gives ONE position two different normals, because that is the only shape that separates a correct reader from the obvious wrong one — a reader keyed on the position index emits 3 vertices where 6 are needed, loses no triangles, and shades a hard-edged model like a soft one. The corpus oracle is correspondingly sharper than "did it parse": a SEPARATE pass counts the triangles each file states (n-2 per n-corner face) and the reader must produce exactly that number, which is the only check that sees a polygon truncated to its first triangle, plus every index in range, counts agreeing, positions finite, and every normal unit length. Against the tree: 5,413 of 5,416 files read (the other three are 70-byte files containing a comment and an `mtllib` line and nothing else — refused by name), 13,852 material runs, 2,687,220 triangles, 3.7 unique vertices per stated position. Quads and a 13-gon are asserted to become 2 and 11 triangles. All four face forms are covered, with `v//vn` asserted specifically because a split that collapsed the empty middle field reads the normal as a texcoord. Negative indices are tested although NO measured file uses one — which is exactly why. CRLF is asserted on the Z of a vertex and the last corner of a face, the two tokens a stray carriage return silently zeroes. `Tr` is asserted to be the inverse of `d`, and a `map_Kd` with options is asserted to yield the path rather than `-s`. Normalisation is asserted with a length-0.1 normal from the real files and with a ZERO normal, which must stay zero rather than become NaN |
| **glTF materials and textures** | the important fixture is the EMPTY material, because the defaults are what carry the corpus: 4,489 of 7,955 measured materials state no `baseColorFactor`, so a reader defaulting to black renders 56% of the tree wrong with no field missing for a check to see. Stated values are asserted with numbers no default could produce, and ZERO is asserted for both metallic and roughness — `??` keeps it and `||` silently replaces it with 1, which is the difference between a mirror-smooth material and a fully rough one. Asserting only metallic left `||` alive on the roughness line until a mutant said so. A THREE-component colour is asserted to FALL BACK rather than be taken as RGB-with-implied-alpha, since taking it leaves alpha undefined and reaches a renderer as NaN. The two-hop lookup is proved discriminating by a fixture where the hops DISAGREE — texture 0 points at image 1 — so a reader skipping the indirection gets a different, real-looking picture rather than nothing. Buffer-backed images are asserted to take their offset from the bufferView, `data:` URIs to stay URIs, and every dangling reference to be null rather than a throw or a wrong picture. Independently checked against the tree: 7,955 materials, all 4,255 base-colour textures resolving, zero missing, zero slices past the buffer, zero non-finite numbers. 15 of 15 mutants killed, after one equivalent was removed rather than tested around |
| **glTF geometry** | fixtures are a GLB assembled from the SPEC byte by byte, never from the parser, and the triangle in them is deliberately INTERLEAVED — a fixture with tightly-packed attributes cannot tell a stride-aware reader from one that ignores stride, which is the single most important thing to get right here. The packed path is asserted separately, since both have to work rather than one of them. The independent check is the tree: all 5,286 real files read, 9,288 primitives, 1,442,459 triangles, 3,006,092 vertices, under an oracle that CAN fail — every index in range, every attribute count agreeing, every position finite with a sane bounding span, and **every normal of unit length**, which is the sharpest stride check there is because a normal read from the wrong offset is almost never length 1. Index widths are asserted with values that EXCEED the narrower type's range (70,000 for a uint32, 40,000 for a uint16, 200 for a uint8) — two survivors showed that small indices read identically at every width on a little-endian machine, so the original fixtures proved nothing about the width at all. The BIN chunk is asserted to be found by TYPE with an unknown chunk planted before it, since the spec allows any number and taking "the second chunk" hands back an extension's private bytes as vertex data. Node composition uses order-dependent numbers (a child at +10 inside a parent scaled by 2 must land at 20, not 12 or 20-by-coincidence), the translation is asserted in the last COLUMN because a transposed matrix is invisible on an unrotated model, and the quaternion's w is asserted LAST via a quarter turn that sends x to y. A cycle is asserted to be noticed rather than walked until the stack gives out. 39 of 39 mutants killed |
| **Tileset self-consistency** | the oracle that would have caught the silent one, asserted on the exact shape of the real failure: a set declaring 348 tiles in a 256x352 image. Its discriminating power is not assumed — run against the PRE-FIX reader it reports that set's last tile at y=122,144, and run against the current one it reports nothing across all 29 tilesets in the tree. WIDTH is asserted as well as height, because every natural overflow runs off the bottom (rows are what a count adds) so a height-only check passes everything a fixture naturally produces. The exactly-full boundary is asserted from BOTH sides, and spacing is asserted to count — 4 columns of 16 with a gutter need 67 pixels, so a sheet that fits without gutters overflows with them. Four things that are NOT mismatches are each asserted silent, and each was a mutation survivor first: a collection (no grid to overflow — the very files that motivated this), a set carrying both a sheet and per-tile images (its tiles answer, so the grid is unread), a dimensioned `<image>` with no source (measurable size, nothing to draw), and a set with an image but no count (no claim to check). A tile bigger than its whole sheet leaves the grid unindexable rather than overflowing it, and is reported as that instead. Two guards are enforced by the COMPILER — removing either leaves `imageWidth` possibly-null in a comparison or dereferences a possibly-null rect — so those mutants were re-authored to keep the narrowing and change the behaviour. 10 of 10 killed |
| **Collection tilesets, offsets and quoting** | found by SWEEPING every reader over all 88,815 files rather than by reading the spec — but the sweep gets less credit than it first appeared. It failed on two files, and it failed on them for their QUOTING, not for being collections: the two use single quotes, so the attribute reader returned nothing and the set had no image at all. The THIRD collection set — the largest, 348 tiles — uses ordinary double quotes, so the old reader took its first tile's image as the sheet and it PASSED the sweep silently. It was found by opening the two failures and reading them, and that is why `tilesetOverflow` now exists. All three are covered from the EXTERNAL merge as well as the embedded path, because all three real collection sets are `.tsx` files a map names — a test that only built them inline would have missed the case that actually occurs, and did until a mutant said so. The set's own `image` is asserted to stay NULL, since a collection's first `<image>` belongs to its first `<tile>` and taking it as the sheet gives a set whose every cell is cut from tile zero's picture. Two embedded sets are asserted not to swallow each other's tiles. A `<tile>` with no image is asserted NOT to make a set look like a collection — sheet-backed sets carry those for animation and collision data. A tile with no source and one with no id are both dropped rather than kept as holes. The size asserted is the IMAGE's, not the set's, because the real files declare 232x110 while every tile in them is 256x352. GID 0 stays empty for a collection declaring `firstgid="0"`. The offset is checked through the external merge, where the four real ones live. Single quotes are checked directly, and the back-reference is checked with an apostrophe inside a double-quoted name. 15 of 15 mutants killed, after one survivor exposed the missing external-collection case, one was an equivalent fast path that was DELETED, and one never compiled |
| **Tile transforms** | the eight flip combinations are checked by COMPOSITION, not by restating the table the implementation carries: the expected matrix is built from the three reflections in the format's own order — transpose, negate x, negate y — and compared against `R(t)*S(sx,sy)`, which is the linear part `Matrix.compose` builds. A test that listed the same eight answers would agree with a wrong implementation. Each answer is also asserted to pass `transformError`, since a tile that cannot be placed is no use, and to use a quarter turn with ONE axis flipped — two flips would give two ways to describe one cell. The unflipped case is asserted to be the exact identity, or all 123,872 unflipped cells in the tree would carry a transform. Negative zero is normalised on both sides and said to be an artefact of the assertion rather than of the matrix. 10 of 10 mutants killed |
| **The importer's transaction** | the sequence the map importer emits per cell — create, patch the region, turn — is asserted as ONE transaction in which every action after the first names a node that does not exist when the action is CONSTRUCTED, because the id is minted before any of them run. A map places thousands of these, so a wrong ordering would be wrong thousands of times and read as a broken parser. The region, the pixel-art hint, the name and the rotation are each asserted to land, and one undo is asserted to remove the whole cell — with 10,618 tiles in the largest measured map, one revision per tile rather than three is the difference between an undoable import and an unusable one |
| **The Tiled bridge (live only)** | IPC wiring, so it is verified in the running app. Driven over CDP against the real tree: all five methods are present, `readTiledFolder` finds all 20 maps, and the CONTAINMENT holds — `../../../../../Windows/System32/drivers/etc/hosts` and `..\..\..\..\.ssh\id_rsa` are both refused, as is a map path outside the picked folder, while the legitimate `../Spritesheet/roguelikeSheet_transparent.png` that the real maps use resolves to a 61KB data URL. `inflateSync` refuses a stream that is not zlib and returns the error rather than throwing, which would leave the renderer blocked. The panel is confirmed to mount with its control present. HONEST LIMIT: the click path beyond that is NOT machine-driven, because it begins with a native folder dialog — and the contextBridge property cannot be overridden to stand in for it, which is the right security property and also the reason. The steps behind that dialog are covered elsewhere: the parser against all 20 real files, the transform by composition, and the action sequence by the row above |
| **Tiled maps** | fixtures are `.tmx` written to the SPEC rather than copied out of the tree, with the independent check being the tree itself: all 20 real maps parse, all 124,692 cells resolve to a rect INSIDE its sheet, 820 carry a flip flag and none lands outside the image. Flip flags are asserted on the exact value the tree holds — 2,684,354,697 is tile 137 turned twice — and on each bit alone, then again through the BINARY path where the top bit exceeds what a signed read holds. CSV and base64 are asserted to yield the SAME gids, since reading the bytes big-endian gives plausible garbage rather than an error. Compressed data is pinned from both sides: with an inflater the gids arrive, without one the layer is skipped with a note while the tilesets and other layers still do. The grid DERIVATION is checked against the two files that forced it — 968x526 at 16px with 1px spacing is exactly 57x31, which is what tells the right formula from one that merely rounds plausibly — and separately with NON-SQUARE tiles, without which measuring rows by the tile width is invisible. GID 0 is asserted empty for a set starting at 0, so the emptiness comes from the format rather than from falling below `firstGid`. The external merge is asserted to KEEP the map's `firstGid` (it is not in the `.tsx` at all) and NOT to adopt a following embedded set's image, which would hand back a resolved-looking stub pointing at the wrong sheet. Isometric placement is checked with non-square tiles, since 16x16 hides a swapped axis. One mutant survives and is documented as equivalent: `>>> 0` and `\| 0` are provably identical under every mask that follows, both coercing to int32 |
| **Gaussian kernel** | the pure half of the GPU effects work, tested before any GL exists because the plumbing cannot be unit-tested and the arithmetic is where a blur that still LOOKS like a blur hides being wrong. Separability is asserted as an identity — the outer product of the 1D kernel against a directly-computed 2D gaussian — rather than by restating the formula. The curve is asserted by RATIO (the tap one sigma out over the centre is exp(-1/2) for every sigma), so the test describes a gaussian rather than whatever the implementation emitted. The parity claim is measured, not assumed: convolved with a hard edge and compared per pixel to what `ctx.filter: blur()` actually draws, worst |diff| 0.0027 alpha across sigmas 2, 5 and 12 — under one 8-bit level, midpoints agreeing exactly. That comparison is then captured as PROPERTIES which survive without a browser: monotonic, antisymmetric about the edge, untouched outside the radius. Normalisation is asserted to happen AFTER truncation (spending 0.9973 of the light darkens what it blurs), the clamp is asserted from BOTH sides of its boundary, and a non-finite sigma is asserted to give the identity rather than a kernel of NaNs — which would erase every fragment it touched. 15 of 15 mutants killed |
| **Backend effect parity** | found by MEASURING the two backends against each other rather than by reading either spec: a shadow's alpha reach from a square's edge, at four sigmas, in the real renderer. Canvas came out at exactly half of SVG every time, because `ctx.shadowBlur` is defined as twice the standard deviation while `feDropShadow stdDeviation` and `filter: blur()` are the deviation itself. The correction is asserted as a RATIO — the argument over its source value, 2 for the blur and 1 for each offset — rather than as three literals, so the test states the relationship that has to hold between backends instead of numbers that happen to be right today. The offsets are asserted UNCHANGED, since scaling the whole shadow block is the easy wrong fix and would move every shadow twice as far as SVG puts it; `ctx.filter` is asserted unchanged for the same reason. 5 of 5 mutants killed, including the original bug re-introduced as a mutant |
| **Pixel serialization** | the codec is RUN-LENGTH and PURE rather than the platform's PNG encoder, because a document format that only round-trips inside a browser cannot be tested in node or diffed deterministically. The honest property is asserted alongside the flattering one: a blank 64-square surface packs to under 1% of its raw bytes, and per-pixel NOISE packs LARGER than raw — a codec that quietly inflated a photograph while claiming to compress would be the wrong kind of quiet — with an exact round trip asserted for both. The run limit is exercised by a 300-pixel flat row, which is deliberately longer than the 255 a length byte holds and is a case no small fixture reaches. ALPHA is asserted to break a run using three pixels of identical RGB and descending alpha, since every other fixture differs in RGB too and would let a merged comparison pass. Mismatched sizes, wrong version bytes, zero runs, truncation, empty and non-base64 payloads are each asserted NULL rather than padded or trimmed — padding leaves a transparent band that reads as an art mistake. Three mutants were removed as EQUIVALENT after being proven so rather than argued: reading past a Uint8ClampedArray yields undefined so a run breaks anyway, writing past one is silently ignored, and the decoder's loop advances regardless of the run value. 12 of 12 killed |
| **Brushes and strokes** | the fixture that matters is an EVEN round brush, and it is the only one that can tell the disc's centre from the cursor: at odd sizes the span's middle IS zero, so measuring from either gives the same disc and a mutant swapping them survives everything. At size 4 the span runs -1..2 with its middle at 0.5, and the test asserts symmetry by reflecting each offset through that middle, plus exactly four excluded corners and a count of 12. Every size from 1 to 8, round and square, is asserted to CONTAIN the cursor's own pixel — a brush the user cannot aim is what an off-by-one in the span produces — and to stay inside the box `brushBounds` reports, so the two cannot disagree. A CORRECTION lives here: an earlier version subtracted 0.25 from the squared radius to force a 3px round brush into a plus sign, because that is what some editors draw. Geometrically a disc of diameter 3 contains all nine pixel centres, the corner at 1.414 against a radius of 1.5, so the fudge was tuning a constant until the shape matched a preconception. The test now asserts the geometry and records that round starts differing from square at size 4. Drags are asserted to fill the gaps between samples, since a 60Hz pointer reports positions tens of pixels apart and stamping only at them draws beads. One mutant removed as equivalent (an empty path is already handled by the loop). 15 of 15 killed |
| **Pixel patches (undo cost)** | the fixtures had to be made ADVERSARIAL twice, and both times the flaw was that the assertion could not see the mutation. Every `before` region started from a BLANK surface, so a patch reading the wrong row got zeros — the right answer by accident; fixed with a gradient-filled surface where each pixel's old colour is distinct. And every edit changed RGB as well as alpha, so a comparison ignoring alpha still noticed it; fixed with an alpha-only change, which is what an ERASE is. Bounds are asserted MEASURED rather than declared — the caller offers the whole surface and the patch comes back as the tight box — and the cost is asserted to be under 1% of the surface it came from, which is the whole reason patches exist. Apply and revert are asserted exact inverses, and the pixel BETWEEN two dots (inside the box, unchanged) is asserted to survive a round trip. Two of fourteen mutants are proven EQUIVALENT numerically rather than argued away: the write loop never executes at height 0, and a negative clip box is already refused by the length check. **One mutant (a single-span row copy) is UNRESOLVED** — the target string is present and the fixture should raise a RangeError, so it is recorded as an open question rather than counted as killed. 11 of 14 killed, 2 equivalent, 1 unexplained |
| **Pixel surface** | two mutants survived the first pass and both were the fixtures' fault in the same way — the assertions could not SEE the mutation. Every buffer was SQUARE, so `y * width` and `y * height` are the same number and a swapped row stride passed everything; the fix is a 5x2 surface with a plot at y=1. And every colour differed in RGB as well as alpha, so dropping the alpha comparison changed nothing; the fix is two pixels with identical RGB and different alpha, which is what antialiased art is made of. The wrap-around case is asserted by plotting at x=-1 and x=width and requiring the WHOLE buffer to stay zero, since those offsets are valid and land on adjacent rows. Lines are asserted to have no gaps and no duplicates at a shallow angle by walking consecutive points, and to be REVERSIBLE — a line that depends on which end you started from makes a stroke and its undo disagree about which pixels they touched. Fill is asserted to stop at a DIAGONAL seam, which is the property that separates four-connected from eight, and to fill a whole 64x64 surface in one call, which is the case a recursive implementation dies on. Filling with the colour already present is asserted to be a no-op rather than a hang. 18 of 18 mutants killed |
| **Fonts** | fixtures are an sfnt assembled from the SPEC — header, table directory, `name`/`head`/`OS/2` — because an encoder written by reading the decoder proves only that the two agree. The independent check is the tree: all 56 real fonts parse, every one yields a family, and 36 have a FILENAME that differs from the family the platform matches on, which is the whole reason the name is read from the file. The BEST name record is asserted to win rather than the first — a font carries the same name for several platforms and the Macintosh copy often comes first — with Windows-English beating Windows beating anything. Each platform's encoding is decoded as its own, checked by LENGTH: reading a single-byte string as UTF-16 halves it and a UTF-16 one as bytes doubles it, so eight characters is the tell. Italic is asserted to come from `macStyle` bit 1 with bit 0 (BOLD) asserted NOT to set it. The weight is clamped into what `styleError` accepts and checked against that validator, since the field is a raw uint16 and nothing stops a font writing 0. A missing `OS/2` falls back rather than failing, while a missing `name` is refused — it is the one table without which nothing can match the font. Collections and WOFF are named rather than half-read |
| **SVG shapes as nodes** | the corpus again: every shape of all 5,279 files becomes a spec — 109,036 of them, none dropped — and each is checked against the SAME validators the load path uses (`pathError`, `styleError`, `dimensionError`), all clean. The box is asserted to be where the INK is and the commands relative to its corner, since that arrangement is what selection, snapping, culling and hit-testing read. `fill="none"` becomes fully transparent black rather than being dropped (a node's fill is required, and 790 shapes in the tree have none), in 8-digit hex because the GPU's `parseColor` takes `#rrggbbaa` where a word would fall back to magenta. Opacity is clamped, asserted with values OUTSIDE [0,1] — one inside proves nothing, and `opacity="2"` is malformed but writable. A single-axis collapse is KEPT (a horizontal stroke is a real path) while a no-extent shape is dropped. The empty-command guard is an EQUIVALENT mutant and says so: `pathBounds([])` answers with a zero box that the extent check drops anyway. Verified live end to end on a real Kenney file — "placed 1 paths", rendered `d` of `M 0 0 L 256 0 L 256 256 L 0 256 L 0 0`, a 256x256 box and the file's own `#FFFFFF`, with the source's implicit linetos arriving as explicit `L` commands |
| **SVG documents** | the corpus is the check: all 5,279 real files read into 109,036 shapes — MORE than their 95,160 paths, because `<use>` expands — with none empty, none thrown, none rejected by `pathError` and no non-finite number. Transforms are asserted BAKED, including that every control point moves (a curve would deform otherwise) and that nesting composes inner-first: `scale(2)` inside `translate(10,0)` puts 1 at 12, not 22. A matrix fixture uses DIFFERENT off-diagonal members, since one with both zero is its own transpose and cannot catch a swap — the degenerate-fixture trap again. `rotate` about a point is pinned by the property that the centre does not move. `<use>` expansion, its `x`/`y` offset, and a `<defs>` that draws nothing are each asserted, plus a CYCLE — two symbols referencing each other — which nothing in the tree does and which only a written test can reach, since without the depth bound it is a stack overflow rather than a picture. There is a regression test for the scanner bug that emptied 5,264 of 5,279 files: the attribute run matches `[^>"']`, which swallows a trailing slash, so nothing read as self-closing and `<defs>` appeared to close at `</svg>` |
| **SVG path data** | every command letter is covered because a measurement said every one appears in the art — 478,757 `L`, 377,390 `Q`, 16,205 `a`, down to 311 `q`. The independent check is the corpus: all 95,160 real `<path>` elements parse into 2,658,530 commands, none rejected by the document's own `pathError` and no non-finite number among them. The implicit repeat after a moveto is asserted to be a LINETO (the grammar's most surprising rule) and `Z` to return to the SUBPATH origin — checked by a relative command AFTER a second close, since returning to the page or to the first moveto both look right until then. Arcs are asserted by SAMPLING the cubics and requiring every point to lie on the circle, rather than by dumping control points, and to be SPLIT at quarter turns; the large-arc flag needed a non-diameter chord, because endpoints exactly a diameter apart make both arcs a half circle and prove nothing. Three mutants survived the first pass and each needed a case that did not exist: S after a QUADRATIC and T after a CUBIC (the only ones proving the curve TYPE is checked rather than merely that some control point exists), and radii-too-small, where a downstream clamp keeps the arithmetic finite either way so only the arc's BULGE discriminates. The single-sign scan is an EQUIVALENT mutant and says so: consecutive signs appear in no valid path |
| **Texture-atlas import** | fixtures are written in the format's own shape using coordinates MEASURED from the real packs rather than copied out of them — the bundle asks not to be redistributed, and reproducing the numbers is what the tests are about. The independent check is that the same reader parses all 421 real atlases: 26,892 entries, none refused, none skipped, 120 trimmed and 2 rotated — matching a survey script written before the reader existed, once the 2 outliers were correctly reclassified. Positions are asserted NOT to lie on any grid, which is the property that makes an atlas necessary rather than convenient. Trim is normalised at the edge (the format writes `frameX="-56"` to mean 56 pixels IN) and its placement is asserted EQUAL to `trimmedPlacement`'s, because it IS that function — a second copy of the arithmetic would drift. A frame the same size as its region is asserted NOT to be a trim. Rotation is detected by TRANSPOSE rather than by a flag: two real entries declare a 64x10 region inside a 10x64 frame, which no attribute check can see and which the trim maths would clip to nonsense; square sprites are excluded because their dimensions are their own transpose. One malformed line is skipped rather than failing the file, and the entry bound is EXERCISED rather than merely named. The null-coordinate guard is enforced by the COMPILER — weakening it yields TS18047 and will not build — so it is the one line here a mutation cannot be written for |
| **Aseprite colour depths** | all three are read and `pixels` keeps the file's OWN samples — indices for an indexed file, value-plus-alpha for greyscale — with `celRgba` converting, so a caller can still see what the file said. The transparent index is asserted with a NON-ZERO value: a zero-filled header reads the same at every nearby byte, so a fixture using 0 cannot tell whether the field came from the right offset, and a mutation reading byte 29 instead of 28 survived until this changed. It is also asserted to win over the palette (index 2 is a hole even though the palette has a colour there) while index 0 paints normally. Greyscale writes its value to all THREE channels, checked with a value that would tint visibly if it went to red alone. A missing palette entry becomes transparent rather than a guessed colour that would look deliberate. 32-bit is asserted to pass through by IDENTITY, not by equality, so nothing is copied on the common path. A cel whose sample count disagrees with its size is refused rather than padded. Tilemap cels remain refused BY NAME. Honest limitation: no indexed or greyscale `.aseprite` was available, so those paths rest on the spec and on fixtures built from it — the 32-bit path is the one checked against a real file, which is re-verified to read identically after this change |
| **Aseprite import** | fixtures are bytes assembled from the PUBLISHED SPEC field by field, never from the parser — an encoder written by reading the decoder proves only that the two agree with each other. The independent check is that the same parser reads a real 210KB `.aseprite` and recovers exactly what an unrelated script found in it: 640x32, 27 frames, 6 layers, 53 cels, 5 tags, every decoded cel holding w*h*4 bytes and every cel accounted for as pixels, a link or compressed bytes. The tags are asserted to be CLIPS field for field AND to pass `clipsError` against the timeline the same file implies — shaped like clips is not the same as accepted as clips. The SHORTEST duration sets the rate (an average would round the quick frames away) and zero-length durations are excluded rather than dividing by zero. Injection is pinned from both sides: with no inflate the structure still parses and the compressed bytes are KEPT, with one the function is handed exactly the pixel bytes rather than the chunk around them. Refusals are asserted to NAME what they met — colour depth, tilemap cels, bad magic, truncation — because a partly-understood file that loads looking almost right is worse than one that says what it did not know. The canvas bound is asserted on BOTH sides, since a fixture sitting exactly on it proves nothing about the comparison |
| **Trimming** | the assertion is that the INK DOES NOT MOVE, not that the rectangles match: where a source pixel lands is computed before and after and must agree, since a trim that changed the picture would be a bug wearing an optimisation's clothes. Fixtures are the REAL measurement — `fighter_run_0017` is 512x512 with ink at 223,210 sized 108x165, four percent of the file. A naive per-frame trim is shown to produce four DIFFERENT boxes on four consecutive frames (their ink origins genuinely differ, asserted non-vacuously) while each frame's ink still lands where it did, which is what separates a correct trim from a jittering one. Four mutants survived the first pass because my fixtures were too regular, and each needed a deliberately irregular case: every box was SQUARE so an X-for-Y scale swap was invisible (a 200x50 box from a 100x100 cell separates them), the cell ended where the image did so an unclipped far edge landed on the same number (a cell in the middle of a larger image separates them), and the real frames all happen to share a right edge of 331 so a union taking the LAST rect matched exactly (ragged edges separate them). The degenerate-source guard is an EQUIVALENT mutant and labelled: the overlap test refuses the same inputs |
| **Sequence import (schema 53)** | the fixtures are the REAL pack's spellings, including the one that breaks the obvious regex: `fighter_wallslide0084.png` has its number glued on while all 83 of its neighbours use an underscore, so a `_(\d+)` pattern drops it and one frame goes missing from one animation invisibly. Numbering is asserted NOT to restart per stem (`fighter_run` genuinely begins at 0017) and case is asserted kept (`fighter_Idle` beside `fighter_run`), since folding would merge animations an artist named apart. Ordering is BY NUMBER, pinned with an unpadded set where a lexicographic sort would play 10 before 9 — a stutter invisible to any assertion that only counts frames. Files carrying no number are skipped rather than becoming one-frame animations, because a sprite folder routinely also holds a licence and a preview. The emitted track is UNHELD, and that is the design decision rather than an omission: `hold` freezes the WHOLE node, so a running character could not both cycle its drawings and move — which is why `src` had to step, asserted through the real pipeline with the position still tweening to x=40 at the midpoint. Import preparation is ALL-OR-NOTHING: missing/unreadable/invalid frames and duplicate basenames in subfolders refuse the run instead of leaving a filesystem path in a supposedly embedded track. Image reads are confined to the chosen folder. The clearing half needed its own case the sequence tests cannot reach: a first keyframe with no `src` must leave the node's own image showing until one is authored |
| **Sheet slicing (grid import)** | checked against the packs' REAL dimensions with the grids derived independently from pixel analysis, so it is measured against a measurement rather than against itself: 360x168 at 24px is 15x7, 640x128 at 32px is 20x4, 384x80 at 16x80 is 24x1. An inexact cell size is REFUSED, never rounded — and the refusal is pinned ONE AXIS AT A TIME, because the obvious case (the dungeon sheet read at 32px) misses on both axes at once so either check alone would still catch it and neither is really under test; 100x64 and 64x100 separate them. The gutter arithmetic is pinned by a spaced sheet where N cells take N widths and N-1 gutters — dividing without adding the gutter back loses the last column — and margin is proven to come off BOTH sides by a sheet that stops dividing when it is forgotten. Cells come back in READING ORDER, asserted by their coordinates rather than their count, since column-major looks identical in a count. Blank cells are reported as INDICES and never filtered, because removing them renumbers every cell after the first hole. The non-finite guard is an EQUIVALENT mutant and labelled: the cell bound rejects an infinite grid anyway and NaN fails the exact-fit comparison |
| **Sprite-sheet playback (schema 52)** | the rule that makes the feature work rather than merely typecheck: a keyframed region STEPS. Asserted BETWEEN keyframes, not on them — an interpolated rect reads x=4 halfway from cell 0 to cell 1, a window straddling two cells whose numbers blend perfectly and whose picture is a smear. Also asserted NOT to show the arriving cell early, which is the trap `blendNode`'s `{ ...to }` sets and which a `hold` would hide entirely — so the demo's keyframes are deliberately UNHELD, putting the rule genuinely under test. The other half needed its own case, because the demo cannot reach it: a first keyframe with NO region blending toward one that has it must leave the image whole until the cell is authored. Nothing else moves — the traced box is one value across the run, since a demo whose shape drifted would pass every region assertion while proving something else. And the override half is pinned too: `StateDefinition` IS `InstanceOverride`, so one addition made a region keyframable, state-able and instance-overridable at once, validated by the SAME shared rule the stored field uses |
| **Tile-sheet demo (schema 51)** | one file addressed FIVE ways — a demo pointing every tile at the same region would look like four copies and pass any assertion that only counted them, so the four regions are asserted DISTINCT as a set. Both new fields are checked to survive a serialize/deserialize round trip, which is exactly what this codebase's recurring hand-written-field-list defect eats. It is registered as a STILL in `STILL_DEMOS` and named individually rather than inferred from a one-frame timeline, because the cheap inference would let a demo that was meant to animate quietly stop and still pass — and the reason it is a still is itself the next gap: `sourceRect` is not among the values a keyframe carries, so sprite-sheet PLAYBACK is not reachable even now that regions are |
| **Image regions + pixel art (schema 51)** | fixtures are a REAL tile from the measured dungeon tileset — a 15x7 grid of 24px, so column 3 row 2 is x=72 y=48 w=24 h=24 — rather than invented numbers. `sourceRectError` refuses non-finite coordinates, a zero or negative extent (not a small region but one nothing can sample, since every backend divides by it) and an out-of-bound coordinate, while deliberately ACCEPTING a rect outside the image: the document holds a URL, not a bitmap, and whether it fits is unknowable until the file decodes and unknowable forever if it never does. `normalisedUV` divides each axis by its OWN dimension, asserted against a non-square sheet so that normalising both by the width would fail; it does not clamp (clamped wrapping already reads the edge, and silently resizing a region hides the mistake) and answers with the identity rather than a NaN for a zero-sized texture. The display list carries `source` as NULL rather than absent, and `pixelated` on EVERY image rather than only when true — `imageSmoothingEnabled` is sticky context state, the same shape of bug this backend already shipped with `setLineDash` leaking a dash onto later items, and an always-present flag is what makes "set it only when true" impossible to write by accident. The shape's destination is LOCAL while its source is in image pixels — two rectangles in two spaces, and the thing about this feature most likely to be confused |
| **Longer IK chains / FABRIK (schema 50)** | the target is reached AND every bone keeps its length — the second is the defining property, since a solver that reached while quietly stretching would pass the first. Bones are UNEQUAL, because equal ones hide which link absorbed the bend. The root never moves. Out of reach straightens; DETERMINISM is asserted directly, because a trace that differed run to run would dissolve every regression check built on the diagnostics layer. Two constructed edge cases, both of which took a probe rather than a guess: a target sitting exactly on an interior joint is the only way two points coincide inside the projection (a zero-length bone does NOT do it — the joints separate on the first step) and the chain must be NON-COLLINEAR to get there, because the collinear seed nudges a straight chain off-axis before any projection sees it; and a chain with one bone longer than the rest combined cannot fold small enough to reach a target near its root, which is the only path that runs the loop out of passes and so the only one where the reported `reached` means anything. The demo pins a six-bone tip within the solver's own tolerance — the honest bar for an iterative method — while its base travels 100px, and EVERY driven bone is shown changing, since an old build ignoring `chain` would pin the tip with just the two nearest bones. Two bones keep the CLOSED FORM, pinned by precision: the planted foot lands 100x inside FABRIK's tolerance, which an iterative takeover could not do. `bend` with a chain longer than two is refused, having nothing to select from a continuum. The out-of-reach short-circuit and the effector-dropping slice are EQUIVALENT mutants and labelled as such |
| **Inverse kinematics (schema 49)** | the solver is checked by WALKING the chain it returns — root, along bone one, along bone two — and asserting the end lands on the target, because asserting the angles would only prove the arithmetic matches itself. Bones are UNEQUAL in at least one case, since equal ones make an isosceles triangle that hides which side is which. Bend mirrors the joint about the root-to-target line and both solutions reach. OUT OF REACH straightens toward the target and TOO CLOSE folds as tight as it goes, both with `reached` false and every returned number finite — `acos` outside [-1,1] is how this silently poisons a limb. `rotationDelta` takes the short way round, so a rig cannot spin backwards when something tweens through it. The demo is measured through `traceMotion`: the hip moves more than 60px, the solved foot sits on its target to the pixel on every frame, the CONTROL twin's foot swings the same 60px (without it, a foot that simply never moved would pass), the knee actually bends, and the knee is on the AUTHORED SIDE — both bend directions reach the target, so only the side can show `bend` is honoured. `applyIk` returns an unrigged document by reference and never writes into a stored transform, asserted on a node that ALREADY HAS one, since a node without one gets a fresh object either way and cannot show it. Both ends of the reach clamp are EQUIVALENT mutants and labelled as such: the ratio clamp below subsumes them |
| **Motion paths (schema 48)** | progress is ARC LENGTH, proven against its own CONTROL: `motionPolyline` samples by PARAMETER and its steps spread by more than 2x on the same curve, while `motionPointAt`'s spread stays under 1.1 — without that control the claim would be satisfied by a straight line. Endpoints land EXACTLY on the keyframes (a sampling error there makes a shape jump at every keyframe) and outside [0,1] is clamped, never extrapolated. Control points are OFFSETS, checked by translating a whole segment and getting the same curve back. The demo is measured end to end through `traceMotion`: the ball arcs 150px above the identical no-path chord, AND travels — height alone does not pin the route, since a segment whose two ends were read from the same keyframe still arcs upward and back while never leaving the throwing hand, so the horizontal progression and the arrival point are asserted too. `motionPathError` refuses non-finite offsets (a NaN makes every sampled length NaN and the shape vanishes frames from the cause). Two AMBIGUITIES are refused rather than resolved: a keyframe carrying a path while also easing `geometry.x`/`y`, and a node with a path plus a position channel — the latter checked through the real load path, in the one place that sees both. The zero-length short-circuit is an EQUIVALENT mutant and labelled as one: the `span > 0` fallback already reaches the same answer |
| **Channels (schema 47)** | a property keyed where the track has NOTHING, measured through `traceMotion` rather than asserted off the document: after the body's last keyframe the cart's anchor is a single value while the flag's rotation still takes a dozen, and the last swing is smaller than the first, so it settles rather than wobbles on. A channel BEATS the track on the property it owns and leaves the rest alone (x from the channel, y from the track, in one measurement). A node with ONLY channels animates — `applyFrame` returns the document by reference when nothing is animated, so a channel-only node has to count as animated or it is silently returned unmoved. The stored document is never written into: a channel-only node's copy shares the very `geometry` object the document holds until the group is cloned, and that case is asserted separately because the tracked case is already safe by accident. `channelsError` refuses a path that eases nothing, a keyframe naming a second property, an EMPTY keyframe, and delegates the timing rules to `trackError` — proven by feeding it two keyframes on one frame and getting the track's own message back |
| **Sprite-sheet DRAWING** | the half that exists only as ctx calls, and the half that was wrong: every cell draws its OWN frame (the base CTM differs per cell, counted — the ellipse ARGUMENTS are identical by design, so asserting those would have passed on a sheet with one ball and forty-seven empty cells), each cell is CLIPPED (the `rect` alone is a path nobody used, so the `clip` calls are counted too), the sheet carries NO full-canvas backdrop, and NO grid — proven non-vacuous by drawing the same document the editor's way and finding grid strokes there. `emitCanvas`'s target is pinned on both axes and on all three background modes (null, a colour, no target at all). The overlay blanking is an EQUIVALENT mutant and labelled as one: every overlay item is gated on selection/hover/preview, which the export supplies none of |
| **Sprite sheets** | frames come from CLIPS in clip order, and the count a clip contributes is asserted EQUAL to `clipLength` so the sheet and the timeline cannot drift about what a range means. PADDING sits between cells, never inside: each cell's OWN `width` is asserted, not just the plan's `cellWidth` — a mutation taking padding out of the cells left that field correct while every sampled region was two pixels short, and survived the first version of this test. The cell is framed on the UNION of every pose, checked by asserting the frame rect contains every traced sample and exceeds the node's own box in both axes. The atlas carries clip ranges as authored with `loop` resolved to its default, and its frame LIST must agree with its RANGE, or a sheet plays differently depending which field an engine reads. Oversize is refused at plan time, on AREA — a wide short sheet is fine |
| **Named clips (schema 46)** | ranges are INCLUSIVE of both ends, so 0..11 is twelve drawings — asserted against `traceTiming` so a clip's duration and a trace of it cannot disagree, which is the mismatch that shows up as an export being one frame short. A looping clip wraps in its OWN frame numbers (a caller plays `walk` without knowing where in the strip it lives); a one-shot HOLDS its last frame rather than wrapping or stopping elsewhere, because a character that has died stays dead; `loop` defaults TRUE, since idle/walk/run all cycle. Refused on BOTH paths and for the reason each rule exists: duplicate names (a clip is selected by name, so `play walk` would be ambiguous), a range past the last frame (plays silence, reads as broken), a backwards range, fractional frames, and clips with no timeline at all |
| **The motion trace + action journal** | the trace samples the COMPUTED world, pinned by the case that distinguishes it: the ball's stored box never changes size, so a trace of stored values would report a constant 80x80 for every frame while the computed one reports the squash. DETERMINISTIC — two runs equal, digest equal — and the digest must NOTICE a change, asserted with an edit that actually reaches the motion (nudging stored `x` does nothing, because the track overrides it every frame, which this test got wrong first). VELOCITY differences the ANCHOR, not the bounds: a squashing ball's box widens while the ball travels steadily, so differencing the box counts the squash as sideways motion — which is how the uniform-speed assertion failed against a ball that was in fact uniform. TIMING is inclusive of both ends (0..11 at 24fps is half a second, not eleven twelfths). The JOURNAL is bounded and reports what it dropped, with the LAST sequence number asserted — the first is 26 either way, so only the last distinguishes a session counter from a sliding-window index |
| **The transform ANCHOR** | the rule DOCUMENT-SCHEMA states, pinned as assertions: a squash authored as `transform.scale` about `{0.5, 1}` keeps the shape's BOTTOM and its CENTRE fixed (the centre is what caught the old bug — it drifted 165→176 when squash was a width change), and conserves AREA, because widening by the reciprocal rather than by the same amount added back is the difference between an impact and the ball deflating each bounce. A limb's JOINT — its box's top-centre pushed through its own world matrix — lands on the same world point at every frame of the swing, which is what a pivot IS, with a non-vacuous check that it genuinely swings; and the forearm LAGS, so a chain reads as connected |
| **The classic exercises (schema 45)** | the demos are documents, so the tests assert what the MOTION does rather than that a fixture parsed. Bouncing ball: horizontal speed uniform to a rounding hair ACROSS beat boundaries — sampling one arc hides a demo that advances a fixed distance per bounce — while vertical speed varies more than tenfold, and squash conserves volume (wider by as much as it is shorter). Jumping square: down and wider BEFORE up, and it lands back on the ground line. Pendulum: rotation returns so it can loop, and is fastest through the middle — sampled OFF the midpoint, where a symmetric swing reads zero for any curve. Cel: a held drawing does not creep, and the next replaces it. Every demo round-trips and produces more than one distinct frame |
| **Cubic-Bézier easing (schema 44)** | exact at BOTH ends whatever the control points (a tween that misses its keyframe leaves the next one starting from the wrong place); the inversion checked DIRECTLY — the parameter returned must put the curve's x where it was asked and stay inside [0,1] — rather than through the eased value that hides it; FLAT-ended curves, where Newton stalls and the bisection fallback carries it, asserted for ACCURACY and not merely finiteness (asserting the answer exists is what lets a stalled solver pass); OVERSHOOT above 1 and anticipation below 0 both reachable, while x outside [0,1] is refused on both paths because x is TIME; a keyframe curve round-trips and measurably shapes the tween against a linear one |
| **The playhead actually moves things** | a source-level test pins BOTH halves of the incremental-geometry guard — `!es.playing` AND `!frameChanged` — because it is one expression and losing either half silently reuses the previous frame's geometry, which shows up as a tweened shape not moving at all while the playhead runs its whole track. The engine's dirty set only names nodes an ACTION touched, and scrubbing dispatches none, so nothing tells it a tween moved anything |
| **Mesh points as fractions (schema 43)** | an untouched mesh is the IDENTITY at every size — the property absolute units could not have — and a real warp scales with the box instead of staying at the coordinate it was dragged to, checked through the display seam at two sizes; the 42→43 migration divides each point by the node's OWN geometry so the shape draws identically (a per-axis divide, so mixing them up dies), leaves HEIGHT alone because `z` is a distance above the page, and DROPS the mesh on a zero-sized box rather than writing infinities the loader would reject; mesh handles scale by the box or they sit away from the corner they control |
| **The exporter wraps** | with no measurer the exported text breaks on explicit newlines ONLY — the behaviour it always had, kept as the default for callers with no DOM; with one injected, a paragraph becomes several `<tspan>`s at evenly stepped baselines, no word lost or duplicated. The shared wrapper is checked directly: a narrower box breaks more, and a word WIDER than its box keeps its own line rather than being preceded by an empty one (the first-word-always-fits rule — the difference is a blank line above any long word, visible only in the exported file). A source-level test asserts EVERY `exportSVG` call site passes the measurer, since one that forgot would silently export unwrapped text |
| **Dashes as geometry** | run lengths ARE the pattern (five 10s over a 100 line, starting at 0/20/40/…); a path that does not end on a cycle boundary keeps its PARTIAL dash; the offset shifts the phase, is taken modulo the cycle and works when negative; an odd pattern repeats to become even; an invalid or all-zero spec draws SOLID, never blank; a closed contour dashes all the way ROUND (a 10/5 pattern on a 40-perimeter square gives three dashes where stopping at the last corner gives two) and each contour restarts the phase; every run is well formed `M` then `L`s — an earlier version stepped over a zero-length gap without opening a run, so dashes after the first began with a bare `L`. Through the backend: a dashed stroke covers under 70% of a solid one's triangle area, and a malformed spec covers exactly as much. **Canvas**: a dash must not LEAK onto the next stroked item |
| **Text on the GPU** | a text shape produces one draw carrying the shape to rasterise, and NONE when the text is empty; its box is never filled underneath, because `fill` on a text node is the glyph colour and filling it would paint a rectangle over what is behind. The raster SCALE is quantised to powers of two (an exact-zoom key rebuilds the bitmap on every wheel tick) and bounded at both ends; the cache key omits POSITION — dragging a text node must not rebuild its bitmap — and includes everything that changes the pixels. The NUL separator is pinned by the one collision that needs it: text `"a"` in a 12-wide box versus `"ab"`… i.e. `"a1"` in a 2-wide box, which plain concatenation cannot tell apart. The typesetting itself has NO new test — it is the same `drawTextInto` the Canvas suite already covers, which is the point of sharing it |
| **Images on the GPU** | an image now produces a draw carrying its href and its OWN rect (the rect the shader turns into texture coordinates, not the origin box the triangles start from); the item's opacity rides in the colour's alpha because an image has no fill; a picture REPLACES the fill rather than covering it, so a transparent PNG shows the page and not a colour; no href means no draw at all rather than a white rectangle. The pre-existing assertion that images produce NOTHING was the gap written down as a test, and is now the assertion that they produce one. A decode advances the GENERATION exactly once per href — the cue a texture needs, since a cached lookup must not re-upload |
| **The heightfield texture** | the packing ROUND-TRIPS against `warpHeight` at texel CENTRES — where `texture2D` reads, so a half-texel slide is caught; sixteen bits asserted by resolving a 260-unit relief to two decimals, which eight cannot; a surface that goes BELOW the page packs against its own range (the only case that distinguishes normalising by the span from subtracting the floor — every all-positive surface makes the two identical); a flat mesh has no relief and no range and yields NULL rather than a divide by zero; the GPU gets LOCAL positions, checked against the world ones. The shader's own copy of the march and the decode cannot be tested — they are transcriptions of `marchOccluded` and `decodeHeight`, which are, and the live CDP run observes the 16 KB uploads reaching the driver |
| **Ray casting through a heightfield** | a raised edge shadows the ground BESIDE it (which the ground's own normal calls fully lit); the same point is clear when the light moves to the other side; the ray CLIMBS, so a steep light clears a low bump and a shallow one does not; a surface lit exactly along its OWN SLOPE is grazed rather than blacked out (the `>` vs `>=` case, which the flat-surface test cannot reach because the short-circuit returns first); a flat surface never shadows itself under any direction; a light at or below the HORIZON is refused, including the direction that would otherwise march backwards into a wall; the miss on a spike thinner than the step spacing is asserted, so the stated limit cannot be quietly narrowed. On the GPU path: the term is per vertex and binary, the HIGHEST vertex is lit (the assertion that survives an inversion, which "some dark, some light" does not), and it is empty for no surface / no light / no relief / a light below the horizon |
| **Cast shadows + the boolean fix** | a caster throws a SHORTER shadow onto a raised receiver than onto the page (the gap between them, not its own height — invisible with only one raised shape, which is why it shipped wrong and the suite stayed green); one shape's shadow lands on another only where they OVERLAP, and misses cleanly when the throw carries it past; only a STRICTLY nearer shape casts (equal depth is the same plane, which is also what stops self-shadowing); the patch is spliced ABOVE its receiver and below its caster, unpickable and idless; an unlit document does no quadratic work at all. **The booleans**: union and intersection of two axis-aligned rectangles at the same `y`, two rectangles merely TOUCHING, and a shape unioned with ITSELF — every one returned empty before, every one asserted by area now — while the non-degenerate case is asserted EQUAL to the old classifier's output, so the replacement is pinned as a fix rather than a change |
| **Per-fragment normals** | a triangle's three RAW normals, averaged and normalised, match the surface's own normal to **12 digits**, where the same done with unit normals is off by degrees — the faceting, measured rather than asserted; the raw length does not depend on **where in the box** it was sampled (the rim's step is half the inland one); a COLLAPSED cell never reaches the GPU as a zero normal, because normalising zero in a shader is NaN |
| **The chrome says which tool you hold** | EVERY CURSOR KEY MUST BE A NAME `setTool` CAN RECEIVE, and the live set is DERIVED from `WORKSPACES` ∪ `SHAPE_KINDS` rather than restated — a second hand-written list is precisely what shipped the bug this replaces. The first version of this test listed seven hand-copied names and asserted they appeared in the generated module, which is true of *any* names; `pixelSelect` (the marquee's tool CLASS) matched nothing and could not fail loudly, because the chain ends `?? "default"` and hands back the very pointer the feature was written to replace. Deriving the set is subtle in a way that bit twice: `"shapes"` in a workspace's `tools` is a toolbar SLOT the flyout intercepts, so it is explicitly removed — the fix's own first attempt moved the fallback onto it and an earlier version of this test passed that regression. The FALLBACK CHAIN is held to the same rule (it named one shape kind, leaving the other seven drawing under an arrow), the parse is guarded against matching nothing (a source assertion that parses nothing asserts nothing), every entry carries two hotspot numbers — `url(...)` with none puts the point at the sprite's top-left, a whole cursor from the bucket's lip — and the fallback is `crosshair`, not `default`. The four TEXT-ALIGN icons pin a glyph COLLISION that a survey of somebody else's icon set surfaced: `⇤ ⇹ ⇥` were the object-align row (push the selection to an edge) *and* the text-align row (set the ragged side), so the test slices the text row out of the source before asserting the arrows are gone — searching the whole file would pass while the row still used them — and asserts the object row still has them, so deleting both cannot pass. The geometry is a pure function precisely so the assertion can state the RULE: the SHORT bars sit at a different `x` in each of left/centre/right, JUSTIFY HAS NONE, no bar leaves the box, and all four are pairwise distinct. "It drew four rects" would pass for four identical icons, which is the bug rather than the fix |
| **A material's name and swatch survive the panel** | REORDER, REMOVE and ADD are functions in `TilemapEdit` that take a MAP and derive the list themselves, and the test calls what the buttons call. That distinction is the whole entry: the test that already existed *claimed* to walk all four rebuild paths, but its reorder step built the reorder itself with a spread — which preserves every field by construction — so it asserted that a reorder written in the test kept the labels while the one written in the PANEL rebuilt each entry as `{ id, art }` and dropped them. A fixture that simulates the operation cannot see a bug in the operation. `copyTerrainMaterial` could not have saved it either: `withTerrainMaterials` already runs every entry through it, so it guarded against *that function* dropping a field, not against a caller handing it entries already stripped — the guard was downstream of the damage. Eight mutants, all killed: the field-by-field rebuild restored in each of the three, the new id guessed from the COUNT (which collides with a painted id after any removal), a move off the end clamping instead of refusing, an unknown id committing a no-op, the reorder inverted, and the panel going back to hand-rolling — that last one because a function that is right and UNREACHED is the bug, not the fix for it. Verified live both ways: on the pre-fix build one press of Add turned `Cobblestone #12ab34, Dirt #ff7700` into `(material 1) #888888, (material 2) #888888` |
| **A folder of frames becomes one node that plays** | `Sequence` was one of four importers with no production caller — written, tested, pinned in apiSurface, and unopenable. What makes this testable at all is where the actions live: **a panel's `onClick` cannot be run by anything**, because `window.electronAPI` is frozen and non-configurable, so the native folder dialog every importer starts with can be neither driven nor stubbed from CDP (this was measured, not assumed — the stub silently no-ops and `Object.defineProperty` throws). So the logic went into `sequenceImportActions`, as `tileImportActions` did before it, and the test RUNS it: one `core.image` named after the run, frame zero written as the node's own `src` as well as the track's head (or it is blank until the playhead moves, and blank forever in a document with no timeline), the timeline grown to `lastFrame + 1`, and **ONE undo removing all of it** — which is what "one transaction" means and the only assertion that shows it. The growth branch is exercised by a timeline that is too SHORT, because an already-long one never evaluates the expression that preserves `fps`: a mutant resetting it to the default SURVIVED against a fixture that asserted `fps` was still 12. Seven mutants, all killed. The panel's own half — the reachability of the module, the tileset guard, the singleton filter — is pinned by source assertion, five mutants, each written to COMPILE so `tsc` is not doing the work |
| **Crash-resistant project/export replacement** | `atomicWrite` creates a sibling file with exclusive-create, writes and `sync()`s it, closes it, renames it over the destination, then `sync()`s the parent directory when the platform allows it. Real file writes and renames verify that no temporary sibling remains. A simulated directory handle lets Jest check the flush order for the temporary file, commit marker, replacement and marker removal on every host. The power-loss model restores snapshots taken at those checkpoints. An injected disk-full failure proves rename is never attempted, the temporary file is removed, and the last good destination bytes remain. A refused directory flush keeps the new bytes and reports that the directory checkpoint was not confirmed. A directory flush error after rename keeps the new bytes and fails the call. The next replacement removes stale temps from this process and from exited processes, and leaves a temp whose process is still alive. Project Save, text export and PNG export all use this one helper; the Electron Open→Action edit→Save smoke traverses it in the built app. None of these checks unplug the drive. |
| **A tileset is not an animation** | The commonest false positive there is, and it needed a real number: a sheet exported one file per tile (`tile_0000.png` …) is a numbered run by every rule a name reader has. Measured in the pack beside this app — **11,846 files under one stem**. The cap is 240 (ten seconds at 24fps: longer than any sprite cycle, far short of a sheet), and the test builds 300 tile-named files and asserts they blow past it, so a `groupSequences` that stopped grouping them would fail here rather than quietly stop testing anything |

## The API-surface pin

`src/core/tests/apiSurface.ts` is never executed. It imports every symbol documented
in [API-CONTRACTS.md](API-CONTRACTS.md) and asserts its shape, so `tsc` fails if a
documented export is renamed, removed, or changes signature.

**Its coverage was itself the failure once.** For six schemas — 37 stroke joins/caps,
38 fill rules, 39 animation, 40 depth, 41 mesh, 42 lighting — API-CONTRACTS grew
entries for `Mesh`, `Light`, `Depth`, `Timeline`, `emitWebGL`, `PathBoolean`,
`Resolve`, `StrokeOutline`, `Tessellate`, `ConvexDecompose`, `ShapeHit`,
`ShapeToPath`, `OrientedBox` and `TrackList` while this file imported none of them.
A pin that quietly stops covering new work is worse than no pin, because it reads as
enforcement. **When a module gains a documented export, it gains a line here in the
same commit.** Closing the gap also surfaced a real defect: `GLState` — the return
type of the documented `initGL` and a parameter of the documented `setLighting` —
was not exported, so neither signature could be written down by anyone outside its
own file.

The pin is verified the way every guard here is: by breaking the code on purpose.
Eight documented signatures were mutated — a rename (`surfaceNormal`), a dropped
interface field (`Draw.normals`), a changed return type (`shadowOffset`), an
un-exported type (`GLState`), a widened generic (`applyParallax`) and three dropped
parameters (`resolveRings`, `subdivideTriangles`, `SetLightingAction`) — and each
failed `tsc` **with `apiSurface.ts` named in the error**. That last clause is the
scoring rule: a `tsc` failure that does not name this file is the mutation breaking
its own module, which scores nothing. One mutation was written badly (`T extends
never | {…}` collapses to `T extends {…}` — a no-op) and read as a survivor until
the mutation itself was fixed; the same trap as `if (false)` failing to compile.

It exists because API-CONTRACTS.md drifted in three places during one pass **while the
freeze rule was in force**, and the drift was found by accident. Two mechanisms were
measured against that drift before this one was kept:

| Mechanism | Result |
|---|---|
| Identifier-existence checker over backticked names in docs | caught **0 of 4** — the drift was semantic (`ProjectDocument` still existed, it was just the wrong type), and 5 of 5 hits were false positives |
| Assignability assertion (`expectType<ReadonlyDocument>(…)`) | **passed** even with `getDocument()` reverted to mutable — mutable widens to readonly |
| Generic conditional (`expectNotMutable`) | **fails** correctly: `Argument of type 'ProjectDocument' is not assignable to parameter of type 'never'` |

The lesson is in the middle row: an assertion that only checks *assignability* cannot
detect a guarantee weakening, because weakening is exactly the direction assignability
allows. Guarantees that must not weaken need a conditional generic over the argument's
own type — and the check must be verified by breaking the code on purpose.

**Not covered:** prose describing behaviour that has since changed. Nothing mechanical
catches that; it needs review.

**The pin stopped covering new work, again.** All nine `core/paint` modules — roughly sixty
documented exports, shipped over a single day — had **no line here at all**, while API-CONTRACTS
grew an entry for each. That is the identical failure this file's header records against the
schema-37–42 work, and it is the more dangerous kind: a pin that silently stops growing reads as
enforcement while checking nothing. `_paintSurface()` now covers all nine plus `RasterSurface`
and `PaintSurfaceAction`, and it was verified the required way — widening `worldToSurface` to
return `[number, number] | null | undefined` (a change that still compiles in its own module)
fails `tsc` **with `apiSurface.ts` named**.

The recurrence says the rule needs a trigger, not just a statement: **a new file under `src/core`
is the trigger**. It is the moment the pin is cheapest to extend and the moment it is always
forgotten.

## Mutation testing (verifying the tests, not the code)

"A check is worthless until you have broken the code on purpose and watched it fail"
applies to the whole suite, not just to new regression tests. Every guard added during
the audit campaign was weakened one at a time, with the suite run against each
weakening. A guard nothing notices is not protected.

First pass over 18 guards: **13 killed, 2 survived, 3 unverified** (the mutation string
did not match — *unverified*, not passing). The survivors were real gaps:

| Guard | Why nothing caught it |
|---|---|
| `MoveTool` selection-root filter | the test exercised `selectionRoots` + `computeGeometry` directly, never `MoveTool` — so the CRITICAL parent+child double-apply could have been reintroduced silently |
| coalesce anchored to the last commit | the existing test happened to land on `currentIndex === 0`, so a *different* guard was rejecting the merge; the anchor itself was never exercised |
| legacy → schema-1 normalisation | `LEGACY_SCHEMA` and `SCHEMA_VERSION` are both `"1"` today, so correct and incorrect behaviour are indistinguishable until a future bump — exactly when it would bite |

Three tests were added to close them; the third required making the schema injectable
(`migrateIfNeeded(raw, currentSchema)`) so the future-bump case can be exercised now.

**Three of the mutations were themselves wrong**, and they failed in BOTH directions:

- Two produced false *survived* results — one changed an object field but not the local
  variable set on the next line; the other left the `try/catch` in place while claiming
  to remove listener isolation. Corrected, both were killed.
- One produced a false ***killed*** result. The unresolved-parent
  mutation did not compile (dropping the `continue` leaves `parentRect` possibly
  undefined at the deref), so jest exited non-zero having run **zero tests** — and the
  harness read any non-zero exit as "a test caught it". Mutated validly, by restoring
  the exact pre-fix code, it **survived**: nothing protected that guard. A test was added.

> **Harness rule:** a mutation run must assert that the suite actually RAN. Treat
> `Tests: 0 total`, or a non-zero exit with no failure count, as **unverified** — never
> as a kill. A false *survived* prompts investigation; a false *killed* is silent, and
> is the one that leaves a guard unprotected while looking green.

**Milestone 2 pass — 6 guards, 1 survivor, closed.** The auto-layout guards were each
weakened and the suite re-run: the dirty-ripple (`expandDirtyForLayout`), the reparent
and delete dirty-reporting, the `MoveTool` laid-out-child guard, the load-path
`layoutError`, and the flex-stack `gap` math. Five were killed immediately (2–3 tests
each). One **survived**: disabling `ReparentNodeAction`'s old-parent reporting broke
nothing — the 300-op fuzz, by chance, never reparented a child *out* of a multi-child
container at this seed, and there was no targeted test. A deterministic
reparent-out (and a matching delete) test was added; both now kill it. This is the whole
point of the discipline: **a fuzz is a sampler, not a proof of coverage — a survivor is
a missing test even when everything is green.** Two mutation attempts also reproduced the
"does not compile → `Tests: 0 total`" trap (a short-circuited `&&` un-narrows the
variable on the next line); per the harness rule they were re-authored to compile before
being trusted.

**Intrinsic-sizing pass — 5 hug guards, all killed.** Each weakened one at a time:
(1) the climb continuing only while hugging — reduced to one level → killed by the 3-deep
chain + pending-hug tests; (2) adding the first fixed container **before** the hug check
(so it's never added) → killed by 5 tests; (3) the measure fold ignoring children → killed
by 5; (4) dropping the pending→seed union → killed **only** by the deterministic
pending-hug test (the fuzz passes `pending=null`); (5) measure ignoring pending sizes →
killed by 2. Notably the one-level mutation (1) **survived the fuzz** — this seed never
builds a 2-deep hug chain with a bottom resize — and was caught only by the pinned
deterministic chain test, the same fuzz-is-a-sampler lesson as the M2 reparent-out gap.
The one-level and add-order mutations again hit the unreachable-code `Tests: 0` trap and
were re-authored to compile before being trusted.

**Flex-grow pass — 4 guards, all killed.** (1) not applying the distribution → killed by
3 tests; (2) dropping the `free > 0` guard so an overflow would shrink to a negative size
→ killed precisely by the overflow test; (3) moving the `grow` validation *after*
`layoutError`'s no-container early return (so a `{grow:-1}` patch with no container slips
through) → killed by the write-path test, which deliberately validates a container-less
patch; (4) `layoutContainerPass` dropping the child's `grow` → killed by the integration
tests (the pure `layoutChildren` unit tests still pass, since they feed `grow` directly).

**Adversarial agent review found one real bug the fuzz could not.** A multi-lens review of
flex-grow confirmed a preview-only defect: a **pending resize of a grow child** was
double-applied — the pending width fed the measure pass (so the child grew *past* it),
then the position-pass override clamped it back, leaving a gap before its sibling. The
`incremental === full` fuzz cannot see it (the override is in the shared path; the fuzz
passes `pending=null`), and the one prior pending-resize test used a non-grow child where
the override is a coincidental no-op. Fixed by having a pending patch on a laid-out child
preview **position only** (its size is already the layout's result); a regression test
proves preview == commit and fails without the fix. The review pass itself also perturbed
the working tree and dropped the `grow` wiring in `layoutContainerPass`; the same new test
caught that too. *Lesson: an agent review catches semantic/interaction bugs the property
fuzz is structurally blind to — but re-run the full gate afterward, because the review can
disturb the tree.*

**Grid pass — 5 guards, all killed, one gap surfaced.** Weakened: (1) auto-flow row
placement (all items in row 0) → killed by 2 tests; (2) `fr` tracks getting no share →
killed by 2; (3) `isLayoutContainer` not recognising a grid → killed; (4) the
mutual-exclusivity clearing in `applyMutations` → killed; (5) the `TrackSize` `fr > 0`
check → killed by the write-path test. Guard (3) was initially killed **only** by its unit
test — the delete-reflow test reports the parent directly (no climb), and `px`-row grids
don't resize on count — so mutation testing exposed a missing case: an `fr`-row grid's
heights depend on the item count, so **adding** an item (which reports only the new node)
must reflow existing rows via the climb. A deterministic `incremental === full` test was
added and now co-kills the mutation — the same "a survivor is a missing test" lesson.

**Constraints pass — 4 guards, one survived (a defensive gate), pinned.** Killed
immediately: the reference delta (`d = C − R` → `d = 0`, killed by the per-mode math + both
source tests), the `constraintRef` auto-capture, and the `layoutError` mode check. The
`!isLayoutContainer` gate **survived** — a valid container child has `computedLocal` and
never reaches the constraint branch, so no test exercised the gate (it only fires for a
damaged tree: a child claiming a container parent that does not list it). Added a
deterministic damaged-tree test (the child stays static, not repositioned to the container's
box) that now kills it — the gate is defensive but no longer unprotected.

**Constraints adversarial review — math clean, one write-path bug.** A read-only review
(a reference reimplementation matched `resolveConstraints` over 30,375 mode×size cases;
400+ constraint-heavy fuzz seeds with transforms and pending overlays found no
`incremental === full` divergence; all five design claims held) confirmed one medium
defect: the `constraintRef` auto-capture guard inspected only the incoming patch, so a
**second** constraints edit (a mode change, or an M5 inspector setting the two axes in
separate patches) re-captured the reference from the parent's *current* size — un-freezing
it, zeroing the delta, and teleporting the anchored child back to its rest position, which
undermines the whole frozen-reference model. Fixed by capturing only on **first** opt-in
(when the node has no existing `constraintRef`); an explicit ref in the patch (a deliberate
re-baseline) still wins. A regression test was proven to fail on the unfixed code.

**Margins + absolute pass — 5 guards, all killed.** Weakened: margin dropped from
positioning (killed by the flow-math test), absolute not excluded from the flex flow (2
tests), absolute not excluded from the hug measure, the constraint gate's `|| isAbsolute`
allowance (the absolute-can-be-constrained test), and `MoveTool`'s `&& !isAbsolute` (the
absolute-draggable test) — each killed by its targeted test. Both features degrade to the
pre-M2 behaviour when absent (in-flow / margin 0), so every existing test was byte-identical.

**Margins + absolute adversarial review — the margin math and absolute exclusion held (400×400
fuzz clean, every axis cross-checked); ONE high bug found.** Letting an absolute child of a
container be constrained exposed a latent flaw: `UpdateNodeLayoutAction` auto-captures
`constraintRef` from the parent's STORED size while `resolveConstraints` positions against
its COMPUTED size. Fine for a plain static parent (equal), but a container's computed size
routinely differs (hug), so a badge pinned to a hug-card corner flew off at rest (`x = 0 +
(50 − 400) = −350`). The fuzz was blind (both paths share the frozen ref and agree on the
wrong value); the one absolute+constraint test used a *fixed* container, sidestepping it.
Fixed by skipping the auto-capture for **container** parents (their stored size is an
unreliable reference — that capture is the M5 tool-layer's job, from the computed size); an
explicit ref still activates it. Regression test proven to fail on the unfixed code.

**Grid adversarial review — found TWO real bugs the fuzz was blind to.** A read-only
multi-lens review (100k random grids and 400 fresh fuzz seeds found the cell math and all
five design claims clean) confirmed two high-severity defects, both preview/edge-only so
`incremental === full` never diverged: (1) **resizing a grid item teleported it to its
ignored stored x/y** — the earlier "laid-out child previews position only" fix guarded
size but *leaked* position, and the resize tool's pending patch carries stored-based x/y;
fixed by having a laid-out child ignore a pending patch **entirely** (its whole rect is the
layout's result — size already folded through measure), with a regression test. (2) a
**transaction merging a container-set and a grid-set on one node dropped BOTH** layouts —
the merged delta held both and the post-hoc "clear both" in `applyMutations` cleared both;
fixed by carrying grid⊕container exclusivity **in the delta** (`UpdateNodeLayoutAction`
sets the other field to `undefined`), so the field-by-field transaction merge is last-wins.
Both regression tests were proven to fail on the unfixed code. *Reinforces: the property
fuzz cannot see a bug that is uniformly wrong across incremental and full — an adversarial
review can.*

### Reading a mutation run: three ways a verdict lies

A survivor is usually a blind fixture (below). But a *run* can be wrong before any fixture is,
and each of these cost real time on 2026-08-13 alone.

**THE FILTER IS PART OF THE FIXTURE.** `jest -t "…"` matches against the full test name, and a
pattern that reaches fewer tests than you think reports SURVIVED with total confidence. This
happened **three times in one session** — `-t "schema 67"` reached one of three tileset tests, and
four mutants read as survivors that were covered all along. The fix is not a better pattern: the
scripts now run the **whole suite per mutant**. Twenty-five seconds against a verdict you cannot
trust is not a trade.

**A MUTANT MUST COMPILE.** `if (false) …`, deleting a required field, assigning `null` to a
non-nullable — each of these fails `tsc`, the suite never runs, and the mutant "dies" having proved
only that the type checker works. The tell is a test count far below the real one (`152 total` when
the suite is 1,754). Every mutant should be the regression that would actually *ship*: a prop wired
to a no-op rather than deleted, a wrong default rather than a missing one.

**AN EQUIVALENT MUTANT IS NOT A GAP.** Some rewrites cannot change behaviour, and no fixture will
ever kill them — appending to a list instead of assigning it, when a `break` means the list is
written once either way; a bounds check the surrounding arithmetic already makes unreachable. When
one survives, decide which it is before writing a test: if it is equivalent, RETARGET the mutant at
whatever actually enforces the rule (the `break`, not the assignment) or record it in the code as
unkillable. Two are recorded that way — the row-bounds check in `composeFrame` and the
`?? "light"` default in `hydrateDocument`.

**AND KEEP ONE CONTROL that should survive.** A run where everything dies cannot distinguish a real
kill from a harness that fails every time — a stale anchor, a concurrent run, a broken revert. One
deliberately equivalent mutant per script is the cheapest possible check on the check.

### Fixture design: the assertion must be able to SEE the mutation

Across the paint modules, roughly ten of every mutation survivor had the same cause, and it
was never a missing assertion — it was a **fixture in which the mutation makes no
difference**. The test asserted the right thing about a case that cannot distinguish the two
behaviours. This is worth stating as a rule because it is cheap to apply *before* writing the
fixture and expensive to discover afterwards.

Observed shapes, each with the module it actually bit:

| Blind fixture | What it hides | Where |
|---|---|---|
| A **square** buffer, surface or grid | `width` ↔ `height`, row stride ↔ column stride, a transposed index | `Symmetry` (survived), `PixelBuffer`, `PixelPatch`, `Palette` |
| An **odd-only** (or even-only) size | the centre column/row case, and the de-duplication that depends on it | `Brush`, `Symmetry` |
| A **blank** "before" region | anything that reads the prior state — a patch that overwrites vs. one that composites | `PixelPatch` |
| **Equal error magnitudes** across compared candidates | a weighting, a tie-break, a channel drop | `Quantize` |
| A candidate placed **far away** in the compared space | "skipped" vs. "considered and lost" | `Quantize` (transparent palette slot) |
| **Small or sequential** indices | a stride, an offset, a two-hop lookup collapsing to one | `Gltf`, `Palette` |
| A bound checked on **one axis only** | the other axis's bound being absent | `PixelBuffer`, `TiledMap` |
| A **blank or uniform** input document | anything order- or content-dependent | `TiledMap` |

The checklist, applied when the fixture is written:

0. **Is this fixture a state the system can actually REACH?** The one that costs most. A
   hand-built fixture can be perfectly self-consistent and describe a configuration no
   producer ever emits — and then every assertion about it is true and says nothing.
   `SurfaceSpace` was written against a fixture pairing an identity `world` matrix with a
   non-zero `local` origin; `computeGeometry` never produces that pairing (it puts the whole
   placement in `world` and draws from the origin — `RenderModel.ts:488`). The module
   double-counted the node's position, six mutants died correctly, all assertions passed, and
   the bug surfaced only when the tool was wired to a real document. **Where a fixture stands
   in for a producer's output, build one from the producer.**
1. **Is any dimension equal to another?** Square is the default and the default is blind. Use
   3×8, not 8×8.
2. **Is the "before" state blank?** If so the test cannot tell a write from a merge.
3. **Are the competing candidates distinguishable only by the property under test?** If two
   things differ in three ways, the assertion pins none of them.
4. **Would the assertion still hold if I dropped the term I am testing?** If yes, it is not
   testing that term. (In `Quantize`, dropping the blue channel made the original test pass
   *more* strongly.)
5. **Does one test carry the whole protection?** Note it — `copyRect`, `applyPatch` and
   `diffRect` are each killed by exactly one test.
6. **Is this code compiled by anything the gate runs?** The one place the answer was NO is a
   SHADER: `tsc` sees a string, esbuild sees a string, jest sees a string, and the first reader
   that knows the language is a GPU driver on somebody's machine. An identifier named `packed` — a
   reserved word in GLSL ES 1.00 — therefore turned the entire WebGL backend off for months while
   every test passed and the app drew the right picture through the Canvas fallback. The guard is
   `GLSL_SOURCES` plus a reserved-word scan (mutant `RW1`), and the general form of the question is
   worth asking of any string this project hands to another language.
7. **Does the fixture walk THIS branch, or one that looks like it?** The most repeated fixture
   failure in this codebase is not a wrong assertion — it is a fixture that never reaches the line.
   Five in one sitting (2026-08-10), each caught by a survivor and none by a test:
   - SQUARE CELLS (16x16) hid a half-cell offset that read the wrong axis. Terrain's are 16x8 now.
   - A grid with EVERY tile filled could not tell `some` from `every`, so the rule forbidding stored
     tiles on an autotiled layer was unguarded. One filled cell among five empties tells them apart.
   - Clicks that all landed MID-CELL could not see a half-cell error, because the floor is the same
     either way. One pixel inside a boundary can.
   - A layer differing in cell WIDTH left the HEIGHT check unexercised: the first check refused it
     and the second never ran.
   - A rotation test built from RECTANGLES never reached the tile branch, which writes its own
     attributes — so "a tile object states its rotation" was protected by nothing.
   The shape of the question: when a branch writes its own output, the fixture has to walk *that*
   branch, not a sibling that resembles it; and when two checks guard one line, each needs an input
   the other would let through.
8. **Does the assertion state the RULE, or just accept the output?** A test can be true of every
   implementation and still be worthless. `rotatedTable`'s entries were checked with "this
   flip lands on the right mask" — which holds for ANY search order, because every one of the
   sixteen masks has more than one valid flip and masks 0 and 15 accept all eight. A mutant
   reversing the search survived a full battery (AT9, 2026-08-11). The rule is that the
   SMALLEST valid flip wins, so the least-turned tile does; stating that kills it, and stating
   it as a property rather than as sixteen pinned literals survives the class order changing.
   The question generalises: if you can imagine two different implementations both passing,
   the assertion is describing a symptom rather than the rule.
9. **Is this code REACHED by anything the app runs?** The sibling of question 6, and it has the same
   signature: a green test over code nothing calls. Escape's cancel was the case (2026-08-10). Seven
   tools implement an Escape branch — rotate, resize, marquee, move, pen, pixel-selection, the tile
   rectangle — and *not one of them could be reached*, because `App` resolved the DESELECT shortcut
   first and `deselect` stands aside only when nothing is selected, while a gesture that can be
   cancelled always has a selection: it needed one to start. Every unit test passed; the feature had
   never worked. Found by driving the real app, then by instrumenting: the tool was seen receiving a
   plain `q` mid-gesture and never receiving Escape.
   Three of those tests could not have caught it for a second reason worth naming — their fixture
   passed an event object with **no `preventDefault` at all**, so "did the tool claim the press"
   was not a question the fixture could ask. The guard is now behavioural (a counting
   `preventDefault`) plus a structural sweep of `editor/tools` for an Escape branch that never
   claims, so the next tool with a dead cancel fails the suite rather than the app.

This is checked, not asserted. **`npm run mutate:dimensions`** (`scripts/mutate-dimensions.js`)
runs the dimension-confusion family — and its neighbours, the mutations any *convenient* fixture
cannot see — over the paint modules, the Tiled reader, the mesh, nine-slice, the tile grid, the tile
brush and the autotiler, exiting non-zero on a survivor: the battery holds **402 mutants**.

**THE FIRST COMPLETE 402 VERDICT LANDED 2026-08-21, in two sessions.** A full pass on a clean
machine killed **350** with both deliberate controls (`EX20`, `RN3`) surviving as designed and one
real survivor, before the final 49 hit jest-spawn exhaustion (verdicts of "0 tests" after ~3 hours
of consecutive suite runs — the machine, not the code; the same run repeated the night before at a
different index). Those 49 were rerun the same day as a clean filtered batch at 2,021 tests:
**50/50 killed, 37s per mutant** — the fiftieth being `RU1`, the one real survivor, killed by a new
fixture (a stomp squashes a BODY; a region declaring stompable is not squashed by landing).
**Net: 400 of 400 killable mutants killed; the only survivors are the two controls, by design.**
**Harness debt closed 2026-09-02:** suites now run with Jest's documented `--runInBand` option,
the cache is cleared between each 50-mutant batch, and a zero-test result aborts immediately with
exit code 2 instead of allowing the remaining mutants to become meaningless UNVERIFIED entries.

The PREVIOUS full run was 2026-08-12 at **215 mutants, 215 killed** and 1,734 tests (**56m20s, 16s per mutant**,
nothing NOT APPLIED and nothing AMBIGUOUS); the eight added since — `EX15`–`EX22`, the exporter's
multi-tileset family — were run FILTERED at 1,757 tests, seven killed and one the deliberate
control; `TS1`–`TS2` (schema 68) filtered at 1,759, both killed; `CT1`–`CT4` (the collection draw
path) filtered at 1,765, all four killed — two of them only after the fixtures above were made able
to see them; `AN1`–`AN3` (tile anchoring) filtered at 1,767, all three killed; `CL1`–`CL3` (recovering
a tileset's column count) filtered at 1,772, all three killed; `RN1`–`RN5` (the runtime) filtered at
1,791 — four killed and one the deliberate control; `KB1`–`KB5` (input) filtered at 1,800, all five
killed, the last only after its fixture was given a jump fast enough to see it; and `TC1`–`TC5`
(per-tile collision) filtered at 1,808, all five killed; `FR1`–`FR6` (surface friction) filtered at
1,814, all six killed — one of them pinning a defect that had actually shipped in the first version;
`RG1`–`RG5` (regions and events) filtered at 1,821, all five
killed; `WS1`–`WS5` (world space) filtered at 1,828, all five
killed; and `OW1`–`OW5` (one-way platforms) filtered at 1,835, all five killed — one of them only
after its own condition turned out to be equivalent and was deleted. Said that way round on
purpose: "261 killed" would be a true-sounding sentence about a run nobody has done. The exporter's ten are
checked by the ROUND TRIP: a real map imported, exported and imported again, compared cell by
cell — so a mutation has to survive a reader that was written against files Tiled itself wrote.
Six cover `SurfaceSpace`, where the convenient fixture is not
a square buffer but **a box at the origin** (which hides a dropped origin term) and **a
round-trip-only assertion** (which hides a half-pixel shift, because it shifts both directions
equally). Three cover `TiledMap`, where it is **a map that offsets only one axis** (so a swap is
invisible), **a map that always states the attribute** (so a missing default is invisible), and
**a corpus where only one render order ever occurs** (so an inverted condition is invisible —
all 20 maps in the tree use `right-down`).

**WATCH IT IN A BROWSER TAB.** Every run writes `%TEMP%/vde-mutation-progress.html` — a bar, the
count, elapsed, an ETA and the last forty verdicts — rewritten after each mutant with a
`<meta http-equiv="refresh">` in its head, so the tab reloads itself. No server and no
dependency: `fetch` against `file://` is blocked, which rules out the obvious poll-a-JSON
design, so the state is baked into the document instead. It prints its own last-updated time,
which is what distinguishes a run that DIED from one that is merely slow. `MUTANT_POPUP=1`
opens it automatically; a background run should not throw a window at anybody, so that is opt-in.

**A KILLED RUN HEALS ITSELF ON THE NEXT ONE.** The restore lives in a `finally`, which a hard
kill skips — so an interrupted run used to leave a MUTATED source file in the working tree. That
happened twice in ten minutes on 2026-08-11, once leaving `node.tilemap = node.tilemap` in the
tilemap write path and once `width - 1 - y` in the vertical mirror; both compile, both are
wrong, and both would have been committed by anyone who did not check `git status`. The original
is now written to `%TEMP%/vde-mutation-pending.json` BEFORE the file is touched and cleared
after, and the next run puts back whatever it finds — **before** the dirty-tree check, because a
leftover mutant makes the tree dirty and a restore placed after that check could never fire.

**RUN THE PRE-FLIGHT AFTER ANY REFACTOR: `MUTANT_CHECK=1 npm run mutate:dimensions`.** It answers
one question — does every mutant's `from` still match its file, exactly once? — in about a second,
with no tests run at all. Until 2026-08-10 the only way to learn that a `from` had drifted was a
full battery, which is nearly an hour now, and that is backwards: `NOT APPLIED` is the verdict a
REFACTOR causes, so the moment to look is right after the refactor. Deriving `cellAt` from a new
`cellCoordAt` and `terrainCellAt` from `terrainCoordAt` moved five mutants' lines out from under
them (`TE4`, `TE5`, `TT2`, `TB1`, `TB2`) — found in one second, and all five re-authored and
killing before the change was committed. Three earlier ones (`TT2`, `SS5`, `RW2`) had each been
discovered the slow way.

**AND NO TWO MUTANTS MAY SHARE AN ID.** Seven exporter mutants were added as `EX1`–`EX7` to a
battery that already had `EX1`–`EX14`, so `MUTANT_ONLY=^EX` reported twenty-one where the author
meant seven, and a run of one id would have exercised whichever came first. The harness refuses a
duplicate id now, before anything runs: an id is how a survivor is named in a commit message and in
this file, so two mutants answering to one makes both records ambiguous — the same class of fault as
a `-t` filter reaching fewer tests than assumed.

**AND A FOURTH: `AMBIGUOUS`.** A `from` that appears TWICE in its file mutates whichever site
comes first, because `String.replace` takes the first — so the mutant silently tests a line its note
does not describe. Added 2026-08-10 after reading Tiled's object layers gave
`visible: a.visible === undefined ? ...` a second home: `TM4` re-aimed from a tile layer to an
object and went on reporting a kill, for a guard nothing was testing any more. Four mutants were
mis-aimed by that one change. Both this and `NOT APPLIED` exit non-zero.

**A CONTROL CHARACTER IN SOURCE is a lint error** (`npm run lint`), and it is there because nothing
else in the gate can see one: `tsc` compiles it, esbuild bundles it, jest runs it, and a terminal
renders it by ERASING the character before it, so the file reads correctly on screen while meaning
something else. On 2026-08-10 a word-boundary escape reached a regex as a literal 0x08 through a
shell heredoc, turning a pattern that matches every object tag into one that matches nothing — and
the reader then found zero objects in a file holding 114, with every test still green. Tab, newline
and carriage return are the only control characters a source file may contain; a deliberate one (a
NUL joining cache-key fields) is written as an escape so it is visible and so this check can tell it
from an accident.

**THERE IS A THIRD VERDICT, and it is the one that has actually cost guards.** `NOT APPLIED` means
the mutation's `from` matched nothing, so the mutant tested NOTHING while the run still summarised as
a pass — five guards were lost to it across two sittings. Three of those were **line endings**: every
`from` is written with `
`, so a two-line mutation matches a file newly written in the working tree
and stops matching the same file once a checkout turns it CRLF (this tree holds both kinds). The
matcher now normalises before matching. The other two were mutations "simplified" into a shape that no
longer appeared in the source. Read every `NOT APPLIED` as a missing guard.

**AND THE BATTERY ITSELF IS NOT LOADED BY THE GATE.** A syntax error in `scripts/mutate-dimensions.js`
once passed `npm run check` and `npm run lint` and was committed — the battery then died on require,
which is a tool reporting nothing rather than a tool reporting a problem. `check-module-headers` now
compiles every `.js` under `scripts/` (with `vm.compileFunction`, which compiles without executing).

It found the first survivor — `Symmetry`'s vertical axis reading
`width`, which survived all 1292 tests because every fixture but one was 8×8, and that one
exercised the horizontal axis only. It is not part of `npm run check` (it runs the suite once
per mutant, so it costs minutes rather than seconds) and it **refuses to run on a dirty tree**,
because it edits real source files and restores them.

A mutation whose `from` no longer matches is reported as **NOT APPLIED** and counted as a
failure, not skipped — the code moved out from under it and the battery is testing nothing.

## Doc-staleness tripwire (`npm run doc-drift`)

Each doc that describes specific code declares it in the doc itself:

```html
<!-- describes: src/core/actions, src/core/document/Serializer.ts -->
```

`scripts/check-doc-drift.js` flags a doc when any declared source has been **committed
to since the doc was last committed to**. Clearing the flag means committing the doc —
which is the re-read it exists to force. CI checks out full history with `fetch-depth: 0`.
A shallow checkout can give the source and its documentation the same apparent commit,
hiding a missed review.

It cannot tell you prose is wrong; nothing can. It targets the failure that actually
occurred: editing one section and never re-reading the rest, so drift accumulated where
nobody was looking.

**Ancestry alone passed a lie, so there are two more checks.** A doc committed a dozen
times still carries whatever banner nobody re-read: five of the seven stamped docs said
`schema v63` against a live 66 and every one was green. So a doc that *states* the schema
version must state the current one, read from `SCHEMA_VERSION` rather than restated here.
`schema vNN` is the stamp; `schema NN` without the `v` is a historical citation — the docs
make those constantly and correctly, and flagging them would be noise, which is what gets
switched off.

**And it refuses to pass vacuously, in two ways**, because the failure mode of a
pattern-matching check is matching nothing and reporting that all is well. A doc with a
frozen banner and no stamp is reported. So is a watched doc that declares no `describes:`
at all — `MILESTONES.md` and `PLANNED-FIXES.md` were both named in the script and neither
had a directive, so for its whole existence it looked them up, found nothing and moved on
without a word. They sat three weeks at a status line with **seven** milestones marked
not-started that had shipped. Being skipped is indistinguishable from passing.

All three conditions are verified by reintroducing them against the live tree and watching
each fire: a stamp reverted to v63, a `describes:` deleted, a stamp removed from a banner.

**Measured on first run against real history — 3 flags, 2 true positives:**

| Doc | Verdict |
|---|---|
| `API-CONTRACTS.md` | **true** — `migrateIfNeeded` had become a public export and was undocumented |
| `DOCUMENT-SCHEMA.md` | **true** — still described `version` as `= CURRENT_VERSION on new docs`; it is `SCHEMA_VERSION`, plus a stale `migrateIfNeeded` signature and a hand-written `NodeType` |
| `ARCHITECTURE.md` | **false** — its history claims were still accurate |

The `DOCUMENT-SCHEMA` case is the point: `CURRENT_VERSION` still *exists*, so no
identifier check could see it, and it is prose, so the API pin could not either. The
freeze rule had already missed it once. The tripwire caught it only by forcing the
re-read — which is the whole design claim.

**Not in `npm run check`.** It is noisy by construction: every source commit flags its
doc whether or not the doc is wrong, and the flag clears only on a doc commit. Adding it
to the gate is one line in `package.json`; that is a workflow-cost decision, not a
correctness one.

## Regression discipline

When fixing a bug, add a test that **fails on the unfixed code and passes after**. Example
this project follows (R2, the undo/history aliasing bug): the fix in
`hydrateDocument` was temporarily reverted to confirm the new test failed with the exact
corruption signature (`Expected 0, Received 50`), then restored so it passes. A regression
test that was never seen to fail proves nothing.

## Gaps / not yet automated (tracked, not silently ignored)

- **Renderer & tools** have only the beginning of automated **DOM** coverage. `emitSVG.test.ts`
  drives the emitter through a ~40-line FAKE DOM (attributes, children, the two `:scope >`
  selectors it uses) — the same move `emitCanvas.test.ts` made with a mock context. It exists
  because a real regression shipped that 1312 tests could not see: a raster's identity key was set
  as an `<image>` href, so a painted canvas was invisible on the DEFAULT backend. Beyond that: the renderer's pure model is
  unit-tested (`RenderModel.test.ts`), but the `emitSVG` backend, the `renderSVG`/
  `renderCanvas`/`renderScene` shims (canvas sizing, DPR, the backend switch), and the DOM
  plumbing of the move/draw tools are validated by browser smoke tests. Tool *logic* that is DOM-free
  is node-tested with fake events — the viewport math (`panBy`/`zoomAt`/`screenToWorld`),
  the `ToolController` pan-mode intercept, its **DOM-free corner-resize AND rotate** (handle
  picked by `handleAtPoint`; resize drives geometry, rotate spins about the AABB centre and
  live-commits a coalesced transform = one undo per continuous drag), the `SelectTool` marquee (drag →
  `nodesInRect`, click-to-select, shift-additive), and **alignment snapping** (`computeSnap`/`snapPoint`/
  `guidesForRect`/`snapTargetsExcludingSubtree`, with the MOVE drag and the corner-RESIZE both folding it in
  for a single top-level node). Adding jsdom-based emitter/tool tests is future work.
- **The interface shell now has a jsdom foothold.** `AppShellControls.test.tsx` drives all five
  workspace tabs, 3D-only control visibility, gizmo state, light routing, and the visible
  Play/Stop/Restart/Respawn states. `ThreeDInspector.test.tsx` drives typed light and 2D-surface
  edits through the extracted inspector seam. `FoldersDrawer.test.tsx` drives the extracted
  folders drawer: sheet slicing, atlas regions, SVG placement, palette quantise, numbered-run
  import (including the tileset-sized refusal), asset placement and export preview. The complete tool strip, options row, menus, canvas
  geometry and pointer plumbing still rely on the Electron/CDP smoke layer; jsdom does not provide
  layout or WebGL and cannot replace those measurements.
- **Electron main/preload** IPC is not broadly unit-tested (thin, and requires an Electron host).
  Project files have a three-case renderer workflow suite and `npm run smoke:file-workflow`, which
  launches Electron, opens a real project file through preload, applies the existing Action-backed
  timeline command, saves through the approved-path IPC handler, and verifies the edit in the bytes
  written to disk. `npm run smoke:startup` checks ordinary renderer startup; `npm run smoke:package`
  builds the NSIS installer and runs startup plus the full file-workflow smoke against the unpacked app.

## Conventions

- Test file mirrors the module and tags each `describe` with the requirement/fix id it
  satisfies (e.g. `T2`, `M24`, `R2`).
- Prefer the small factory helpers (`createDocWithRectangle`, `createDocWithParentChild`)
  over ad-hoc fixtures.
- Mock browser globals (e.g. `localStorage`) locally within the `describe` that needs them.
