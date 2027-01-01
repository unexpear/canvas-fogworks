# Production workflow programme

<!-- describes: src/app/GameUpdatePanel.tsx, src/electron/GameUpdateExport.ts, src/electron/CookEtc1.ts, src/electron/GameInstaller.ts, src/electron/SaveCompatibility.ts, src/app/SaveCheckPanel.tsx, src/electron/CookMesh.ts, src/electron/CookBc3.ts, src/renderer/Bc3Texture.ts, src/electron/DesktopExport.ts, src/app/GameIcon.ts, src/core/actions/ConflictReview.ts, src/core/actions/PrefabConflicts.ts, src/app/ConflictPanel.tsx, src/app/ExportPresetPanel.tsx, src/core/export/ExportPresets.ts, src/app/FoldersDrawer.tsx, src/electron/GameAssetCook.ts, src/electron/CookModel.ts, src/electron/CookTextures.ts, src/app/PrefabHierarchy.tsx, src/core/actions/PrefabStructure.ts, src/app/AssetImportPanel.tsx, src/electron/GameBuildCache.ts, src/app/ProjectLibrary.tsx, src/app/SpawnTemplateField.tsx, src/app/AssetReimport.ts, src/app/ExternalScenes.ts, src/electron/projectSources.js, src/electron/projectDependencies.js, src/core/document/NestedPrefabs.ts, src/core/runtime/SpawnHierarchy.ts, src/app/ProjectAssets.tsx, src/app/ProjectAssetIndex.ts, src/app/ProjectAssetCache.ts, src/app/SceneTransfer.ts, src/app/SceneTransferButtons.tsx, src/core/actions/PrefabAction.ts, src/core/document/PrefabInstances.ts, src/core/document/Prefabs.ts -->

## Saving and sharing a project

The desktop editor tracks the bytes it read on Open, before embedding relative images.
If another writer edits, replaces, moves or deletes the file, Save keeps your edits
open. Use **Save a Copy** to preserve both versions, or **Reload from Disk** to take
the other version. Replacing or recreating the original requires an explicit choice.
A change during staging can also stop a save. Retry after the other writer finishes.
Local Fogworks writers coordinate within a destination folder. A separate program can
still write between the final disk check and the filesystem rename.

Save, Save As, Open and recovery use the same maximum of 67,108,864 JavaScript
string units per serialized project. The desktop file check includes expanded relative
images. An oversized edit stays in memory and leaves the last readable save and prior
recovery intact. Reduce the image data before closing. This limit is separate from
the game packaging and linked-level budgets.

