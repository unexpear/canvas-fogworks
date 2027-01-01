# Shared player runtime — loading and session lifecycle

[Desktop content updates](STANDALONE-PLAYER.md#desktop-game-updates-and-rollback)
start a candidate session in a hidden window. The native host waits for the first
frame before switching. An unsuccessful install keeps the running session open.
The host selects the active content before opening its progress slot. A rollback
can therefore restore the previous build's own save without reverse migration.

For [automatic updates](STANDALONE-PLAYER.md#automatic-game-updates) the
native host verifies a signed announcement and reconstructs a full update
from a patch or downloads the full file. The running session keeps its current
assets. At restart, the host verifies the queued bytes and checks the save
the new build would load. A failed compatibility check leaves the previous
version active until the player confirms the switch. [Update channel](STANDALONE-PLAYER.md#update-channels)
changes take effect at startup before resolving the current build, downloads
or save slots. Legacy feeds retain their original storage paths.

With [staged rollout](STANDALONE-PLAYER.md#staged-rollouts), the desktop host
checks a signed schedule before fetching content and on queued activation.
[Automatic rollback](STANDALONE-PLAYER.md#automatic-rollback) monitors the
first 30 seconds after installation and can restore the previous build after
an interrupted launch. The game renderer has no access to the rollout seed.
Publishers can [pause or automatically resume delivery](STANDALONE-PLAYER.md#resume-a-rollout-automatically).
For a [fleet rollback](STANDALONE-PLAYER.md#roll-back-a-release-across-the-fleet),
the native host checks the installed announcement and the publisher's signed
order before opening the game. It restores the retained predecessor or
the bundled build. Both save slots survive.

In 3D, the host supplies decoded mesh motion to the simulation when creating
or restoring the world. The player derives reduced palettes from model import
settings, including schema 98 [per-bone overrides](3D-FOUNDATION.md#override-individual-bones).
Bone collision samples the full rig. [Active ragdolls](3D-FOUNDATION.md#ragdoll-physics)
keep full-resolution collision at every distance. During the fall,
[visual weight](3D-FOUNDATION.md#blend-physics-and-get-back-up) can mix
animation into the skin. During get-up the boxes follow the recovery pose.
Each placement has its own pose, even when several actors share a mesh.

A spawned hierarchy occupies consecutive records in the existing progress format.
Restore validates a complete tree against the level before replaying its removals,
physics and pending behavior. Campaign restoration reuses the same path in both profiles.
The [export tests](../src/electron/PrefabGameExport.test.ts) cover offline reconstruction.

The editor [asset cache](../src/app/ProjectAssetCache.ts) uses the shared readers and
tracks changes of project path, asset source and ID. A late load cannot overwrite a
reimport or repopulate a closed project. The player still reads its own packaged data.

<!-- describes: src/runtime, src/electron/SaveCompatibility.ts, src/app/Asset3DImportWorkflow.ts, src/app/LevelTransitionWorkflow.ts, scripts/smoke-level-transition.js -->
<!-- re-read 2026-10-04: packaged games can take their save-migration list from the entry document. Session loading still does not write the new slot. An optional world-partition table is validated with the package. Cell residency is a separate caller-driven session. Loading and PlayerSession3D staging are otherwise unchanged. -->
<!-- re-read 2026-10-02: PlayerSession3D accepts an explicit save-migration list. Loading and session staging are otherwise unchanged. -->

Implemented 2026-09-12 as Q02 loading and player-session slices in the [engine roadmap](ENGINE-ROADMAP.md).
These modules provide reusable loading/session behavior, not the desktop host itself. The
[standalone follow-up](STANDALONE-PLAYER.md) supplies the export and packaged player; F1 remains
incomplete. The initial shared extraction did not change app 0.0.5, schema 78 or persisted files.
The [gameplay follow-up](GAMEPLAY-FOUNDATIONS.md) adds schema 79 rules and separate versioned
player progress; it does not merge runtime saves with project Save or editor recovery.

## Ownership and dependency map

| Module | Responsibility | Must not own |
|---|---|---|
| [ProjectReadHost](../src/runtime/ProjectReadHost.ts) | Read-only level, model, sidecar and environment contracts | File dialogs, Save, history, IPC registration or raw filesystem access |
| [Asset3DLoader](../src/runtime/Asset3DLoader.ts) | Existing glTF/GLB parsing, embedded texture sources, HDR decode and transient libraries | Document edits, Actions or React |
| [RuntimeProject](../src/runtime/RuntimeProject.ts) | Stage and publish a destination document and its libraries; discard superseded results | Editor savepoint/history, graphics resource ownership or simulation ticking |
| [PlayerSession3D](../src/runtime/PlayerSession3D.ts) | Direct entry/restart, staged world adoption, pause/Stop and host-driven fixed-step timing | DOM event listeners, frame scheduling, GPU resources, file dialogs or editor authority |
| [GamePackage](../src/runtime/GamePackage.ts) | Bounded inline manifest validation and level-scoped allowlisted reads | Filesystem/network fallback, package export, GUI or asset-license decisions |
| [Asset3DImportWorkflow](../src/app/Asset3DImportWorkflow.ts) | Undoable editor import Actions, plus compatibility exports of shared loaders | A separate copy of runtime decoding |
| [LevelTransitionWorkflow](../src/app/LevelTransitionWorkflow.ts) | Compatibility export of the shared level loader | A second runtime session implementation |

The existing editor imports continue to resolve to the same functions/class through re-exports.
Future players import `src/runtime` directly. The current browser-bundle regression traverses
the complete loader dependency graph and refuses app, editor, Electron, Action and React modules,
or unresolved external imports. It also checks that the graph actually includes the shared loader
and document deserializer so the assertion cannot pass on an empty build.

## Asset settings at load time

Scene mesh and environment records carry [import settings](DOCUMENT-SCHEMA.md#import-settings-schema-94).
The shared loader applies model scale and up axis to static and animated geometry,
and exposure and horizontal flipping to HDR samples. The runtime can reproduce these
choices from the package alone. Editor previews and the export cache stay on the
authoring machine.

### Running a cooked game

[Export presets](PRODUCTION-WORK.md#cook-assets-and-save-export-presets) act
during a build. The player reads the prepared mesh, image and environment bytes
through the same level-scoped resource reader. A texture size limit can reduce
detail in a published game while the editor still displays the original source.
Use the packaged player to check the result at its target resolution.

Windows and Linux share the [desktop player](STANDALONE-PLAYER.md#build-a-standalone-windows-or-linux-player),
including the sandbox, progress slots and stream verification. A streamed build
requires the desktop host to read its chunk files. Choose `--inline` for direct
browser playback. The player never needs the original preset JSON or build cache.

## Play and frame preparation

Each run has one simulation. In the 3D workspace the 3D world supplies the HUD
tallies, behavior debugger, sounds, level transitions and respawn state. Switching
between 2D and 3D workspaces stops Play. Restart returns to the authored entry level.

[GameplayFrame](../src/core/runtime/GameplayFrame.ts) prepares the scene for
both editor Play and the offline players. The 2D projection applies spawns, body
positions, facing, walk crops, tile changes and animation before parallax. Camera
offsets affect the rendered layers only. The 3D projection places runtime objects
before sampling animation tracks and motion fades.

## Shared audio

Editor Play and the two standalone players use [RuntimeAudio](../src/runtime/RuntimeAudio.ts).
A player reserves at most 32 pending or active voices and runs up to four browser decodes
concurrently. Requests for the same source share a decode. A failed decode can be retried.

The cache holds up to 32 cues and 64 MiB of decoded samples across all channels, with a
32 MiB limit per cue. Active sounds keep their buffers. The least recently used idle cues
leave first. If the active sounds leave too little room, the new cue is refused with a
diagnostic. These limits cover retained samples. Browser decoding can temporarily use
additional memory.

Stop disconnects voices and cancels queued playback. Late decodes cannot play, report
stale errors or refill the cache. Successfully decoded cues can be reused after Stop.
Disposal also empties the cache and closes the audio context.

## Host contract

- `readLevelFile(currentFilePath, target)` returns serialized project content and its resolved key.
- `readEntryFile(entryKey)` returns an explicitly authorized entry and resolved key; only the player host requires this additional method.
- Optional `readProgressLevel(levelKey)` returns a known packaged level for validated progress
  restore. Hosts without this capability refuse restore; it never falls back to arbitrary paths.
- `readProject3DFile(projectFilePath, source)` returns base64 model bytes.
- `readProject3DSidecar(projectFilePath, modelSource, relative)` returns base64 dependency bytes.
- `readProjectEnvironmentFile(projectFilePath, source)` returns base64 Radiance HDR bytes.

Parameter names preserve the existing bridge contract. Project keys are opaque to the runtime:
the editor uses filesystem paths; a future package host can use manifest keys. The host must
resolve relative references, authorize the current project and enforce path, file and batch limits.
The type definitions alone are not a sandbox, permission system or manifest validator.
Existing Electron confinement and read bounds are unchanged. Ordinary 2D project image embedding
still belongs to its host read path; moving these modules does not add image embedding to every host.

A host without 3D methods can load levels without 3D assets. To preserve existing behavior,
any asset-bearing destination requires all three 3D read methods, even if that particular level
has no HDR. A method can refuse unlisted resources. No Save, file-picker or editing method is
required by the runtime. Hosts should expose only intended operations rather than broad IPC access.

The source supports this separation through [TypeScript type-only imports](https://www.typescriptlang.org/docs/handbook/modules/reference.html).
Electron recommends narrow bridge methods; see [context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation).
Neither structural typing nor bundling proves a hostile host safe.

## Lifecycle and failure behavior retained

Within each mesh or HDR reload, IDs with the same source string share one read and
decode of the source and its dependencies. Treat the returned buffers as read-only.
Each ID still receives its own failure report. The next reload reads the source again.

1. Each transition increments a generation before the level read.
2. The destination is deserialized, then model/material sources and HDR libraries stage privately.
3. Only the current generation publishes document, resolved key and both libraries together.
4. Failure keeps the prior published runtime. Superseded success or failure returns `false`.
5. Reset advances the generation and drops runtime-owned references; previously returned libraries
   and the editor's independent libraries are not mutated.

This is logical cancellation, not physical I/O abort: already-started reads/decodes may finish.
Texture sources are prepared here; browser image decoding/upload and GPU disposal are later owners.
Do not infer that every dependency is GPU-ready immediately after transition resolves.

The transition path parameter still supplies the editor's saved-project context when no runtime
level is active. The existing unsaved-project error is retained for compatibility. Players instead
use `RuntimeProject.open(host, entryKey)`, which reads the entry directly and shares the same staged
hydration and generation handling. They do not need an invented current level or editor Save path.
No entry-read IPC method has been added to the editor bridge.

## Player session lifecycle

`PlayerSession3D(host, entryKey, gameId?, saveMigrations?)` retains one configured entry and a privately staged candidate
for each asynchronous load. Existing editor play mode is unchanged and does not use this class.

| Operation | Contract |
|---|---|
| `start()` / `restart()` | Reload the configured entry, hydrate assets and create a fresh simulation; restart never means the last visited level |
| `followTransition()` | Follow the current simulation's target using its resolved level key; ignore duplicate requests while loading; the host explicitly retries failures |
| `pause()` / `resume()` | Preserve the world but reset timestamp anchoring; pause during a load remains effective when that load completes |
| `stop()` | Clear active/pending references, advance cancellation generation and reset error/clock; late successes and failures cannot revive the game |
| `advance(timestamp, input?)` | Consume a finite nonnegative monotonic timestamp in milliseconds and current movement input; use the existing bounded 60 Hz solver |
| `frame(width, height)` | Derive a backend-neutral scene from simulation transforms, shared animation and hydrated resources; return null when stopped |
| `interact()` / `checkpoint()` / `respawn()` | Shared gameplay commands against transient world state, not document history |
| `saveProgress()` / `restoreProgress(content)` | Require the package hash; encode bounded progress or adopt a same-build save, or a save whose hash and progress version are in the session's explicit migration list, then stage that level before adoption |

A candidate must deserialize, hydrate and contain a 3D camera, and its initial simulation must
be constructed before the session replaces any active document/world. Failure preserves the
previous scene, pauses it and exposes an error while rejecting the request. The caller must handle
that rejection. A failed first load remains stopped with a diagnostic. A successful retry clears
the error; a superseded request returns false without replacing a newer error or world.

Simulation is frozen during loads and while a level transition is pending. The host calls
`followTransition()` once when it observes a target and catches errors; `advance()` never schedules
I/O or retries a failed level every frame. After a failed transition, successful explicit retry
remains paused until resume. `start()`/`restart()` request running state unless paused during loading.

The first timestamp after load, pause/resume or a backwards clock change only anchors time.
Missing movement input supplies zero control instead of keeping the player's last input velocity.
The current typed dynamic Player is controlled; scenes without one can still preview animation.
Non-finite timestamps/input are rejected; movement axes must be within -1..1 and optional speed
within 0..1000. The existing solver caps long gaps to five fixed steps. Invalid viewport sizes
are refused outside integer 1..16384; this bound is not a GPU hardware-support guarantee.

The host owns requestAnimationFrame scheduling, [keyboard, gamepad and touch input](GAMEPLAY-FOUNDATIONS.md#named-input-actions),
blur/visibility handling and rendering. It passes movement axes and speed to the session.
Device bindings and held input stay in the host. It must pause on focus/visibility loss and resume
deliberately. This avoids treating background time as gameplay; see
[browser animation-frame timing](https://developer.mozilla.org/en-US/docs/Web/API/Window/requestAnimationFrame).
The class creates no event listeners, global timers or GPU context, and stores no pressed-key state.
It returns state for trusted host inspection; TypeScript read-only types are not a runtime sandbox.
Player progress encoding and staged restore now live in the session; a separate narrow store
owns persistence and the standalone host supplies checkpoint/respawn/save/load controls.
The standalone host follow-up owns event/render
integration and render-device teardown; these responsibilities do not move into the session.

### Save checks during export

The [compatibility checker](../src/electron/SaveCompatibility.ts) runs in the build
host. It uses the same ID the player uses for storage. In 2D this is SHA-256 over
the parsed and reserialized game after stripping editor libraries. In 3D it is
SHA-256 over the exact packaged manifest bytes. Reformatting a 3D manifest changes
its identity.

For an actual progress file, `adoptProgress` validates the profile, version,
build migration and campaign records. The checker restores each saved level
against the new package. In 3D each restore uses an isolated `PlayerSession3D`
and the package reader verifies the length and hash of requested streams. No
simulation frames run and no player storage is opened. Checking previous HTML
extracts the payload without executing the embedded player or following paths
to sibling files. See [checking save compatibility](GAMEPLAY-FOUNDATIONS.md#checking-save-compatibility)
for supported inputs and the limits of build-only reports.

3D progress v7 preserves ragdoll activation, poses and velocities even in
visited levels. Restoring an active pose requires matching enabled joints
and parent links. An incompatible pose fails before the session switches.
For a level with a driven or blended rig, `ragdollTime` restores the simulation
clock before the player samples animation and rebases behavior delays.
Older v7 saves still work without this field. Timed poses save physics
elapsed time or a recovery record with the frozen starting pose, selected
clip and recovery time. Restoring checks the enabled hierarchy, selected
clip and available duration. Ordinary clip changes and fractions of a
physics tick remain transient.

## Verification and next work

[RuntimeBoundary tests](../src/runtime/RuntimeBoundary.test.ts) cover shared implementation identity,
a browser-only dependency graph, opaque package-key reads with a real owned glTF fixture, missing
host capabilities preserving the current level, and a stale failure after reset/new load.
Existing import and transition tests continue to cover Actions, hydration, failure and cancellation.
The dependency check uses [esbuild's in-memory build and JSON metadata](https://esbuild.github.io/api/#metafile),
not a search of minified names. Real Electron smokes remain necessary to verify IPC integration.

Verification on 2026-09-12: all 2,176 Jest tests in 42 suites, typecheck, module headers, build,
Open–Edit–Save, staged 3D level hydration and authoring Electron smokes passed. The authoring
smoke includes the offline three-level 2D game, PNG and sound checks. Documentation links,
backlog JSON and whitespace checks passed. The history-based doc gate still reports the
uncommitted roadmap and this new document, plus the existing FEATURE-AUDIT/PLANNED-FIXES
history flags. No commit, push, installer rebuild or new platform certification is claimed.

The lifecycle follow-up adds [PlayerSession3D tests](../src/runtime/PlayerSession3D.test.ts) covering
entry/transition/restart, malformed or camera-less entry, failed hydration, Stop during reads,
superseding requests, pause while loading, clock/input validation and equivalence with the existing
solver. Both loading and session modules must pass the editor-free browser dependency check.
The Electron level smoke also drives an actual session through entry, advance, frame submission,
pause, restart and Stop during reload, using the relocated fixture and confined asset reads.
The original lifecycle smoke supplied its entry through a test host. The package follow-up below
replaces that adapter with the validated inline package reader; editor IPC endpoints remain unchanged.

Lifecycle verification on 2026-09-12: all 2,190 Jest tests across 43 suites, typecheck, module
headers, build and rebuilt Open–Edit–Save/level/authoring Electron smokes passed. The level smoke
reports `playerLifecycle: true`. Documentation links, backlog JSON and whitespace checks passed;
the same four documentation-history flags above remain. These results supersede the earlier
extraction-only test count, not the remaining package/distribution limitations.

Q03 follow-up: the [inline game package v1](GAME-PACKAGE.md) and read-only resolver are implemented,
with an explicit per-level resource/transition allowlist and no external read fallback. The real
level smoke now drives PlayerSession3D from that manifest and reports `packageReader: true`.
Package follow-up verification passes 2,240 tests across 44 suites, typecheck, headers, build
and Open–Edit–Save/level/authoring smokes; see GAME-PACKAGE.md for limits and remaining doc-history flags.
The [standalone follow-up](STANDALONE-PLAYER.md) adds package writing, Q04's
event and rendering host, a payload checksum and unsigned unpacked builds for
Windows and Linux. The standalone host has no editor authority. The editor
owns a separate export endpoint. The packaged player now plays embedded sound cues and draws
screen-space 2D text over the 3D view. Clean-profile acceptance is `smoke:player-acceptance`.
Buffer, image and HDR bytes can stream from a host-supplied chunk when a level reads them; models
and fonts stay inline. `check:player-exe-evidence` is the clean-machine EXE scoring path. No
clean-machine result is recorded. `check:package-signature` fail-closes without a certificate or
publisher, and the exporter still stamps those fields null. A world-partition cell session can
stream declared payloads around a caller focus; the packaged player does not supply that focus.
The complete F1 gate remains open.
