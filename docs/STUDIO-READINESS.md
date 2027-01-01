# Canvas Fogworks studio readiness audit

20 December 2026 · Original audit on schema 90 · Local follow-up on schema 91

## Implementation follow-up

**All twelve reproductions below have local fixes.** The original evidence, priorities
and remote branch inventory are preserved below as the pre-fix snapshot.

- **Two Save failures** now have [disk revision checks and upgrade backups](../src/electron/projectFiles.js)
  and a shared size guard. The [save guide](PRODUCTION-WORK.md#saving-and-sharing-a-project) covers
  conflict choices, older files and recovery limits.
- **Six Play discrepancies** now have [single-world editor tests](../src/app/Play3D.test.tsx),
  [3D interaction and contact tests](../src/core/runtime/Gameplay3D.test.ts),
  [owner checks](../src/app/LogicPreview.ts) and [shared frame preparation](../src/core/runtime/GameplayFrame.ts).
  Logic treats contact as a beginning. Legacy native 3D rules retain per-step contacts.
- **Four packaging discrepancies** now have [offline HTML tests](../src/electron/GameHtmlExport.test.ts)
  and [3D package tests](../src/electron/GamePackageExport.test.ts). These include old saves,
  linked images, unused asset records and concurrent writes.
- Both stages of `lighting/many-lights` have been integrated into the working copy.
  See [lighting and effects](3D-FOUNDATION.md#lighting-and-effects-in-the-editor).
  The backlog and roadmap entries were reconciled with the base revision and renderer work.

### Asset and scene follow-up through schema 95

The [project library](PRODUCTION-WORK.md#project-library) now tracks users of images,
models, materials and environment textures, including unplaced templates. Actors can be
saved as named hierarchies, placed with local overrides and shared as single-root scenes.
The desktop editor follows model, sidecar, HDR and linked scene file changes.
Nested instances propagate through shared parents. Both players spawn and restore
hierarchies. Branch edits and file sync preserve surviving IDs and local overrides.
Conflict review covers competing edits, structural changes and shared records.
The editor stores glTF and HDR import settings. Game exports cache dependency
analysis, cooked assets and provenance. Portable presets target Web, Windows and
Linux. The 3D cooker can add BC1, BC3 or ETC1 mipmaps with a PNG fallback and
generate camera-selected LODs for static and animated indexed meshes. Models
can override the preset and use a single hull or automatic convex decomposition.
Skinned models can reduce joint counts at a distance and use per-bone boxes.
[Joint overrides and ragdolls](DOCUMENT-SCHEMA.md#bone-overrides-and-ragdolls-schema-98) are optional.
[Ragdoll contacts](3D-FOUNDATION.md#ragdoll-physics) support self-collision
and two-way dynamic impacts. [Active ragdolls](3D-FOUNDATION.md#follow-animation-with-active-ragdolls)
can follow clips with limited joint motion. File links currently require
sources under the project folder.

Desktop games can opt into [signed content delivery](STANDALONE-PLAYER.md#automatic-game-updates)
with update channels, automatic patch publishing, staged rollouts and
automatic recovery during startup. [Monitoring and automatic pauses](STANDALONE-PLAYER.md#monitor-and-pause-a-rollout)
require a separate service and depend on opt-in results. The service supports
bounded retries and [signed fleet rollback](STANDALONE-PLAYER.md#roll-back-a-release-across-the-fleet).
Authors
manage the HTTPS host and private key. Engine upgrades still require a
full desktop build.

## Original findings

**Start with safe collaboration and reliable exports.** Two people can lose one another's edits. A successful Save can leave a project that the same editor refuses to open. Even on small projects, a game can behave differently after export. These are the first barriers to putting a real production team on Fogworks.

Fogworks already has useful building blocks for a small offline game, including undoable authoring, a visual Logic editor, 2D and 3D playback, animation, save migrations and offline players. The proposed [production test](#a-production-test-for-two-people) ties them together. Godot is a workflow reference here. This review does not certify feature parity, performance or platform support.

## What was checked

- At inspection, local `main`, `origin/main` and peeled `v0.0.8` all pointed to `4be01d4`. **47 working files** predated this audit, 38 modified and nine untracked. They include gamepad and touch support, Logic multi-selection and clipboard changes, and a Jump fix. Those changes were available locally and absent from the tag. Capture this work, including the new files, before integration.
- The findings below concern that working copy. Tests used disposable projects with the real serializer and runtime. The file probes invoked the desktop handlers with stand-in window and dialog objects. The sound probe also mounted the editor in Electron. No user project was used as a write target.
- A **reproduction** below means an observed failure in that setup. A **review** identifies a code path or missing workflow. Proposed checks describe what would close the gap. P0 and P1 are priorities for this assessment, independent of [the existing backlog](BACKLOG.json).

## P0 — Protect work before a team shares a project

| Reproduction | What went wrong | Required regression test |
|---|---|---|
| **External edit lost on Save.** Open a copy of `game.vde`. In another process rename `floor` on disk. Rename `player` in the editor and save to the original path. | Save returned true and displayed “Saved.” Only the player rename survived. The session was clean and recovery was cleared. [ProjectSession](../src/app/ProjectSession.ts#L36) sends no expected disk revision to the [save handler](../src/electron/main.js#L893). The [atomic writer](../src/electron/atomicWrite.js) handles interrupted writes but cannot detect stale content by itself. | Track the last accepted **on-disk** revision before image embedding. Recheck under write coordination, including replace, delete and rename cases. Preserve local dirty state, recovery and the external file on conflict. Offer reload, save a copy and explicit replacement. Repeat with two sessions and edits during a pending save. |
| **Saved project cannot reopen.** Use 895 image nodes repeating a 57,121-byte PNG. The serialized 898-node project deserialized successfully. Save wrote 68,557,590 ASCII bytes. | Save marked the session clean and cleared recovery. Open returned “Embedded project exceeds 64MB.” [Open](../src/electron/projectImages.js#L40) checks 67,108,864 JavaScript string units after embedding. [Recovery](../src/app/RecoveryRestore.ts#L14) also caps content. Save accepted the larger project. | Share one size and readability check across Save, Save As, Open and recovery. Preflight the final embedded form before replacing the project or writing dependencies. Test below, at and above the boundary with ASCII, non-ASCII and relative images. Keep the previous readable project and a recoverable edit on refusal. |

**Until fixed**, coordinate one writer per file, keep a known-good copy, and use Save As to a fresh path if the file may have changed externally. A new path alone cannot make oversized content readable. Avoid duplicating large embedded images. Also review [the single recovery file per profile](../src/electron/main.js#L1022) before supporting concurrent sessions.

## P1 — Make Play predict the shipped game

Run the same content and input sequence in the editor and standalone player. Compare event order, world positions, HUD state, cues, saves and rendered output at fixed steps.

| Reproduction | Evidence and likely cause | Passing result |
|---|---|---|
| **3D Play dispatches a cue twice** | Give the animated triangle one Start sound. A mounted editor requested playback twice. A 20 ms simulation produced one cue in each world. [Play starts a 2D world](../src/app/App.tsx#L2579), [advances both](../src/app/App.tsx#L1450) and [reads the 2D HUD](../src/app/App.tsx#L3240). The [standalone 3D session](../src/runtime/PlayerSession3D.ts#L181) advances 3D. The probe counted playback calls. Audible output remains unverified. | Select one authoritative simulation for the active mode. Assert one cue, transition and score update per event. Verify the HUD, pause and restart against the same state. |
| **Parent transforms break interaction and spawning** | Place a player at X=0 and a lever under a parent at X=100 with range 2. Local X=1 worked from world X=101 and spawned at X=1. Local X=−99 failed from world X=1. An unparented lever at X=1 worked. [Gameplay3D](../src/core/runtime/Gameplay3D.ts#L65) reads local positions where [collision](../src/core/runtime/BodyContact3D.ts#L30) computes world transforms. | Use world positions for range tests, graph queries and root spawns. Cover translated, rotated and scaled parents and runtime movement. |
| **3D pickups and checkpoints can block approach** | Walk from X=0 toward a non-dynamic box at X=3 at speed 4 for 60 steps. The player stopped at X=1.47. Neither preset fired. Starting inside or using a dynamic box succeeded. [Motion resolution](../src/core/runtime/World3D.ts#L198) precedes [overlap events](../src/core/runtime/Gameplay3D.ts#L98). | Provide an explicit nonblocking sensor and make its intended use clear in both presets. Walk through it from outside. Assert one pickup, a working respawn and unchanged solid-wall behavior. |
| **On contact repeats continuously** | Two dynamic boxes touching for 60 steps gave 60 contacts and one enter. [Logic](../src/app/LogicModel.ts#L36) describes a beginning, [3D](../src/core/runtime/Gameplay3D.ts#L101) fires per step and [2D](../src/core/runtime/World.ts#L1435) gates the first contact. | Distinguish begin, stay and end. Assert counts through separation and re-entry in both modes. Preserve old behavior through explicit compatibility rules where required. |
| **An unreachable Logic win passes preview** | Put *Three interactions* on the player in `game.vde`. Export validation accepted it. Three Test events produced “uses = 3 · Win”. Three live interactions produced zero uses. [Preview supplies another actor](../src/app/LogicPreview.ts#L52) and [live interaction excludes self](../src/core/runtime/Interaction.ts#L13). | Explain the required target at attachment time. Offer a nearby object or a player input event. Distinguish a synthetic event test from a reachable scene test. Verify both valid and invalid owners. |
| **2D walk pose and parallax disappear** | For a three-frame walk, travel 27, camera X=120 and depth 1, the reconstructed [Play pipeline](../src/app/App.tsx#L1632) yielded sprite crop X=24 and background X=60. The [player pipeline](../src/player/index.ts#L147) gave 0 and 0. This compared computed frames before drawing. | Share frame preparation, including pose and parallax. Compare both computed values and screenshots in the actual exported HTML. |

## P1 — Ship complete, repeatable game packages

| Reproduction | What to change | Passing result |
|---|---|---|
| **3D command-line builds lose save compatibility.** Add a valid version-6 migration to `animated-3d.vde`. The editor collector produced one manifest entry. Normal and `--stream` CLI builds kept the entry inside the level but exposed zero entries to the player. | [Desktop export](../src/electron/main.js#L1000) passes migrations. [CLI export](../scripts/package-game.js#L26) omits them. Derive the manifest from the entry in [one shared collector](../src/electron/GamePackageExport.ts#L244). | Open the same prior save with all three outputs using the [real player reader](../src/player3d/progressFile.js#L64). Verify wrong-game saves remain rejected. The probe established a missing migration. It found no evidence of save deletion. |
| **A linked level works in Play and fails export.** Link the goal to `second.vde`, with a relative `sprite.png`. [Transition loading](../src/electron/main.js#L1191) embedded it. [Export traversal](../src/electron/main.js#L976) passed raw content to [validation](../src/core/export/GameExport.ts#L25), which refused it. | Use one confined, size-bounded level loader. Check post-embedding limits at each level and across the whole graph. | Move the HTML outside the project, disconnect source files and visit the second level. Verify the sprite and return transition. |
| **An unused 3D asset breaks a build.** Stock `animated-3d.vde` packaged successfully. Adding one unreferenced mesh record for missing `old-castle.glb` caused ENOENT after a serialization round trip. | [Import](../src/app/Asset3DImportWorkflow.ts#L30) retains records. [Packaging](../src/electron/GamePackageExport.ts#L175) and [project copying](../src/electron/projectDependencies.js#L249) traverse the catalog. Distinguish library assets from required runtime dependencies. | Report unused entries without blocking export. Include indirect textures, sidecars, spawn-only templates and linked levels. Missing used files must identify the dependent node. Preserve authoring assets during project copies. |
| **2D export replaced an existing `game.html`.** Exporting a valid level changed a pre-existing file with no confirmation in the handler. [3D export](../src/electron/main.js#L1007) uses exclusive creation. | Apply a consistent destination policy to [2D](../src/electron/main.js#L992). Separate success and failure in the [drawer](../src/app/FoldersDrawer.tsx#L1054), where the [green “Wrote” label](../src/app/FoldersDrawer.tsx#L1111) also wraps errors. | A second export preserves the existing build unless explicitly replaced. Race a new file into place, cancel, and induce a write failure. Only successful writes show a success message. |

## The missing branch

**Recover [lighting/many-lights](https://github.com/unexpear/canvas-fogworks/tree/lighting/many-lights) in two stages.** Its fork point is `edb1962`. It is four commits ahead and 13 behind `main`, touching 40 files. [Current scene collection](../src/renderer/Scene3D.ts#L308) silently stops at four lights. In a CPU frame probe it retained four of 400 inputs. Both lighting revisions retained 400, subject to a 1,024-light scene budget. Per-pixel and per-draw limits still apply.

1. **Keep schema 90 first.** [9add6e5](https://github.com/unexpear/canvas-fogworks/commit/9add6e5eb8fa1c8d974548c73ac305b6accffd38) selects 16, eight or four lights per draw according to GPU capacity. [c97aeb5](https://github.com/unexpear/canvas-fogworks/commit/c97aeb58656fd960bfcabb4ea5b16c1788e9df0f) adds clustered point lights, up to 32 per grid cell, and a demo. The combined virtual merge through this commit conflicted only in `package.json`. Preserve current CI and add the lighting scripts and smoke check. Test constrained GPUs as well as the clustered path.
2. **Review schema 91 separately.** [6a316be](https://github.com/unexpear/canvas-fogworks/commit/6a316be78ef3e009a385475409f414f15f45cf64) adds fog, particles and light strings. [7a4809a](https://github.com/unexpear/canvas-fogworks/commit/7a4809a06a5eafdc0052515382b82eb27347f73a) updates docs. [The schema 90 reader](../src/core/document/Serializer.ts#L333) rejects newer projects. Before resaving older work, require a compatibility warning, backup and verified migration, recovery, export and reference-project tests. Fix the [blank node and limit diagnostics](https://github.com/unexpear/canvas-fogworks/blob/7a4809a06a5eafdc0052515382b82eb27347f73a/src/renderer/Scene3D.ts#L345) for truncated strands and exhausted particle budgets.

The full branch has **12 conflicting files** against committed main. Keep the shared pose and quad handling in [Scene3D](../src/renderer/Scene3D.ts#L321) and resource cleanup in [emitWebGL3D](../src/renderer/emitWebGL3D.ts#L934). The other conflicts are `package.json`, `MILESTONES.md`, `PLANNED-FIXES.md` and seven documents covering 3D, animation, API contracts, roadmap, gameplay goals, standalone player and testing. Reconcile from current documentation so later changes survive.

### What ran in isolation

| Source | Observed locally |
|---|---|
| Archived `7a4809a` with the installed dependencies | Typecheck passed. 52/52 focused tests in five suites passed. Electron many-light and fog/particle checks passed, including pixel changes from fog, sparkles, snow and an eight-bulb strand. |
| Temporary combined tree through `c97aeb5`, current local changes overlaid, package scripts reconciled | Typecheck passed. 62/62 focused tests in seven suites passed. Both the existing 3D smoke and many-light smoke passed. Clustered rendering lit 400/400 cells on tiles and on one large quad. Forced per-object fallback lit 400/400 **tiled** cells at 16 lights per draw. |

These checks used Linux Electron and the current installed dependencies. They do not cover Windows, a fresh install of the branch lockfile, sustained frame times or all GPUs. The [branch smoke](https://github.com/unexpear/canvas-fogworks/blob/c97aeb58656fd960bfcabb4ea5b16c1788e9df0f/scripts/smoke-many-lights.js#L89) only requires the large-quad result when clustered lighting is available. Add a fallback-specific quality expectation and a frame-time budget before promising scene scale. No branch was merged.

### All nine non-main heads

A history-only `git branch -r --no-merged origin/main` lists all nine. Five branch tips have the exact **whole tree** of an earlier main commit. Three more have the same **stable patch ID**. Those eight changes reached main under different commit IDs. This comparison proves historical inclusion. Later edits can still change behavior.

| Remote branch on origin | Tip | Matching main commit | Evidence |
|---|---|---|---|
| `cursor/animation-002-playback-efee` | `3030dc9` | `b524031` | Tree |
| `cursor/export-001-signature-partition-ae77` | `e6e624e` | `eb139ac` | Tree |
| `cursor/save-migration-editor-7906` | `41237f3` | `e0ef505` | Tree |
| `cursor/shell-001-folders-drawer-f3c8` | `5ae3367` | `c1f8b69` | Tree |
| `cursor/shell-inspector-import-placement-9c3f` | `a5fe037` | `389ab23` | Tree |
| `cursor/project-001-power-loss-windows-0468` | `5434a3b` | `49ab6f9` | Patch |
| `cursor/release-001-evidence-gate-4d47` | `175fa29` | `edb1962` | Patch |
| `cursor/scale-001-no-gpu-sample-787c` | `c297dfc` | `1168f93` | Patch |
| `lighting/many-lights` | `7a4809a` | — | Four unique commits |

The fetched heads agreed with the remote listing. The full clone had one remote, one local branch, one worktree and no stash. All four tags from `v0.0.5` to `v0.0.8` are on main's history. Two unreachable local commits, `3900784` and `f51afc0`, differed from `6da682f` and `531d7c3` only in documentation. GitHub returned no pull requests for this repository despite old PR numbers in commit messages. The table relies on Git content. Deleted remote branches, private clones and unpublished work on other machines are outside this check.

To repeat the comparison, fetch heads, compare `git rev-parse <tip>^{tree}` with `git log --format='%T %h' origin/main`, and compare `git show <commit> | git patch-id --stable` on both sides. Use `git merge-tree --write-tree --name-only --no-messages origin/main <tip>` to inspect conflicts without changing the checkout.

### Release and planning records

- [GitHub v0.0.8](https://github.com/unexpear/canvas-fogworks/releases/tag/v0.0.8) was the latest published release. Its asset listing contained the Windows installer, Ubuntu DEB, Arch package, AppImage, portable Linux archive and SHA256SUMS. That confirms the uploaded inventory. It does not test installation or publish the local input and Logic work.
- [BACKLOG.json](BACKLOG.json) records 12 items, a 2 October reconciliation and source revision `bd70525`, which did not resolve in the full clone. [The roadmap](ENGINE-ROADMAP.md#L800) still maps `ANIMATION-002`, removed from the backlog in `b524031`. [The drift check](../scripts/check-doc-drift.js#L260) validates structure but misses both discrepancies. Reconcile completed items with the roadmap and check references against full history when available.

## What a small studio still needs

These are workflow gaps from code and documentation review. The priority order assumes a team building a small, offline desktop game with no-code designers and artists. The ENG numbers point into the [engine roadmap](ENGINE-ROADMAP.md). The linked Godot guides describe the comparison workflows.

### Build next, after the failures above

| Workflow | Current constraint | First useful deliverable |
|---|---|---|
| **Team projects** · ENG-07, 17 · [Version control](https://docs.godotengine.org/en/stable/tutorials/best_practices/version_control_systems.html) | Projects can link levels, but large serialized scenes with embedded images are hard to review or edit together. | A project root with independent scene files, stable references, deterministic text and generated data outside source control. Two artists edit separate rooms, merge and reopen on a clean machine with no absolute paths. |
| **Asset management** · ENG-02, 20 · [Import workflow](https://docs.godotengine.org/en/stable/tutorials/assets_pipeline/import_process.html) | The [folder reader](../src/electron/main.js#L621) can return up to 4,000 images. The [drawer](../src/app/FoldersDrawer.tsx#L1267) renders the first 300. Import can create new IDs and retained entries. [Load warnings](../src/app/App.tsx#L2063) can be confined to the console. | Search the full catalog, list uses and missing files, and let the artist relink or reimport under a stable ID. Replace a model and sprite sheet used in two levels. Preserve materials, animation bindings, overrides and undo. |
| **Reusable actors** · ENG-03, 15 · [Scene instances](https://docs.godotengine.org/en/stable/tutorials/scripting/nodes_and_scene_instances.html) | Visual components and templates exist. [2D](../src/core/runtime/GameplaySession.ts#L52) and [3D](../src/core/runtime/Gameplay3D.ts#L58) gameplay spawning takes leaf templates with a 256-spawn limit. A door with a sensor, mesh, animation and Logic needs a hierarchy. | Save an actor as a scene. Instance it with per-instance overrides, revert one field, propagate a source edit and spawn the whole hierarchy. Check local references, deletion, undo and reload. |
| **No-code gameplay** · ENG-03, 04, 06 | Logic has branches, functions, previews and debugging. [Graph actions](../src/core/document/BehaviorGraph.ts#L7) exclude sound even though [rules](../src/core/document/Gameplay.ts#L5) support it. Velocity has no Z. The [event list](../src/core/document/BehaviorEvents.ts#L3) has no general input event. [ScriptApi](../src/core/script/ScriptApi.ts) serves editor actions. | Define an input action called Use, connect it to an instance signal, animate a door, play a sound, move an actor along Z and change a HUD value. Expose typed connections, reusable graphs and a per-instance trace for this path. Validate reachability before export. |
| **Menus, HUD and input** · ENG-06 · [UI controls](https://docs.godotengine.org/en/stable/tutorials/ui/index.html) | [Bindings](../src/core/runtime/InputSettings.ts) cover nine built-in actions. The local device support expands how to trigger them. [3D text overlays](../src/player3d/textOverlay.ts#L40) and player settings provide only part of a game UI. | Author a responsive title screen, pause menu and inventory with focus traversal, prompts, scalable text and button events. Ship project-defined controls with player overrides. Navigate without a mouse and switch devices during play. |
| **Movement and agents** · ENG-05, 12 · [Navigation](https://docs.godotengine.org/en/stable/tutorials/navigation/navigation_introduction_3d.html) | [3D movement](../src/core/runtime/World3D.ts#L219) uses direct axes with optional gravity and collision handling. A complete grounded character and pathfinding workflow is missing. | Separate sensors from solids, support floor/slope/step detection, jump and moving platforms. Bake a walkable area, inspect a route and make one NPC replan when a door closes. |
| **Builds for players** · ENG-01, 19, 21 · [Headless export presets](https://docs.godotengine.org/en/stable/tutorials/editor/command_line_tutorial.html) | The editor exports 2D and 3D HTML and [Windows and Linux games with optional per-user installers](PRODUCTION-WORK.md#brand-and-export-a-desktop-game). [Offline content updates](STANDALONE-PLAYER.md#desktop-game-updates-and-rollback) support save checks and rollback. Named presets share title, version, icon, cooking, caching and streaming with the [3D CLI packager](../scripts/package-game.js). The Windows and Linux downloads on GitHub distribute the **editor**. [CI](../.github/workflows/ci.yml) runs on Windows. [Release packaging](../.github/workflows/release.yml) runs the Linux smoke on Ubuntu. | Use the [save check](GAMEPLAY-FOUNDATIONS.md#checking-save-compatibility) on a real previous slot. Launch a game without Fogworks installed, play, update and resume. Add installation tests on the actual supported distributions, including Arch and Bazzite. |

### Instrument immediately and extend as the sample grows

| Workflow | Next proof |
|---|---|
| **Debugging and profiling** · ENG-16, 19 · [Godot debugging and profiling features](https://docs.godotengine.org/en/stable/about/list_of_features.html) | Extend [graph debugging](../src/app/BehaviorDebugPanel.tsx) with a live scene tree, property watches, structured errors and a frame timeline. Capture simulation, rendering, draw calls, asset memory and slow frames on named hardware. Save an input replay that reproduces one bad frame in Play and in a development export. |
| **Animation, cameras and audio** · ENG-08, 13, 15 · [Audio buses](https://docs.godotengine.org/en/stable/tutorials/audio/audio_buses.html) | Build on [existing clips and blending](ANIMATION.md) with a locomotion blend tree, animation events and camera cuts. [Sound cues](../src/runtime/RuntimeAudio.ts#L112) use direct gain to the destination. Route music, effects and dialog separately. Verify one spatial footstep per event, ducking and pause/resume. |
| **Rendering and world scale** · ENG-09, 10, 11, 21 | Recover the lighting work, then profile shadows, large meshes and a moving camera crossing streamed cells. Verify editor and exported visuals, resource eviction, cold load, peak memory and frame-time percentiles on fallback and discrete GPUs. Publish limits with the sample. |
| **Later scope** · ENG-14, 22 | Decide multiplayer and third-party runtime extensions against an actual game requirement. Record which simulation state must survive replay and which gameplay APIs need stability before committing to either. |

## A production test for two people

**Build a two-room game with one shared door, a collectible, a checkpoint and a patrolling guard.** Use a small 3D scene for interactions and a 2D companion level to exercise pose, parallax and linked images. Keep the two player formats independent while testing them. The following is a proposed acceptance test.

1. An artist and a designer start from separate clean clones. Each edits a room. Merge both changes and deliberately race an edit to the same file. Neither side loses work. Interrupt Save and recover. Reopen the last good build after an oversized import is refused.
2. The artist updates the door mesh and sprite sheet. Both rooms update, one custom lock color survives, and an unused missing asset is reported separately. Move the project and rebuild offline.
3. The designer wires Use, the key count, door, HUD and cue in Logic. Walk into the collectible, respawn, trigger a door under a transformed parent and watch the guard reroute. Play from keyboard, controller and touch. Record a deterministic input sequence.
4. Run that sequence in Play and the exported game. Compare score, inventory, contacts, position, cue count, camera and selected rendered frames. Fail on a duplicate event, lost override or silent asset substitution.
5. Build from a clean checkout on CI. Install on clean Windows and Linux hosts. Complete both rooms, save, install the next game build and resume the old save. Record the artifact versions, hardware, timings and any discrepancies.

**Order of work.** Preserve the local changes first. Add the two failing Save cases to regression tests and fix them. Then close Play and export discrepancies. Recover the schema 90 lighting work independently. Use the two-room project to drive shared assets, actors, Logic, UI, navigation and distribution. Require the migration checks before introducing schema 91. This ordering keeps the next release useful while leaving a measurable path to a team workflow.