**Project format 101** adds [ragdoll blending and get-up animations](DOCUMENT-SCHEMA.md#ragdoll-blending-and-get-up-animations-schema-101).
Opening an older project leaves it unchanged. The first in-place desktop
upgrade offers a copy or **Back Up and Upgrade**.
Upgrading `level.vde` saves the exact old file as `level.vde.pre-v101.bak` beside it,
adding a number if needed. To reopen that version with an older editor, copy the backup
to a fresh `.vde` name in the same folder. Keep its assets with it. A backup of the
project file does not include external dependencies.

Export into an empty folder. Both offline game exports preserve existing HTML files.
A linked level can use a local relative PNG. Unused 3D assets stay in the authoring
project and are omitted from game packages. Both command-line export modes inherit the
entry document's save migrations.

Requested scope: all five priorities from the September 5 project review. Both visual/pixel authoring and game authoring remain first-class tracks. Local ignored example assets are not distribution fixtures.

Gameplay follow-up (2026-09-12, schema 79): named input actions, interact rules, bounded
template spawning/despawning, checkpoint respawn and versioned current-level player progress
are now implemented for 2D/3D, including a Controls panel that rebinds those named actions.
See [Gameplay foundations](GAMEPLAY-FOUNDATIONS.md) for exact
semantics and verification. The schema 78 baseline below is historical. General scripting and complete 3D audio remain open. Visited-level game values are saved as player-progress v6.
Explicit cross-build adoption and `npm run test:progress-crash` cover listed content hashes and a killed progress writer. Power-loss testing remains open.

## Project library

Open **Library** beside **Logic** in the toolbar. Stop Play first. Choose **Assets** to manage files or **Scenes & prefabs** to build reusable groups. The Inspector also opens the prefab controls for the selected node.

### Find and repair assets

- Search by name, path, asset ID or owner. Filter by type and usage, or choose **Missing / failed**. Expand a record to see who uses it. Select an owner to open it in the Inspector. A prefab may own an asset even when it has no placements.
- Use **Browse folders** on desktop to import new files. Image search and paging cover the files returned by the desktop scanner, up to 4,000 per scan. **Place image** and **Place model** reuse assets already in the project. Models keep their asset IDs and available material slots.
- Save the project before using **Reload** or **Relink…** on a model or HDR environment. Reload rereads its source. A failed manual reload keeps the last good preview and shows a warning. Relink chooses a replacement under the project folder, checks material slots and clip indices (including get-up clips), and updates all records sharing that exact source. The scene and prefab references keep their IDs.
- Rename changes the display name on a 3D record. Undo restores a rename, a relink or a cleanup. Reload only refreshes the decoded data. **Review all unused** lists records eligible for removal, including unused material slots. Removing records leaves source files on disk. Embedded 2D images live in their owners and leave the library when the last use is removed.

### Keep models up to date

**Auto reimport** starts enabled in the desktop editor. Save the project first. Replace a
GLB, glTF, referenced buffer or image, or an HDR environment under the project folder.
The editor checks for changes about every two seconds in batches of up to 128 sources.
Use **Check now** to scan immediately. Play pauses monitoring. The switch lasts for this
editor session. Embedded 2D images change only when you edit the project.

A successful reload refreshes the preview for every record sharing the source. It keeps
your authored IDs, material choices and undo history. A missing file, incomplete write
or incompatible model leaves the last good preview available in this session. Check
**Missing / failed** and fix the file or use **Relink…**. Exports read the on-disk files,
so fix these warnings before shipping.

### Set import settings

Save the desktop project, open **Library → Assets** and expand a model or HDR record.
Change **Import settings** and choose **Apply & reimport**. Every record with the same
kind and source uses those settings. Undo restores the previous settings. To discard a
custom setup, choose **Reset to defaults** and apply again. Save to keep the change.

- For a glTF or GLB model, use a scale of `0.01` to convert centimeters to meters.
  The range is 0.0001–10000 and the default is 1. Choose **Z up** if the model was
  authored with a vertical Z axis. The default is **Y up**. The geometry and animation
  change together. Check any colliders separately because their authored sizes stay fixed.
- **Import animations** starts enabled. Before disabling it, switch existing clip
  users to **Bind pose** and set **Get-up clip** to **Return to animation** on
  ragdolls. Include unplaced prefabs.
- HDR environments accept exposure from −16 to +16 EV and a horizontal flip.
  One extra EV doubles the linear light intensity. Defaults are 0 EV and no flip.

Reimport reads the original files without rewriting them. A failed read or an incompatible
clip assignment keeps the previous settings. Automatic reloads and game players use the
saved settings.

### Build a linked prefab

1. Select a node such as a door with a sign and a switch underneath it. Choose **Create prefab…** in the Inspector or select the scene node in **Library → Scenes & prefabs**. Enter a name and choose **Create prefab**. The selected hierarchy becomes the first linked instance.
2. Pick the prefab, choose a parent or **Scene root**, set the local offset and choose **Place instance**. The offset uses pixels for 2D and scene units for 3D. The new hierarchy gets fresh node IDs. Internal targets follow the copy. Existing player control stays with its owner.
3. Choose **Edit in scene**. Change the sign color on one door. Edit the width of a different door and choose **Apply to all** on that instance. The width updates across the group. The sign keeps its color. Root position and player control stay local.
4. Select any child to inspect its instance. **Revert** resets one field. **Revert all** restores the whole instance. **Detach** makes it independent. Removing a prefab unlinks all its placements and keeps their nodes. Undo reverses each operation, including propagation to other instances.

Apply promotes every override on the chosen instance. When two copies change the same property differently, [review the conflict](#resolve-prefab-and-scene-conflicts) before applying. Ordered lists such as keyframes, graph nodes and rules update as a unit. A node has one outermost instance and can also belong to nested prefabs. Use **Apply hierarchy** to share additions and moves from the scene. Deleting a mapped node in the scene detaches that instance. Use **Remove branch…** in the library for a shared deletion. The library keeps the template even after its last placement disappears.

Shared behavior graphs retain project links unless a graph spawns a node inside the group. Such a graph becomes local when captured. A function that spawns a node in the group requires moving that action into the actor graph or using **Place independent actor copy**. An ambiguous external reference stops Apply before changing the scene.

The project stores up to 128 templates, 256 nodes per template, 4,096 template nodes and 1,024 direct instance bindings. The normal project size limit still applies. In Play and exported games, placements are ordinary scene nodes. Both game exporters omit the editor library. A hidden spawn template is also a placed hierarchy and travels with the game.

### Nest a prefab

To reuse a hinge in several doors, select **Hinge** in the prefab list. Under **Place
under**, choose a linked door node and choose **Nest in Door**. This adds a hinge to
every copy of Door, including copies inside other prefabs. To start with an existing
arrangement, capture an unlinked parent containing whole linked instances. The
editor rejects cycles and chains deeper than 16 definitions.

Select a hinge to work on Hinge. Choose its parent above the overrides to edit Door.
Applying changes to Hinge updates its uses throughout the project. Door can keep its
own hinge color, and individual doors can override it again. Use **Edit hierarchy → Unlink…** on Door to keep that hinge as ordinary content in every door. **Detach** on
one outer instance keeps its immediate child links. Each command can be undone.

### Edit a prefab hierarchy

1. Select a local definition in **Library → Scenes & prefabs** and expand **Edit hierarchy**.
   Select the intended parent, choose another prefab and click **Add branch**. This also
   works before placing the first copy.
2. Select the added branch. **Move up** and **Move down** change sibling order. Use
   **Move under…** and **Move branch** to make it the last child of a different parent.
   Local coordinates stay fixed, so the branch can shift on screen.
3. A nested prefab moves as a unit. To change its contents, open its definition.
   **Unlink…** keeps the nodes and deeper links. **Remove branch…** removes the entire
   subtree across copies after confirmation. Undo restores the definition and all copies.

You can also add a new child or rearrange children in a placed instance. Select that
instance or choose **Review hierarchy** on the new child. **Apply hierarchy** shares
the new structure **and** the instance’s property edits. **Restore hierarchy** restores
only the parents and order when the same nodes are present. Move new children outside
the instance first to keep them separate. The editor rejects cycles. If another copy’s
hierarchy differs, review the proposed change before accepting or detaching that copy.

### Spawn a hierarchy in Play

1. Select the prefab in **Library → Scenes & prefabs** and choose **Place spawn template**.
   This adds a separate hidden root. Existing visible placements stay visible.
2. In **Logic**, choose the actor that should trigger the spawn. Connect an event to
   **Spawn actor**, choose the entry beginning with **Spawn ·** and pick the target.
   The same template picker is available in rules and functions.
3. Start Play. The root appears at the target and children retain their local offsets.
   Hidden children stay hidden. Despawning a parent retires its subtree.

Each level run has a budget of 256 spawned nodes, including hidden descendants.
A hierarchy must fit in full. A 2D hierarchy requires translated parents without
rotation, scaling or auto-layout. A 3D hierarchy needs a spatial root and must exclude
cameras, lights and environments. See [gameplay limits](GAMEPLAY-FOUNDATIONS.md).

### Move a scene between projects

Use a single-root `.vde` to share a reusable hierarchy. The file can also open as a normal project. Choose **Import .vde** for an independent snapshot or **Link .vde…** to follow changes on disk.

1. In the source project, select a prefab in the library and choose **Export .vde**. This downloads the saved template. Apply any instance edits you want to include before exporting.
2. Copy any 3D source files and their sidecars alongside the receiving project. Preserve the folder structure. For example, a mesh recorded as `art/cart.glb` belongs under `art` next to the destination project file. Use **Assets** to relink missing files.
3. In the receiving project, choose **Import .vde** and pick the file. The library selects the new prefab. Place it when ready. Undo removes the import and its newly added dependencies together.

You can also import an existing project with one root and up to 256 nodes. Group multiple roots under one parent first. The destination keeps its own scene, active theme, lighting settings and save configuration. The import skips any separate prefab library stored in the source file.

#### Follow a scene file

In the desktop editor, save the host project and put the source under its folder,
for example `scenes/door.vde`. Use **Link .vde…**. The editor stores the relative path,
a content digest and the last good snapshot. A model at `art/door.glb` relative to that
scene resolves to `scenes/art/door.glb` in the host. Save As carries the linked file and
its project dependencies to the new folder. Keep the source file separate from the host.

**Auto-sync scenes** checks while the editor is idle, about every 2.5 seconds. Each
successful change updates the definition, its parents and their placements in one
undoable edit. Save the host to persist that update. Overrides and placement survive.
Undo keeps the previous snapshot for that revision in the open editor. **Sync now**
reapplies the file. Turn off auto-sync to pause it for the session.

**Relink…** selects another compatible file. **Unlink** keeps the current snapshot
as an editable local prefab. Link updates run from the file into the host. To edit the
definition, edit the source or unlink it first. A linked scene can be nested inside
another prefab. The file contributes its resolved tree, without its own library.

Keep the root ID and scene dimension stable. Reuse the same node IDs and types for
surviving content. Sync can add or remove branches, reorder siblings and move children
between parents. Changing a child ID counts as removing the old child and adding another.
Each placement gets its own new IDs. References inside the new branch follow that copy.

The last good snapshot stays in place when a revision needs review. A changed root,
incompatible node type or dimension, or incompatible timeline requires editing the
source or importing a separate copy. Choose **Unlink** to keep editing locally.
For a model or HDR source already used by the host, its host import settings take priority.

#### What travels

- The hierarchy keeps its authored node IDs inside the template. Placement assigns fresh IDs and updates internal references.
- The scene includes referenced mesh, material and texture records, material source meshes, tilesets, animation clips, design tokens and token aliases. The file stores relative paths for 3D assets. Embed 2D images and tile sheets first. For project-relative images, open the source in the desktop editor and save it before import.
- Behavior assets and called functions retain their IDs. The scene includes nested calls and the gameplay variables they use. A shared graph that spawns a child becomes local so each instance spawns its own child.
- Matching definitions reuse destination records. Review conflicting dependencies before import. To keep both definitions, rename the incoming one and fix its source references first. Repeated imports receive a numbered name.
- A scene with animation can provide a missing timeline. An existing project timeline must use the same frame rate and cover the source frame range.

#### When transfer stops

Keep component masters, slot content, interaction targets, mesh bones, animation drivers, respawn points, warp destinations and spawn targets under the same root. Remove transitions to other level files before transferring. Move a function's spawn of a scene node into the actor's graph so placement can update the target. The project size and prefab library limits apply before the import enters history.

### Resolve prefab and scene conflicts

In **Library → Scenes & prefabs**, use **Apply to all** or **Apply hierarchy** for
a local prefab. Select a linked scene and choose **Review conflicts** after an
automatic sync stops. **Sync now**, **Relink…**, **Link .vde…** and **Import .vde**
can also open a review. The editor keeps the current project intact until you decide.

1. Compare **Previous**, **Local** and **Incoming**. For example, if a door was at
   35% opacity and the local and source edits changed it to 70% and 50%, choose
   **Keep local value** to keep that copy at 70%. **Use incoming value** updates
   it to 50%. Identical edits and unrelated properties merge automatically.
2. Work through each page. Bulk buttons affect ordinary fields only. A shared
   dependency such as a material, tileset, graph, function, gameplay variable, clip
   or design token needs its own decision. Using the file’s definition affects
   **every user of that record**. Keep the project definition to reuse it in the
   incoming scene. Incompatible types and broken references still block adoption.
3. Compare parent and child order for hierarchy changes. If all linked members
   survive you can keep the local arrangement and merge properties. Accepting the
   incoming arrangement can move extra local branches to the scene root. Their
   coordinates stay local, so check their positions. If a child moved outside, put
   it back or detach the copy.
4. A removed node with local edits needs explicit approval to discard those edits.
   Detaching preserves the whole affected placement, including its nested contents,
   as independent nodes. For an overridden branch in a parent template, unlinking
   keeps its contents in that parent. Player control and surviving references block
   destructive removal.
5. Choose **Apply decisions** or **Apply and sync**. A parent decision can reveal
   another conflict in a placed copy. Finish that review too. A successful update
   takes one Undo. **Cancel review** leaves the project unchanged.

Automatic scene checks pause during review. If the project or file changed, start
a fresh review. **Keep snapshot** skips the current file revision in this session.
**Sync now** retries it, and a new disk revision resumes automatic checks. This
does not write to the source file.

### Cook assets and save export presets

Open **Folders → Export** and select a **Game export preset**. The editor prepares
assets while exporting a game. Your project and source files stay unchanged.

| Preset | Longest supported 3D texture side | PNG compression |
| --- | --- | --- |
| Original assets (default) | Original size | Unchanged |
| Web | 1024 px | Maximum |
| Windows | 4096 px | Balanced |
| Linux | 2048 px | Fast |

Under **Preset settings**, choose a target and a **3D texture limit**. Full size
disables resizing. **Optimize assets** controls PNG recompression and model
optimization separately from the size limit. For example, select Linux, choose
512 px, enter `Handheld` and choose **Save as new**. Choose **Save changes** to
update a saved preset or **Reset** to discard a draft. Up to 32 custom presets
and the last selection stay in the local editor profile. **Export JSON** shares
the current settings. Use **Import JSON…** on another machine.

- Scene PNGs keep their pixel dimensions so sprite frames and tile coordinates
  still line up. Recompression only replaces them when the result is smaller.
- The 3D exporter can resize supported PNG model textures and HDR environments,
  compact glTF and GLB models and narrow eligible index buffers. Unsupported
  images such as JPEG and WebP keep their bytes. The report counts changed,
  resized and skipped assets and compares the bytes processed.
- **GPU texture compression** adds mipmaps to supported power-of-two PNG color
  textures. Use BC1 on S3TC devices or ETC1 on ETC1/ETC2 devices for opaque maps.
  Use BC3 on S3TC devices for alpha. The player keeps a PNG fallback, so the
  download grows. Numeric maps, sprites and tiles stay on their original paths.
- **Mesh simplification** aims to keep 75%, 50% or 25% of the triangles in eligible
  indexed glTF and GLB meshes. It protects borders and limits visual error. Check
  the reported triangle reduction and inspect the result in motion. Skinned and
  morphing meshes retain full near detail and can use [animated LODs](3D-FOUNDATION.md#animated-mesh-lods)
  at a distance.

- Enable **Automatic mesh LODs** for one or two lighter versions of the near mesh.
  Adjust the percentage of triangles, allowed error and screen diameter for each
  level. The default thresholds are 160 and 64 pixels. Check silhouettes near each
  switch. See [LOD settings and a preset example](3D-FOUNDATION.md#asset-cooking-for-games).
  Set [per-mesh overrides](3D-FOUNDATION.md#per-mesh-lod-overrides) in **Library →
  Assets → Import settings** to keep a hero model at full detail or simplify
  a distant prop more aggressively. A
  [fitted box, sphere or single or compound hull](3D-FOUNDATION.md#generate-collision-for-imported-3d-models)
  stays the same across all levels.
- **Skeletal LODs** in the model's import settings reduce joint counts in
  the editor and player independently of triangle levels. Generate **Per-bone
  boxes** to move collision with the full animation. Review the joint boxes,
  disable unwanted ones and check contacts in Play before shipping.
  [Keep or collapse a joint](3D-FOUNDATION.md#override-individual-bones)
  at a specific level. Enable [ragdoll physics](3D-FOUNDATION.md#ragdoll-physics)
  on a character to let the boxes drive the pose. Choose a forearm to
  [set a hinge](3D-FOUNDATION.md#set-limits-for-individual-joints) or
  [follow animation with motors](3D-FOUNDATION.md#follow-animation-with-active-ragdolls).

These settings start off. They work independently of **Optimize assets**.
Select a cooking target to see them. Changing the cooked payload can change the
save identity, so test save migrations before shipping.

To update an existing desktop game, keep the original title, increase the
version and follow [Desktop game updates and rollback](STANDALONE-PLAYER.md#desktop-game-updates-and-rollback).
To [deliver patches automatically](STANDALONE-PLAYER.md#automatic-game-updates),
configure the HTTPS directory and public key before shipping the desktop
build. Choose the [channels](STANDALONE-PLAYER.md#update-channels) players
can use. Archive each channel's game HTML and streams for the next patch.
Enable [Staged rollout](STANDALONE-PLAYER.md#staged-rollouts) to increase
availability on a UTC schedule. [Monitor startup outcomes](STANDALONE-PLAYER.md#monitor-and-pause-a-rollout)
to pause delivery at a chosen failure rate. Test [automatic rollback](STANDALONE-PLAYER.md#automatic-rollback)
on a preview channel first. [Automatic resuming](STANDALONE-PLAYER.md#resume-a-rollout-automatically)
is optional. For a confirmed bad release, [sign a fleet rollback](STANDALONE-PLAYER.md#roll-back-a-release-across-the-fleet).
Use **Desktop game update → After signing** to [publish from the editor](STANDALONE-PLAYER.md#publish-signed-updates).

### Brand and export a desktop game

1. In **Folders → Export**, select **Original assets** or your host platform.
2. Open **Preset settings** and enable **Custom game branding**. Enter a title
   suitable for a filename and a version such as `1.0.0`. **Choose icon…** accepts
   a square PNG up to 2048 px and 4 MiB. The editor embeds a 256 px copy in the
   preset. Choose **Save as new** to keep it for later builds.
3. For a 3D game, save the project first. Optionally enable **Stream 3D assets
   in desktop and CLI** to load buffers, images and environments on demand.
   Single-file HTML stays self-contained.
4. [Check save compatibility](GAMEPLAY-FOUNDATIONS.md#checking-save-compatibility)
   against an existing player save or previous export. The report shows both IDs.
   Test actual player saves after adding any needed migrations.
5. For a single setup file, enable **Build desktop installer** and export for
   your platform. See [installation and removal](STANDALONE-PLAYER.md#build-a-game-installer).
   Change the version for each release.
6. For an unpacked game, leave **Build desktop installer** off. Click **Export
   2D game** or **Export 3D game** for your platform, then pick
   the parent folder. The editor creates a new folder and reports the executable
   path. Existing builds are protected. Run the game and share the entire folder,
   including libraries and licenses. Keep Linux executable permissions intact.

The editor uses its installed runtime offline. Windows builds require Windows,
Linux builds require Linux. These are unsigned standalone games. A Linux
desktop must support the Electron sandbox. The exporter installs no system files.

For a command-line 3D build, export the preset file and run
`npm run package:game -- game.vde handheld-build --preset Fogworks-Handheld.json --desktop`.
Windows desktop builds use the Windows target on Windows. See the
[command-line workflow](STANDALONE-PLAYER.md#share-export-presets) for overrides,
streaming and the JSON format.

### Reuse game export work

**Folders → Export → Use game build cache** starts enabled for desktop game exports.
The export result reports reuse. Changing the target, texture settings, mesh percentage or any LOD setting invalidates the affected cooking work. Clear the checkbox to rebuild without reading or
writing cached products. Keep using a new destination for every export.

For a 3D command-line build, run `npm run package:game -- game.vde out-1`, then use
`out-2` for the next build. Add `--no-cache` for a clean build or `--cache-dir DIR`
for a private cache outside the output folder. See [build caching](STANDALONE-PLAYER.md#game-build-cache)
for locations and limits. Concurrent exports can share a cache. A temporary claim lets
one writer remove an old entry. An interrupted cleanup can leave the cache over budget
until the next write after the claim expires in one minute. Neither the project nor
the exported game needs the cache.

## Delivered baseline (schema 78, app 0.0.5)

All five tracks have implementation; this is a bounded production baseline, not completion of every future engine capability. Historical M18 slice counts are unchanged. The remaining work below is tracked in `BACKLOG.json`.

1. **Project safety.** `ProjectSession` unifies toolbar/menu Save and Save As. A path/savepoint advances only after a successful host write; failed or overlapping saves are visible, and edits made during a save stay dirty. New/Open/close have unsaved-edit protection. Native recovery snapshots are written every five seconds and offered at startup. Recovery does not replace explicit Save and can lose edits since the last successful checkpoint. Cross-folder Save As copies a bounded linked-level graph, relative images, glTF/GLB/HDR sources and glTF buffers/images, with confinement and conflict refusal. Native Open embeds confined relative images, including states, overrides and tilesets. It never copies unreferenced packs. Writer-process exits now test editing, partial writes, file flush, pre-rename, post-rename and post-directory-fsync recovery. The post-rename kill still sees the new bytes and is not a power-loss proof, because the directory entry was not flushed. The next replacement removes a temporary file left by a killed partial write. The browser restores the same snapshot from local storage, and `smoke:crash-relaunch` kills the real editor after a checkpoint, then relaunches it to restore and to discard. A recovery snapshot is not applied when the explicit save is newer, and it never writes the project file by itself. See the exact bounds below.

2. **Shared authoring.** Aseprite imports preserve the existing timeline, clips and controllers. Incoming timings are converted to the document FPS only when all boundaries land exactly on frames; incompatible timing fails before mutation. Clip-name collisions receive unique names and imports cannot shorten the timeline. The export drawer now offers whole-canvas PNG with decoded images/fonts, transparent or authored background, content framing and no grid/selection overlays. PNG is limited to 16 megapixels / 16,384 pixels per side and rejects native 3D capture. Chromium smoke checks actual unlit and lit pixels.

3. **Gameplay and export.** Runtime Entity inspector rules support start/enter/leave/contact/separate events, any/player conditions, self/other targets, win/lose/despawn/velocity/score and embedded sound actions. Choose Authored rules on the player to disable the compatibility platformer rules. `stepGameplay` is shared by editor and player; commands modify transient world state, not document history. Level playback has its own document/path and stages destination meshes, material textures and HDR environments before publication. Failure preserves the previous runtime; Stop/Restart and superseding transitions invalidate late reads. Authoring caches, Save target and history remain separate. The export drawer can write a standalone offline **2D** `game.html`, including a bounded linked-level graph, embedded images/sounds, camera, controls and restart/respawn. That 2D exporter refuses external images, unsupported runtime geometry and native 3D. A separate [standalone 3D export](STANDALONE-PLAYER.md) packages reachable assets and custom fonts, reports unsupported features and writes unsigned provenance. Clean-profile acceptance is automated. Embedded sound cues and screen-space text play in that package. Buffer, image and HDR bytes can stream from sibling chunks. Signatures and a recorded clean-machine EXE pass remain open. Broader script/condition bindings remain open. The [shared Web Audio player](PLAYER-RUNTIME.md#shared-audio) supports 32 voices, four concurrent decodes and 32 cached cues, with a 32 MiB decoded limit per cue and 64 MiB across the cache.

4. **Native 3D.** glTF import retains TRS tracks and four-influence skin data. The 3D inspector selects a clip, loop/speed and optional second clip/pose-blend weight; Run or timeline scrubbing samples it. STEP, LINEAR (including quaternion slerp) and CUBICSPLINE are tested. CPU skinning is limited to 100,000 vertices, 128 joints per skin, one buffer and four million imported scalar values. These are safety limits, not a 60 FPS guarantee. Invalid/singular sampled poses report a diagnostic and fall back to the imported pose. Rotated box SAT and sphere contacts replace AABB-only overlap queries. Setting gravity or restitution enables penetration correction. Other dynamic bodies also subdivide fast movement near static obstacles, retaining axis-by-axis response. Skins of at most 16 joints deform on the GPU; larger skins, morph application and the reference formula stay on the CPU. Automatic crossfades and morph weights are sampled with the clip. Dynamic-pair impulses, angular dynamics and a production character controller remain open.

5. **Owned examples and measurements.** The small original visual/game/animated-triangle examples remain unchanged. `reference-projects/authoring-v1/` adds Signal Garden (editable pixel atlas, palette, master and 15 component instances) and Signal Relay (three 68-node stages, 24 collectibles, upper routes and gates). `npm run examples:create -- <new-folder>` regenerates portable copies and refuses existing folders. CPU benchmarks now include these exact projects, 1024-square raster encoding/decoding, 500 instances, 100 animated mesh draws and isolated disk reload. `benchmark:gpu` measures production WebGL CPU submission and asynchronous GPU queries when available. Chromium completes the three-level offline game and exports the workshop PNG. SCALE-001 release budgets are calibrated in the section below; they stay informational and are not a hardware-independent CI gate.

## Commands and evidence

- `npm run ci`: typecheck, module headers, doc drift, header-claim inventory, mutation-target preflight, complete Jest suite, real writer-process crash tests, build, startup/file/lighting/3D/level-transition/authoring Electron smokes.
- `npm run smoke:package`: build the Windows NSIS package and launch the unpacked executable for startup and Open/Edit/Save tests. It does not silently install the application on the user's machine.
- `npm run benchmark:authoring`: informational local measurements, including the mixed soak, noisy 2048 raster and textured scenes; intentionally no hardware-dependent CI failure threshold. `npm run test:benchmark-budgets` locks the budget formula and the rule that extra host samples do not move it. `node scripts/record-benchmark-sample.js` stores a later host beside the frozen budgets. `node scripts/preview-hardware-admission.js` prints a physical-GPU admission and leaves that cohort unchanged.
- Focused regression suites: `ProjectSession`, `ProjectFileWorkflow`, `projectDependencies`, `asepriteImport`, `CanvasExport`, `GameplayPanel`, `GameplaySession`, `GameExport`, `LevelTransitionWorkflow`, `GltfMotion`, `Collision3D` and `ThreeDInspector`.
- `smoke:authoring` uses actual Chromium PNG decoding/pixel inspection, silent generated WAV decode/play/stop, and an offline game reaching victory. This is not an audible listening test.
- Mutation preflight checks all 402 targets still match; it is not equivalent to executing and killing all mutants.

## Shared-authoring follow-up — 2026-09-07

Portability is limited to 32 levels, 4096 dependency files, 64 MiB per dependency and 256 MiB per copy batch; linked project files retain the runtime's 20 MB limit. Nested level paths obey the same per-level directory confinement as playback. Return links from sibling levels are rewritten to the new entry filename. A self-linked entry must keep its filename during cross-folder Save As; the operation refuses a rename rather than writing stale references. External URLs and absolute paths are not downloaded/copied. Project relocation does not copy custom fonts; standalone 3D export packages referenced faces separately. Existing conflicting assets are never overwritten. The entry project is committed only after copying succeeds.

**Interrupted Save As.** The editor writes each asset to a private staging folder in the destination, then creates the final name exclusively. On a retry, it reads `.fogworks-dependency-journal.json`. On volumes with file IDs, a private ownership marker lets recovery recognize its staging directory even if adding files changes the reported creation time. A missing or modified marker prevents cleanup. It removes an unfinished copy only if the destination still shares the staged file's identity and its bytes match the original digest. It removes only empty directories whose recorded identities still match. Restored files and in-place edits survive. A different asset at the same path causes a conflict. Keep that folder intact and retry in a fresh folder if you need both versions.

Older journals record only names. On volumes without hard links, Save As uses an exclusive copy and an interruption can leave partial bytes. In either case, recovery preserves files whose ownership it cannot verify. After the payload files are flushed and directory flushes are attempted, the editor appends and flushes a `filesSynced` record. Recovery keeps those destination files and cleans up staging links and the journal.

The same replacement helper fsyncs a project or recovery file's parent directory after rename when the platform allows it, and the next replacement removes a stale sibling temporary file left by an unclean shutdown. Power-loss durability is not claimed: a crash before a directory fsync returns can still show the previous journal or drop a new name, a disk that ignores flush can still lose bytes that sync reported, and a platform that refuses directory fsync can still drop a new name.

Relative image embedding observes the schema's 4,000,000-character image limit, a 32 MiB unique-image batch and a 64 MiB expanded-project limit. Images remain embedded in subsequent saves; source image files are unchanged. Network images retain their existing Open behavior but are refused by cross-folder portability.

Save As compares the confined paths of return links with the project entry. When only the capitalization differs, it checks file identity before redirecting a link to the renamed project. This preserves distinct levels on case-sensitive volumes and prevents copying a stale entry through a case alias. Exclusive dependency writes accept an existing alias only when its bytes match; differing contents are still refused. Distinct logical placements (including internal junction paths) remain intact. Windows destination entry names are conservatively reserved case-insensitively, even in a case-sensitive directory, to prevent a dependency occupying the project filename. Regression tests cover these cases and a conflicting file appearing after preflight; the Electron level smoke includes case-aliased return links and shared image/texture references. This follows [Node realpath behavior](https://nodejs.org/api/fs.html#fsrealpathsyncnativepath-options) while respecting [Windows per-directory case sensitivity](https://learn.microsoft.com/en-us/windows/wsl/case-sensitivity).

`test:recovery` kills a real isolated Node writer using the production `ProjectSession` and `atomicWrite`, then deserializes and restores in another process. Before rename, the previous save survives byte-for-byte. The complete new save survives immediately after rename and again after the parent-directory fsync attempt, including on platforms that refuse it. The latest completed recovery checkpoint survives all six kill points. A separate case kills during a partial write and checks that the next replacement removes the leftover temporary file. The same run interrupts a dependency copy before the first write, during staging, after linking a file, after flushing the commit record and around journal removal. It retries after a user restores or edits an asset and verifies that recovery preserves those bytes. A separate case restores the actual flushed journal after unlink to check that committed copies survive. `smoke:crash-relaunch` repeats the checkpoint in the built Electron app, kills that process, and relaunches into the same profile. Restore shows the unsaved timeline and leaves the project file byte-for-byte unchanged. Discard leaves both the project file and the recovery snapshot. The relaunch answers the production recovery dialog by its Restore and Cancel results; it does not click the operating-system window. This verifies process failure, not unplugging the drive or OS failure.

`smoke:levels` first relocates an owned linked project into a new folder, then exercises the real Electron preload and filesystem IPC with its copied mesh, binary, PNG texture/relative image and HDR files. It stages a new runtime, decodes the image and submits its frame to WebGL. Missing destinations preserve the current runtime. Unit tests additionally cover missing HDR, Stop during hydration and superseded transitions.

Verification on September 7: 2,165 Jest tests across 41 suites, five forced-crash cases, 22 release-tooling tests, typecheck, module headers, mutation preflight, build and all startup/file/lighting/3D/level/authoring Electron smokes passed. The full `ci` command stops at the existing history-based doc-drift gate: `FEATURE-AUDIT.md` and `PLANNED-FIXES.md` were stale after baseline `dac1ef9`. Both are corrected/re-read in this working tree, but their review must be committed before that gate can pass. Remaining gates were executed separately; no new commit, push or installer build is claimed for this follow-up.

### Measured baseline and priorities

Windows x64, Node 24.15.0, Electron 43.2.0 / Chromium 150, Intel Iris Xe through ANGLE D3D11. CPU and GPU runs are separate, warm, informational measurements; do not add their p95 values or interpret them as end-to-end frame rate. GPU runs used 20 valid timer samples per workload at 1280×800, with zero disjoint samples.

| Workload | CPU p95 | GPU p95 |
|---|---:|---:|
| Signal Garden: 36 stored / 81 resolved nodes | 1.120 ms geometry + display list | 2.076 ms |
| Relay stages, 68 nodes each | 0.119–0.218 ms geometry + display list | 1.536–2.312 ms |
| 500 instances / 2021 resolved nodes | 3.559 ms geometry | not measured |
| 1024×1024 raster encode / decode | 6.889 / 3.267 ms | not applicable |
| 100 animated mesh nodes | 1.239 ms frame construction | 1.851 ms fixed-pose drawing |
| Original glTF + binary disk reload | 1.399 ms | not applicable |

Next performance work should start with large/noisy raster operations and longer mixed authoring sessions, then larger textured/skinned scenes and cross-hardware budget calibration. These samples do not justify a renderer rewrite or a Rust migration. GPU skinning remains a future scaling option, not a demonstrated bottleneck in the tiny triangle benchmark. Keep AI, collaboration and the plugin ecosystem deferred.

API behavior was checked against [Node filesystem synchronization](https://nodejs.org/api/fs.html#filehandlesync), [Node process termination](https://nodejs.org/api/child_process.html#subprocesskillsignal) and the [Khronos WebGL timer-query specification](https://registry.khronos.org/webgl/extensions/EXT_disjoint_timer_query/). Timings that are unsupported, timed out or disjoint are reported as unavailable, not zero.

## Windows packaging verification — 2026-09-05

The initial `smoke:package` pass from the relocated D: workspace took 45.73 seconds, with process-local temporary storage and download caches on D:. After the follow-up hardening below, packaging passed again and produced `release/Canvas Fogworks Setup 0.0.5.exe` (100,453,429 bytes; September 5, 12:44 EDT build). Packaged startup and Open–Edit–Save both passed against the unpacked packaged executable; installation/uninstallation of the NSIS installer was not exercised.

The 202-entry application archive was inspected: its HTML, editor bundle, offline player bundle, Electron main and preload files matched the current build byte-for-byte. Local asset packs, legacy/reference source folders, test fixtures and application source were excluded.

September 5 installer SHA-256: `0A2641DD9A2E2E075399137390BA5CD97FA3F10662599A17E5F6E53BCCC8F50C`.

The September 7 branding build replaces the default Electron icon with the original editable `build/icon.svg` mark and updates the installer description to reflect both authoring tracks and 3D. The branded installer is 100,524,624 bytes; SHA-256: `DF609C8CE900FADDC325497DB46B11D2148EDF83A002EEB1AFD3D37F8CC636EE`. Archive validation and packaged startup/Open–Edit–Save pass. Its CompanyName field is blank and Authenticode status is `NotSigned`, as verified after packaging. The user explicitly chose to omit personal publisher information and keep the build unsigned; missing author metadata is intentional, not an outstanding request for credentials. This is not a signed/public-release certification or a guarantee of complete anonymity.

The full software-rendered Sandbox lifecycle was also rerun successfully against that exact branded installer: fresh install, both installed-app smokes, uninstall, synthetic-version upgrade, both upgraded-app smokes and final uninstall, with project/recovery bytes preserved. All seven generated icon representations were found in the packaged executable's resources.

Follow-up hardening makes archive inspection repeatable with `check:package`, wired into `smoke:package`. `test:package` exercises missing/stale bundles, forbidden application entries, package identity, corrupt archives and unpacked required files using actual ASAR fixtures. Startup/file smokes now isolate native recovery and Chromium storage in per-run temporary profiles. The normal application profile is unchanged. The checker uses the already-locked `@electron/asar` 3.4.1, now declared explicitly as a development dependency; no dependency versions were upgraded.

Follow-up verification: all 22 release-tooling tests, typecheck, module headers, doc drift, archive inspection and both packaged smokes passed. Separate smoke profiles were created under the D: temporary directory. The earlier full Jest run is separate evidence; the whole Jest suite was not rerun for this release-tooling-only pass.

A separate offline [installer lifecycle harness](INSTALLER-TESTING.md) passed the complete per-user sequence on 2026-09-07: fresh install, installed startup/Open–Edit–Save, uninstall, synthetic 0.0.4-to-0.0.5 upgrade, upgraded startup/Open–Edit–Save and final uninstall. Installed archive hashes matched; owned project and recovery bytes survived. Earlier Sandbox desktop crashes were isolated to virtual-GPU mode, so this test configuration explicitly uses software rendering. A Windows PowerShell exit-code reporting issue in the harness was reproduced and corrected before the passing run. The harness now also stages a legacy 0.0.4 project migration, assisted GUI per-user and per-machine installs, silent per-machine install/uninstall, and a separate host `validate:hardware-gpu` command. Those added phases have not been executed as a new Sandbox or hardware-GPU pass. Signing and personal publisher identification stay omitted under the user's current distribution preference. Broader recorded release evidence remains open in `RELEASE-001`.

On 2026-09-28 the repository gained `check:installer-evidence` and a staged `OPERATOR.txt` plan so a Windows host can record pass/fail artifacts for that extended guest and for a separate host hardware-GPU draw. The change was made where Windows Sandbox and a hardware GPU are unavailable. No new Sandbox `result.json` and no host `hardware-gpu.json` were produced. Exit 2 from the checker, with no files supplied, is the recorded state of that manual gate.

On 2026-10-02 the guest result writer was moved onto the staged Node binary so a finished Windows run emits the same JSON shape the checker scores, and the guest refuses `status: passed` unless that file already meets the guest half of the contract. Assisted clicks try UI Automation invoke or selection before a raw button message. Per-machine phases fail closed when the guest is not elevated. Named NVIDIA, AMD, and Intel adapter strings classify as hardware when they do not contain a software-renderer token. No Sandbox was launched and no `hardware-gpu.json` was recorded. Exit 2 with no files is still the open manual gate.

On 2026-10-05 the same gate was tightened where Windows Sandbox and a hardware GPU are unavailable. A guest field list whose status is `passed` is refused, and a previous passed file is removed, unless the bytes already meet the guest half, including `installerSha256` and smoke stdout that contains `smoke passed`. `validate:hardware-gpu` exits 0 only after `--out hardware-gpu.json` is re-read and meets the host half; a missing `--out` exits 1 and is not evidence. A certifying verdict the writer will not stand behind is not written. Operator instructions name DESKTOP-2SB8IKI and the two files that host must produce. No Sandbox was launched and no `result.json` or `hardware-gpu.json` was recorded. Exit 2 with no files remains the open manual gate. Virtual GPU stays disabled. Publisher metadata and signing stay omitted.

## Release budget calibration — SCALE-001

Recorded 2026-09-28. The prior host is the September 7 Windows x64 / Node 24.15.0 / Intel Iris Xe sample already in this document. The new host is Linux x64, Node 22.14.0, 4 vCPU Intel Xeon, 16 GiB, with `node --expose-gc`. CPU and GPU runs are separate. Do not add their p95 values or read them as an end-to-end frame rate.

Three workloads were added to the delivered CPU/GPU, 1024 raster, 500-instance, 100-mesh and disk-reload set:

- A mixed soak: 40 cycles of five discrete edits, a 1,000-node frame build, 25 relay steps and a 1024 decode, then further edits through the history ceiling and 30 edits after the first trim.
- A noisy 2048-square raster (16 MiB raw, 20 MiB packed). Runs do not collapse.
- Larger textured scenes: one 2048 raster plus eight unique 512 rasters (40 MiB of payload, frame-build p95), and 80 billboards carrying four texture ids (frame-build p95). GPU drawing of those scenes is below.

**Exact retention.** Each history revision stores the UTF-8 length of its canonical snapshot JSON and of its action payload. `retainedAccounting()` counts each distinct snapshot once. `stackBudgetEstimateBytes` is the UTF-16 estimate the trimmer compares with the 128 MiB ceiling. The pinned original is outside that ceiling and is added to `budgetEstimateBytes` only after trim detaches it. Process heap is not this ledger.

| 50 edits | Exact JSON retention | Trim estimate | Process heap delta | Snapshots |
| --- | ---: | ---: | ---: | ---: |
| 250 rectangles | 2.361 MiB | 4.712 MiB | 4.27 MiB | 51, not trimmed |
| 1,000 rectangles | 9.482 MiB | 18.955 MiB | 17.24 MiB | 51, not trimmed |

The September Windows heap deltas (4.32 MiB and 12.13 MiB) are process measurements, not this JSON ledger.

**Soak.** 373 edits in 3.547 s. Growth stayed proportional to new snapshots (`accountedGrowth`). Trim began at the ceiling and the tail held 344 revisions (`tailPlateaued`). Stack estimate at the end: 127.643 MiB, inside 128 MiB. With the detached original: 128.015 MiB. Exact JSON retention at that plateau: 64.042 MiB. Process heap: 134.84 MiB. Retention is bounded by the existing trim rule. That is not a leak and not a reason to replace snapshot history.

**Budget rule.** Interactive frame work still aims at 16.67 ms. Deserialize still aims at 100 ms. A frozen release budget is 1.5× the highest p95 in the frozen cohort, rounded up to 0.1 ms (`scripts/benchmark-budgets.js`). That cohort is the September 7 Windows sample and the 2026-09-28 Linux Xeon sample named in `FROZEN_CPU_HOSTS`. `benchmark:authoring` reports whether a later run exceeded that budget. It does not move the budget, and it does not fail CI. Single-host rows were not measured on Windows. Gameplay includes the small reference scene and the slowest Linux relay stage.

| Workload | Windows p95 | Linux p95 | Release budget | Over 16.67 ms on Linux |
| --- | ---: | ---: | ---: | --- |
| 250-rect frame | 3.430 | 0.977 | 5.2 ms | no |
| 1,000-rect frame | 6.247 | 2.087 | 9.4 ms | no |
| 250-rect deserialize | 3.934 | 1.487 | 6.0 ms |  |
| 1,000-rect deserialize | 11.818 | 3.481 | 17.8 ms |  |
| Signal Garden frame | 1.120 | 0.979 | 1.7 ms | no |
| Relay frame | 0.218 ceiling | 0.273 max | 0.5 ms | no |
| 500 instances, geometry | 3.559 | 4.441 | 6.7 ms | no |
| 100 animated meshes, frame | 1.239 | 2.581 | 3.9 ms | no |
| 100 gameplay steps | 3.651 | 4.401 relay max | 6.7 ms |  |
| 3,000 skinned vertices | 7.074 | 4.919 | 10.7 ms |  |
| 1024 raster encode | 6.889 | 4.766 | 10.4 ms |  |
| 1024 raster decode | 3.267 | 3.811 | 5.8 ms |  |
| Disk asset reload | 1.399 | 1.034 | 2.1 ms |  |
| Noisy 2048 encode |  | 464.389 | 696.6 ms |  |
| Noisy 2048 decode |  | 27.667 | 41.6 ms |  |
| Textured rasters, frame |  | 516.552 | 774.9 ms | yes |
| 80 textured billboards, frame |  | 0.358 | 0.6 ms | no |

Every delivered scene workload stays inside 16.67 ms on both hosts. The new over-goal cost is CPU work on large raster payloads: encoding a noisy 2048 surface, and building a render model that walks 40 MiB of encoded pixels. Billboards that only carry texture ids cost 0.358 ms, so the texture reference itself is not the frame cost. These samples do not justify a renderer rewrite or a Rust migration. A second physical GPU host is still required before any of these budgets become a CI gate.

GPU submission is not part of the CPU budgets above. Plain `npm run benchmark:gpu` on this host reports WebGL 1 unavailable and does not invent a zero time. Rerunning with `electron --ignore-gpu-blocklist --enable-unsafe-swiftshader` used ANGLE llvmpipe (Mesa, LLVM 20.1.2), Electron 43.2.0 / Chromium 150, 1280×800. Timer queries were available and no sample was disjoint. This is a software renderer, not a hardware GPU, and it is not folded into the release budgets. Hardware GPU budgets stay single-host, 1.5× the Iris Xe p95: Signal Garden 3.2 ms, relay 3.5 ms, 100 meshes 2.8 ms.

| Workload | Iris Xe GPU p95 | llvmpipe CPU submission p95 | llvmpipe GPU p95 | Samples |
| --- | ---: | ---: | ---: | ---: |
| Signal Garden | 2.076 | 4.9 | 20.442 | 20 |
| Relay stages | 1.536–2.312 | 2.1–2.6 | 2.424–4.144 | 20 |
| 100 animated meshes | 1.851 | 3.4 | 14.499 | 20 |
| Textured rasters |  | 1.4 | 10.93 | 8 |
| 80 textured billboards |  | 24.9 | 33.707 | 10 |

Cached raster draws are cheaper on this software GL than building the 40 MiB frame (516.552 ms CPU). The 80 billboards, which upload and sample real textures, are the slow software-GL case. Neither result is a hardware certification, and neither selects a new backend. That llvmpipe table stays prose. Relay was published as a range, so the run was not copied into a host-sample file and was not given a single invented relay p95.

**Adding a host sample.** Frozen CPU budgets stay the two hosts above. Frozen GPU budgets stay the Iris Xe p95 only: Signal Garden 3.2 ms, relay 3.5 ms, 100 meshes 2.8 ms. A file in `scripts/benchmark-host-samples/` is a later observation. It does not change those numbers, and `CI_GATE_ENABLED` stays false. `npm run ci` does not run these benchmarks.

On the machine to record:

1. Run `npm run benchmark:authoring` and save the JSON. That is a CPU sample (`rendererKind: "cpu"`), not a GPU certification.
2. Run `npm run benchmark:gpu` and save the JSON. Leave SwiftShader, llvmpipe, and `--enable-unsafe-swiftshader` off when the sample is meant to be hardware. A missing WebGL context is reported as unavailable and has no timings.
3. Store each report under a new id of lowercase letters, digits, dots, and hyphens. Reusing an id with the same body is a no-op. A different body is refused. Do not reuse a frozen cohort id.

```
node scripts/record-benchmark-sample.js authoring.json --id <host>-cpu --recorded YYYY-MM-DD --out scripts/benchmark-host-samples/<host>-cpu.json
node scripts/record-benchmark-sample.js gpu.json --id <host>-gpu --recorded YYYY-MM-DD --out scripts/benchmark-host-samples/<host>-gpu.json
```

The command uses the same software-renderer list as `validate:hardware-gpu`. llvmpipe, SwiftShader, softpipe, lavapipe, virgl, and the Microsoft Basic Render Driver are `software`. An empty or unrecognized renderer is `unknown` or `unavailable`. Those samples are stored with `excludedFromHardwareBudget: true`. `rendererKind: "hardware"` is accepted only when the renderer string itself classifies as hardware. The printed `previewBudgetMs` is the 1.5× figure that would result if a later edit admitted the sample. The command does not write that figure into `RELEASE_BUDGETS_MS` or `GPU_HARDWARE_BUDGETS_MS`. Exit status is 0 when the sample is over budget or software GL. Exit status is 1 when the JSON is invalid, the id is a frozen cohort id, or that id is already stored with different numbers.

Per-stage GPU names such as `relay-1.vde` are kept on `stageP95Ms`. The sample's `relay` value is the maximum of those stage GPU p95s, the same ceiling rule as the Iris Xe relay budget. CPU submission stays on `cpuSubmissionP95Ms` and is not compared with the GPU budgets.

Admitting a CPU sample means editing `FROZEN_CPU_HOSTS` and the CPU table in this section. Admitting a physical GPU sample follows the preview below. One added hardware GPU host still does not justify a CI gate or a renderer rewrite.

**Admitting a physical GPU sample.** A file under `scripts/benchmark-host-samples/` remains an observation. `node scripts/preview-hardware-admission.js` prints the source edit that would append one GPU sample and does not perform it. `CI_GATE_ENABLED` stays false.

1. Store the GPU report with the command above. On a physical GPU, leave SwiftShader, llvmpipe, and `--enable-unsafe-swiftshader` off.
2. Preview that file, or list the directory:

```
node scripts/preview-hardware-admission.js scripts/benchmark-host-samples/<host>-gpu.json
node scripts/preview-hardware-admission.js --summary
```

3. `readyForOperatorAttestation` is true only when the renderer string classifies as hardware and `pixel-workshop`, `relay`, and `animated-meshes-100` each have one finite p95. `relay` is the stored maximum stage p95. `proposedBudgetsMs` is the 1.5× preview for those three. Workloads outside them stay in `recordedOnly` and are observations, not new hardware budgets. `cohortEntry` stays empty until step 5.
4. CPU samples, unavailable WebGL, unrecognized renderers, and software GL stay blocked. The software list is the same one `validate:hardware-gpu` uses: llvmpipe, SwiftShader, softpipe, lavapipe, virgl, and the Microsoft Basic Render Driver. `--physical-gpu` does not reclassify them. Exit status is 0 for an ineligible sample, including software GL, so this command is not a CI failure. `npm run ci` does not run it. Exit status is 1 for invalid JSON, an unknown flag, or `--summary` combined with a sample.
5. A sample file cannot set `physicalGpu` or `admitsToHardwareBudget`. Pass `--physical-gpu` only when you know the machine is a physical GPU. The renderer string is not that attestation.
6. When `eligible` is true, append the printed `cohortEntry` to `FROZEN_GPU_HOSTS` and append each measured p95 to the matching array in `GPU_IRIS_XE_P95_MS`. `proposedBudgetsMs` is the 1.5× figure that edit would freeze. Update the GPU table in this section from those figures. Leave `CI_GATE_ENABLED` false. One added physical GPU host still does not justify a CI gate or a renderer rewrite.

The stored 2026-09-28 cloud samples are ineligible. `--summary` reports `readyForOperatorAttestation` 0 for that directory. The same report's `frozenGpuCohort.refileable` is 0: the September Iris Xe GPU p95 values are already `FROZEN_GPU_HOSTS`, and the unmasked renderer string was not retained, so that entry is not a host-sample file and cannot be admitted again.

**Cloud VM, 2026-09-28.** This environment is Linux x64, 4 vCPU Intel Xeon, 16014 MiB. It is not a physical GPU host. `benchmark:authoring` under Node 22.14.0 with `--expose-gc` is stored as `linux-x64-xeon-cloud-2026-09-28-cpu`. That file is a later measurement, not a second copy of the frozen Xeon cohort, and the frozen CPU table above was not edited. Rows over the frozen CPU budget were 100 animated meshes 17.282 ms (budget 3.9), 100 gameplay steps 7.427 ms (6.7), Signal Garden frame 1.739 ms (1.7), 1024 raster decode 7.897 ms (5.8), and 80 textured billboards 1.133 ms (0.6). The other CPU rows were inside the frozen budget.

Plain `benchmark:gpu` on Electron 43.2.0 / Chromium 150 (that process reports Node 24.18.0) found WebGL1 blocklisted. `linux-x64-xeon-cloud-2026-09-28-gpu-unavailable` has an empty timing map. Rerunning with `--ignore-gpu-blocklist --enable-unsafe-swiftshader` produced `ANGLE (Mesa, llvmpipe (LLVM 20.1.2 256 bits), OpenGL 4.5)`, stored as `linux-x64-xeon-cloud-2026-09-28-llvmpipe` with `rendererKind: "software"`. GPU p95 was Signal Garden 17.535 ms, relay ceiling 5.247 ms (stages 3.459 / 2.226 / 5.247), 100 meshes 11.341 ms, textured rasters 10.462 ms, and 80 billboards 30.429 ms. CPU submission for the 100 meshes was 267.1 ms. The mesh and billboard GPU p95s each omit one invalid timer sample. None of these figures were admitted. Hardware GPU budgets remain Signal Garden 3.2 ms, relay 3.5 ms, and 100 meshes 2.8 ms. `preview-hardware-admission.js --summary` reports these three files ineligible for a physical-GPU admission. This run does not add a physical GPU host, a CI gate, or a reason to rewrite the renderer.

**No second physical GPU sample, 2026-10-05.** The three files in `scripts/benchmark-host-samples/`, the September Iris Xe table in this section, and the git history of those numbers were checked for a physical GPU sample that was measured and not yet classified. None qualifies. The September GPU figures (Signal Garden 2.076 ms, relay ceiling 2.312 ms, 100 meshes 1.851 ms) are the frozen cohort, not a later host. The sentence "Intel Iris Xe through ANGLE D3D11" is the measurement note, not a retained `UNMASKED_RENDERER_WEBGL` string, and it was not written into a sample file. Passing that prose back through `preview-hardware-admission.js` with the frozen id is not eligible, because the id is already in the cohort. No WebGL numbers were invented, no frozen budget moved, and `CI_GATE_ENABLED` stays false. A later physical GPU host still has to be measured on that machine, stored with the renderer string the benchmark prints, and attested with `--physical-gpu` by someone who knows the machine. One added host still does not enable a CI gate.

## Initial local budgets

Informational targets: 16.67 ms geometry/display-list frame CPU, 100 ms deserialize, 128 MiB retained heap delta for 50 history edits. They are provisional, not release guarantees. Representative Windows x64 / Node 24.15.0 measurements from this implementation pass:

| Owned workload | Deserialize P95 | Frame-build P95 | Approximate history heap delta |
| --- | ---: | ---: | ---: |
| 250 rectangles (91.8 KiB) | 3.934 ms | 3.430 ms | 4.32 MiB |
| 1,000 rectangles (368.1 KiB) | 11.818 ms | 6.247 ms | 12.13 MiB |

100 gameplay steps: 3.651 ms P95. Sampling 3,000 CPU-skinned vertices: 7.074 ms P95. These exclude GPU presentation; the history delta includes other retained process allocations. Repeat under comparable idle conditions before treating changes as regressions.

## Implementation references

Behavior was checked against [Electron close handling](https://www.electronjs.org/docs/latest/api/browser-window), [dialogs](https://www.electronjs.org/docs/latest/api/dialog), [Node filesystem operations](https://nodejs.org/api/fs.html), the [glTF 2.0 specification](https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html), [Canvas PNG encoding](https://developer.mozilla.org/en-US/docs/Web/API/HTMLCanvasElement/toDataURL), [Web Audio decoding](https://developer.mozilla.org/en-US/docs/Web/API/BaseAudioContext/decodeAudioData), and [esbuild build contexts](https://esbuild.github.io/api/#build). Local tests and real Electron smokes are the evidence for this application's integration behavior.
