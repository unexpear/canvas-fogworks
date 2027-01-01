# 3D Foundation — adoption plan

Desktop auto reimport watches the model and its external buffers and images, as well
as HDR environments. A failed reload keeps the previous decoded data. Spawnable 3D
hierarchies require a spatial root and exclude cameras, lights and environments.

Use the [project library](PRODUCTION-WORK.md#project-library) to find models and HDR
environments, reload or relink their sources, and place linked 3D hierarchies. A plain
parent of 3D nodes receives an identity transform on capture so its offset moves the group.

<!-- describes: src/core/document, src/core/runtime, src/core/import, src/runtime, src/renderer, src/core/geometry/MeshCollision3D.ts, src/core/geometry/ConvexCollider3D.ts, src/core/geometry/ConvexDecomposition3D.ts, src/core/geometry/ConvexDecomposition3D.test.ts, src/core/geometry/BoneCollision3D.ts, src/core/geometry/BoneCollision3D.test.ts, src/app/Asset3DImportWorkflow.ts, src/app/ThreeDInspector.tsx, src/app/AssetImportPanel.tsx, src/app/MeshLodFields.tsx, src/electron/GameAssetCook.ts, src/electron/GamePackageExport.ts, src/electron/MeshCollisionExport.test.ts -->
<!-- Reviewed 2026-12-19. Project switches clear pending camera and gizmo drags. The bitmap cache applies to the 2D renderer. The 3D material and streaming paths are unchanged. -->
<!-- Reviewed 2026-12-19. Game provenance accepts prerelease app versions. Package format and 3D behavior are unchanged. -->
<!-- re-read 2026-10-20: schema 91 adds optional Spatial3D fog, particles and lightString. The renderer adds per-pixel clustered point lights, distance and height fog, CPU-evaluated billboard particles and generated light-string geometry with bulb lights. In-fog glow is fake additive sprites. Meshes, collision and import are unchanged. -->
<!-- re-read 2026-10-04: schema 90 stores the save-migration list on the document. World-partition cells stream declared payloads around a caller focus. Meshes, lighting, collision and import are unchanged. No clean-machine EXE pass or release signature is recorded. -->
<!-- re-read 2026-10-02: progress adoption does not change meshes, lighting, collision or import.
     The packaged 3D player plays embedded sound cues, draws screen-space text and can stream
     buffer/image/HDR chunks. Meshes, lighting, collision and import behavior are unchanged.
     A recorded clean-machine EXE pass remains open. -->
<!-- re-read 2026-09-28: runtime now stores named keyboard bindings for play. The packaged 3D
     player plays embedded sound cues and draws screen-space text. Meshes, lighting, collision
     and import behavior are unchanged. Clean-machine EXE certification remains open. -->

## Imported model and lighting units

[Import settings](PRODUCTION-WORK.md#set-import-settings) convert a model’s scale
and source up axis before scene transforms. Small models such as millimeter-scale
parts still need correctly rotated normals. The WebGL renderer factors out column
lengths before inverting the lighting transform, then restores relative inverse
scales. Singular transforms retain the fallback. HDR exposure scales decoded linear
samples before environment lighting.

## Generate collision for imported 3D models

Use a box for a crate or floor, a sphere for a ball and a convex hull for
a ramp or rock. Try **Automatic convex decomposition** for an archway,
stairs or a model made of separate pieces. Each placement can have its own
shape. Fitting leaves the mesh, pivot, child transforms, animation and other
placements intact.

### Fit a collider

1. Save the project. Under **Folders → Import**, choose **Find glTF/GLB models…**
   and pick a folder.
2. Set **Generate collision** to **Fit box**, **Fit sphere**, **Fit convex hull**,
   **Automatic convex decomposition** or **Per-bone boxes**, then select a model. One undo removes
   the whole import. Leave it **Off** (the default) for a purely visual model.
3. To fit an existing placement, select it in the **3D workspace**. Under
   **Mesh collision**, choose **Shape**, set **Padding** in local units and click
   **Generate collider**. A dashed mint outline in the viewport shows the
   selected collider while editing. The inspector shows its local center and
   size, radius, hull details, number of parts or bone settings.
4. Use **Refit collider** after changing the model, import scale or up axis.
   Enter the desired padding each time. Switching shape offers a replacement.
   **Remove** clears the shape. These edits support undo and redo.

The project stores the resulting shape, including any padding. Reloading the
source preserves that shape until you refit. If a reload fails, fix the source
and reload before fitting again. An invalid fit leaves an existing shape in
place. When fitting during import fails, choose **Off** to import the visual
model alone.

### Check the result in Play

A plain model with a fitted collider blocks moving bodies. Use **Runtime
entity → Body** to set **dynamic** for a moving actor or **static** for a
solid obstacle. Leave Body blank on a model with area events to let actors
enter it. Goal and deadly models use the shape as a trigger.

Boxes and hulls follow the placement and parent transforms. A sphere stays
round under uneven scaling, so the radius uses the largest absolute scale
at each level of the hierarchy. All centers follow rotation, translation
and signed scale.
Try the approach to an obstacle from several directions and check that
intended passages are still open.

### Fit boxes to a skeleton

Choose **Per-bone boxes** on a skinned glTF or GLB model. Select a **Bone**
under **Mesh collision** and adjust **Local center** and **Half size** in
joint-local units. Click **Apply bone box** before switching bones. Clear
**Enable box** for joints that need no contact, such as fingers. Keep at least
one box enabled. **Refit collider** replaces all these edits.

Each vertex used by a skinned triangle contributes to the joint with its
strongest weight. The fitter uses inverse bind matrices to enclose these
vertices in up to 128 joint-local boxes. Padding uses imported model units
along each rest-pose axis. Rigid attachments and morph targets do not
contribute to the fit. Inspect elbows and knees through a full animation
cycle since blended vertices can extend beyond a box.

Play samples the full skeleton at 60 Hz, including clip blends, regardless
of visual LOD. By default, enabled boxes act as one body or trigger. Test fast swings
for missed contacts between steps. More boxes increase the cost of contact
tests. If a joint is unavailable, renamed or collapsed, the affected box
uses its saved rest pose and the simulation reports a diagnostic. Refit
after changing the rig, especially when reordering unnamed joints.

### Ragdoll physics

1. Fit **Per-bone boxes** and enable **Ragdoll physics** on the placement.
   This starts physics immediately in Play, even on a stationary actor.
   **Refit collider** keeps actor settings and transfers joint settings
   when the glTF index and name still match. Check unnamed bones after
   changing a rig.
2. Set **Delay** (0–3,600 seconds) to let the animation run before the fall.
   The countdown starts at spawn. To trigger the fall on a hit, check
   **Wait for velocity command** and have the hit event set the actor's
   velocity. The first velocity command starts the countdown. Physics
   inherits the actor's velocity when the countdown ends.
3. Adjust **Gravity** (0–200 units/s² downward, default 9.81), **Damping**
   (0–20 per second, default 1) and **Joint limit** (0–180°, default 90°).
   A smaller angle keeps each joint closer to its orientation at activation.
4. Turn on **Self-collision** to stop limbs passing through the torso
   or each other. Directly linked boxes can still overlap at joints.
   Check the pose at activation. Shrink or offset overlapping boxes if
   they push the character apart as soon as the simulation starts.
5. Turn on **Dynamic body contacts** to let a falling character push a
   crate or be knocked aside by a moving player. Give the other actor
   a collider and set **Runtime entity → Body** to **dynamic**. To let
   two active ragdolls collide, enable this option on **both** placements.
6. Click **Apply ragdoll settings** and test in Play. Both contact
   options start off and work independently.

Each enabled box links to its nearest enabled ancestor. Disable a box to
skip that joint. The actor follows the first root. Active ragdolls use
the full skeleton at every distance. At full physics weight the skin and
collision boxes share the same joint transforms. Triangle LODs still apply. The solver checks static
solids and reports overlaps with goal and deadly triggers.
Each link and each ordinary dynamic body has unit mass. An impact can
turn a link. Ordinary bodies translate without rotating. For collisions
between actors, the higher restitution controls the bounce.

The solver takes up to eight substeps per tick and reports when it
limits speed. It considers up to 8,192 potential ragdoll contact pairs
per tick. If that limit appears in diagnostics, reduce the number of
active boxes or spread out crowded actors. Test thin walls and fast
throws. Respawn the player at a checkpoint or restart Play to reset
the simulation.

Saving with a waiting, delayed or active ragdoll in the current level
or a visited level uses progress format 7. It preserves the countdown,
joint poses, velocities and recovery progress. A level using drives,
blending or get-up also saves its simulation time. Large crowds can reach the 2 MiB save limit.
Check save compatibility before changing the rig, enabled boxes or joint
hierarchy in a shipped game.

#### Set limits for individual joints

Choose a **Bone** with an enabled parent. The inspector shows which
ancestor carries the joint. The relative pose at the instant physics
starts defines zero, including any animation played during **Delay**.

| Joint limits | Motion |
| --- | --- |
| **Use actor limit** | Keep the shared **Joint limit**. This is the default for existing projects. |
| **Hinge** | Rotate about the selected local X, Y or Z axis of the child bone. Set **Min twist** and **Max twist** on either side of zero. |
| **Swing and twist** | Also let the twist axis move inside a cone. **Swing** is the angle from the center of the cone to its edge. |
| **Locked** | Hold the relative orientation at activation. The pair can still tumble together. |

For an elbow, select the forearm, choose **Hinge** and try a range of
0° to 120° on its bend axis. If it bends backwards, try −120° to 0°.
Click **Apply joint settings** before switching bones. **Reset joint**
followed by **Apply joint settings** restores the shared angle and full
drive weight. A root has no parent joint. Disabling a box can change the
effective parent of its children.

#### Follow animation with active ragdolls

Enable **Active ragdoll** and click **Apply ragdoll settings**. Play a
clip and try a collision. Each motor turns a child toward the animated
orientation relative to its parent, within the joint limits. It follows
clip blends and targets the rest pose when no clip is playing. The root
remains free. Gravity and impacts can topple the character. The motors
provide no balance controller or root travel from animation.

| Setting | Default | Adjustment |
| --- | --- | --- |
| **Stiffness** | 100 s⁻² | Increase it for a quicker return toward the target. |
| **Drive damping** | 20 s⁻¹ | Increase it to reduce oscillation between linked bones. Actor **Damping** slows the entire rig. |
| **Max acceleration** | 80 rad/s² | Reduce the cap to let impacts move a limb farther before it recovers. |
| **Drive weight** | 1 | Select a bone and use **Apply joint settings**. Try 0.25 for a weak arm or 0 for a passive limb. The limits still apply. |

A missing rig leaves a simulated actor passive. A collapsed target skips
the affected motor for that tick. Check Play diagnostics for the actor
name. After eight solver passes, the runtime corrects remaining angular
errors from parent to child. It can take four more passes to reposition
boxes without changing those angles. Test long chains for brief gaps
between joint pivots under heavy impacts.

#### Blend physics and get back up

Under **Ragdoll blending**, start with **Blend in (s)** at 0.2 and
**Physics weight** at 1. On a hit, the skin eases from the live animation
to the simulated pose over 0.2 seconds. A weight of 0.5 keeps half the
animation in the visible pose. The actor still moves with the physical
root and all boxes keep colliding at full strength, even at weight 0.
**Drive weight** on a bone controls its motor separately.

1. Enable **Automatic get-up**. Set **Get up after (s)** to the duration
   of the fall and **Blend (s)** to the length of each transition. The
   defaults are 2 seconds and 0.25 seconds. Timing starts when physics
   takes over, after any activation delay.
2. Choose a **Get-up clip** from the imported model. Use an in-place clip
   that starts on the ground and finishes in the standing pose. Choose
   **Return to animation** for a single fade directly to the live pose.
3. If the rig faces along local +Z, select a second **Face-down clip**.
   The runtime chooses it when the first simulated root's +Z axis points
   down in world space at the start of recovery. Leave it unset for rigs
   with a different forward axis.
4. Click **Apply ragdoll settings** and test in Play. The runtime stops
   the fall, blends from the visible pose into the first frame, plays the
   whole clip once at its own speed, then fades the final frame into the
   ongoing animation. Collision follows the recovering pose. A new
   velocity command can trigger the next fall.

The timer does not wait for a landing or test for headroom. Choose a
delay that covers the fall and try the clip near walls and slopes. The
runtime adjusts the actor vertically to preserve the lowest box height
during recovery. There is no foot IK. A missing
alternate falls back to the primary clip. A missing primary falls back
to a direct transition. Check diagnostics and repair the clip binding
before exporting.

### What a fixed shape covers

The fit combines the full-detail triangles of all mesh instances in the
imported pose, including the glTF hierarchy and import settings. Unused
vertices are ignored. The center is the midpoint of the local bounds. A box
follows those bounds and a sphere reaches the farthest referenced vertex
from that center. Each box half-extent and sphere radius has a minimum of
0.01 local units before adding padding. For example, padding of 0.1 adds
0.2 to the full width of a box and 0.1 to a sphere's radius.

A convex hull follows the outer corners of the model. On a ramp, an actor
can move above the sloped surface through the empty part of its bounding box.
The solver uses the hull faces and edges to resolve contact. Padding moves
the supporting planes out in local units and limits sharp tips with the padded
coordinate bounds. Flat meshes receive a 0.02-unit thickness along the plane
normal before padding. A line or point cannot form a hull.

Each hull can have up to 26 faces and 48 vertices. The inspector reports
**Simplified convex hull** when the shape exceeds the fitting budget, has
over 16,384 distinct positions or needs a fallback for numerical precision.
The fit measures all referenced vertices against a bounded set of supporting
planes. This can leave extra space around curved surfaces. Check the outline
and try tight passages in Play.

A single hull covers the entire model, including gaps between pieces.
The shape stays fixed across animation poses,
[mesh LOD switches](#asset-cooking-for-games) and export optimizations. Fitting
accepts up to 8,192 instances and 4 million triangle indices in total,
counting each placement of a repeated primitive.

### Keep openings clear with several hulls

Choose **Convex decomposition** in the inspector to fit up to 8 hulls by
default. Set **Maximum hulls** from 1 to 16 and refit to change the budget.
The fitter separates disconnected surfaces, groups nearby pieces if they
outnumber the budget and cuts connected surfaces at recesses. The same
vertex and face limits apply to each hull. The decomposition input limit
is 65,536 triangles, including repeats.

Check the dashed outlines and walk through each opening in Play. Padding
expands each hull and can narrow a passage. Try less padding or raise the
budget if the inspector shows **At hull limit**. More hulls cost more to
simulate. The fit is approximate and can fill narrow recesses or enclosed
cavities. Use separate placements or blockout solids when an opening needs
a precise shape.

### Prefabs and compatibility

A fitted shape is part of the node's spatial data. Changing it on a prefab
instance creates a local override. Apply the edit to the prefab to share it,
or keep the override for just that instance. Rebuild the game and check save
compatibility when changing collision in a released level.

Schema 101 adds optional [blending and get-up settings](#blend-physics-and-get-back-up).
Schema 100 adds [joint limits and active ragdolls](DOCUMENT-SCHEMA.md#joint-limits-and-active-ragdolls-schema-100).
Schema 99 adds optional `selfCollision` and `dynamicContacts` booleans.
Earlier projects retain their original static contact behavior.
Schema 98 introduced optional ragdoll settings on `bones` colliders.
Schema 97 introduced `bones` colliders. Each box stores its glTF node index,
optional name, center, half-extents, rest transform and optional disabled
flag. Loading progress rebuilds the boxes from the saved pose or the
resumed level clock. Individual clip transitions remain transient.

Schema 96 introduced compound colliders. Each stores the fitted hulls around one
local center and the chosen hull budget. Schema 95 introduced single convex
hulls as local vertices and outward-facing polygons. The center and all hull
data stay together when merging prefab changes. Use a matching editor and
player for levels with hulls.

Schema 94 introduced an optional local `spatial3d.collider.center`. Shapes without
it retain the original pivot-centered behavior. Older builds may ignore the
offset during play or discard it on edit even if they accept the project.
Keep a backup and use a matching editor and exported player for offset shapes.

## Asset cooking for games

[Export presets](PRODUCTION-WORK.md#cook-assets-and-save-export-presets) apply a
size cap to supported PNG model textures and HDR environments. Color textures use
linear-light averaging with premultiplied alpha. Material data maps use independent
channels. The exporter preserves UV coordinates, authored transforms and runtime
import settings. It can repack disjoint glTF buffer views and narrow eligible indices to
16 bits, or 8 bits on Web and Linux. Overlapping views, sparse data, shared binaries
and unknown extensions restrict repacking. The cooked package still goes through
the player reader before publication.

**GPU texture formats** add a private `cfBC` chunk to an ordinary 8-bit color
PNG. The table shows the block data cost for a full 4×4 block and the device
support needed to use it.

| Format | Alpha | Bytes per block | WebGL support |
| --- | --- | --- | --- |
| BC1 (DXT1) | Opaque only | 8 | S3TC |
| BC3 (DXT5) | Transparency supported | 16 | S3TC |
| ETC1 | Opaque only | 8 | ETC1 or ETC2 RGB8 |

The exporter filters mip levels in linear light with alpha weighting. Both sides
must be powers of two from 4 to 4096 px after resizing. The PNG with its mip
chain must fit within 16 MiB. The cooker can omit levels to fit file, asset or
manifest budgets. Numeric maps and HDR stay on their existing paths. The renderer
checks checksums, sizes, device limits and format support. Unsupported formats
and failed compressed uploads fall back to the regular PNG.

**Triangle reduction** runs meshoptimizer during export. It locks open borders,
weights available normals, tangents, UVs and colors and applies a normalized error
limit of 0.01. Only indices change. Shared index accessors and unsupported
layouts are skipped. The per-primitive budget is 131,072 vertices
and 262,144 triangles, with four times those budgets per model. A target is a
percentage to keep. Boundaries and the error limit can prevent reaching it.

**Automatic mesh LODs** are optional. Enable `autoLod` in the cooking settings
to generate up to two smaller triangle sets for each eligible primitive. A
`meshRatio` of 100 keeps the original near geometry. Other ratios reduce the
near mesh first for static geometry. Skins and morph targets always keep full
detail up close. Each additional level shares the near mesh's vertex attributes,
locks its borders and targets a percentage of its triangle count. Presets that
enable automatic LODs without custom settings use these defaults.

| Estimated diameter in viewport pixels | Target triangle count | Normalized error limit |
| --- | --- | --- |
| Above 160 | Near mesh | As selected above |
| Above 64 through 160 | 50% of near | 0.02 |
| Up to 64 | 25% of near | 0.04 |

Open **Folders → Export → Preset settings**, choose a cooking target and enable
**Automatic mesh LODs**. Choose one or two lower detail levels. For each level,
set **Triangles (%)** to a whole percentage from 1 to 99, **Error** to a
normalized tolerance from 0 to 1, and **Pixels** to the largest projected
diameter for that level, a whole number from 1 to 16,384. A lower tolerance
preserves more detail and can prevent any reduction. A second level needs a
smaller percentage and diameter and the same or greater error tolerance.
**Reset LOD defaults** restores the table above. Turning off automatic LODs
clears the overrides from the draft.

The CLI reads the same settings from an exported preset. This example keeps
the original near mesh and requests a single level at 120 pixels or smaller.
Put this object in the preset's `cook` field.

```json
{
  "target": "linux",
  "optimize": true,
  "maxTextureSize": 2048,
  "autoLod": true,
  "lodLevels": [{ "ratio": 40, "error": 0.03, "pixels": 120 }]
}
```

The frame builder estimates the diameter of each instance's bounding sphere
using its transform, the camera projection and the viewport height. Orthographic
zoom affects the choice independently of distance. Color, shadows and picking
share the selected indices. A sphere touching the near plane keeps full detail.
Missing levels use the nearest available finer mesh.

The cooker appends standard glTF index accessors and stores their IDs in
`primitive.extras.canvasFogworksLods`. Custom diameters travel in the matching
`canvasFogworksLodPixels` array. Only levels with fewer triangles are stored.
If a strict first level prevents reduction, the next custom level can still
use its own diameter. Other glTF readers can draw the base primitive. A malformed
chain produces a diagnostic and leaves the base drawable. The cooker preserves
existing chains. To regenerate them with new settings, export the original source.
The extra indices count against file and package limits, including external
`.bin` files. The export summary reports generated levels and those dropped for
size. The original project and collision shapes stay unchanged.

### Animated mesh LODs

Enable **Automatic mesh LODs** or set **Mesh LODs → Custom** on a model to
include indexed glTF and GLB skins, morph targets or a combination of both.
The export summary counts animated levels within the mesh LOD total. Every
level shares the source joint influences, morph deltas and animation clips.
The engine samples the pose once before choosing a level. GPU skinning uses
bounds for each joint's influenced vertices, so unused joints cannot hold a
distant character at full detail. CPU skinning and morphs use the posed vertices.
Triangle levels alone keep the original rig. You can also reduce the number
of animated joints with [skeletal LODs](#skeletal-lods).

The cooker accounts for normalized weights by joint and for shape deltas,
including shapes that start at zero weight. It locks edges between disjoint
joint groups. When the simplifier's 32 scalar attribute channels fill up, it
protects vertices with extra shape deltas and locks weight transitions that
cannot fit. Highly deformable meshes can therefore yield fewer levels.
The animation limits still apply, including four influences per vertex,
128 joints per skin, eight morph targets and 100,000 deformed vertices per
model. The tolerance estimates deformation error. Check extreme poses in
the exported game and lower **Error** or **Pixels** if a switch is visible.

### Skeletal LODs

Open **Library → Assets → Import settings** on a skinned glTF or GLB model.
Under **Skeletal LODs** choose one or two lower detail levels and click
**Apply & reimport**. The defaults target 16 joints per skin at 160 pixels
and 8 joints at 64 pixels. **Full skeleton** disables joint reduction and is
the default for every model. These settings work in the editor and exported
games, including **Original assets**, with or without extra triangle levels.

**Target joints** accepts 1–128 and **Pixels** accepts 1–16,384. A second
level must decrease both values. Each placement uses the projected diameter
of the coarsest animated skeleton, including morph offsets, to choose one
level across all of its skinned primitives. Check the transition in Play
at the intended resolution. Increase the joint budget if a limb loses too
much motion or lower the pixel threshold to move the switch farther away.

The importer ranks branches by their total vertex influence and moves
weights to retained ancestors, merging repeated influences. It keeps
independent roots and incompatible bind transforms separate, so some
rigs can exceed their target. The player skips unneeded tracks, preserves
clip timing and blends, and can move a skin with 16 or fewer remaining
joints to the GPU. Larger palettes use CPU skinning. Morph targets still
run on the full vertex data. Per-bone collision samples the original rig
at every distance. The simplified visual pose can differ from those boxes.

#### Override individual bones

1. In a loaded model’s **Skeletal LODs**, choose the **Bone** by name and
   glTF node number. The menu includes weighted joints and ancestors that
   can receive their weights. The number distinguishes duplicate names.
2. Set **Motion** to **Keep joint** to preserve a hand, head or other
   important joint before the automatic ranking fills the budget. Use
   **Collapse to ancestor** to merge a joint’s weights into its nearest
   compatible retained ancestor, even when the target allows every joint.
   This preserves the source hierarchy and its animation tracks. A kept
   child still inherits motion through a collapsed parent.
3. Check the per-skin joint count, CPU or GPU path and where the selected
   bone’s weights go. **No slot** means the bone has no palette entry in
   that skin. Add up to 128 overrides per level. Each level starts from the
   original skeleton. Repeat a choice on both levels to keep it at both
   distances. Choose **Automatic** or click the override’s **×** to clear it.
4. Click **Apply & reimport**. This updates every placement and record
   sharing the source in one undoable edit. Preview the model at both
   distances, especially if protecting a joint pushed a skin over 16 slots.

A joint shared across skins can collapse on one and remain protected on
another. Roots and incompatible bind poses stay separate. An override whose
joint number or saved name no longer matches is ignored and flagged in
the panel. Review overrides after replacing a model or reordering unnamed
joints.

### Per-mesh LOD overrides

Open **Library → Assets**, expand a glTF or GLB model and choose **Import
settings**. Changes apply to every placement and asset record sharing this model
source in the current project. Use **Apply & reimport** to save them in one
undoable edit. The asset list shows the active overrides.

| Setting | Effect when cooking |
| --- | --- |
| **Near mesh** | Inherit the preset, keep full detail or aim for 75%, 50% or 25% of the original triangles. Skins and morph targets always keep full near detail. |
| **Mesh LODs → Use export preset** | Follow the preset's automatic generation setting and thresholds. |
| **Mesh LODs → Do not generate** | Skip additional LODs for this model. Existing levels in the source remain intact. |
| **Mesh LODs → Custom** | Request one or two levels with their own triangle, error and pixel targets, even if the preset has automatic generation off. |

For example, keep a close-up character at **Full detail** with **Do not
generate**, leave buildings on the preset and give distant trees a custom
25% level below 90 pixels. Each additional percentage uses the chosen near
mesh as its base. Geometry eligibility and size limits still apply.

The editor and CLI honor these settings when exporting with a Web, Windows
or Linux cooking target. **Original assets** bypasses cooking. The viewport
and collision fitter keep using the imported source. Test the exported game
at the intended screen size. The cook summary counts model overrides that
differ from the preset.

Linked levels with different settings for the same file can use separate
cooked models and binary buffers. Matching settings share the resulting files.
If several models in one level reference the same external buffer, the cooker
leaves its layout intact. Use separate buffers to allow independent reduction.
The exported levels omit these editor overrides. Only changes to the actual
game data affect the game ID.

## Lighting and effects in the editor

Select a spatial node in the 3D workspace. Enable **Scene fog** on one node and
choose linear, exponential or squared exponential falloff. The first fog in scene
order applies to the scene. Under **Particles**, choose snowfall, chimney smoke
or sparkles. Use signed velocity to change direction. Scrub the timeline or start
Play to see the effect at different times.

Enable **Light string** to hang bulbs along clip points in the node's local
coordinates. Enter at least two XYZ triples separated by semicolons. Adjust
spacing, sag, bulb style, range and intensity. [Save a copy](PRODUCTION-WORK.md#saving-and-sharing-a-project)
if you need the original to remain readable by a schema 90 editor.

The scene budget is 1,024 lights including string bulbs. Clustered lighting selects up
to 32 point lights per grid cell. The GPU fallback selects 16, eight or four lights
per draw. Particle limits are 4,096 per emitter and 16,384 per scene. For a rendered
example, run `npm run demo:christmas-house -- --out release/lighting-demo`.

## Decision

For the longer-term production-engine ambition beyond these bounded foundation slices, see
the [full engine development plan](ENGINE-ROADMAP.md). It preserves both authoring tracks and
defines future subsystem scope, dependencies and acceptance gates without changing the
historical delivery status below.

Canvas Fogworks remains one product for visual/pixel design and game authoring. Three-dimensional
authoring extends the existing document, Action, history, asset and editor contracts; it
does not embed a second editor or make the legacy Rust scene format authoritative.

The preserved Morphic/Hold engine is a reference implementation under
[`../legacy/morphic-engine`](../legacy/morphic-engine/README.md). Its strongest ideas can
graduate into Canvas Fogworks, but its Win32 shell, native editor, `.hsc`/`.hscene` formats and
renderers remain isolated until a measured Canvas Fogworks requirement justifies replacing a
specific subsystem.

## Ownership boundaries

| Concern | Authority | Rule |
|---|---|---|
| Authored project and scene data | Canvas Fogworks `ProjectDocument` | Persisted changes require schema migration, Actions and round-trip tests. |
| Editing and undo/redo | Canvas Fogworks Dispatcher | No 3D tool or native process mutates a document directly. |
| Computed authoring state | Canvas Fogworks geometry pipeline | 2D and 3D projections may differ, but both are pure derivations. |
| Running game state | Runtime world | Transient simulation never enters document history every frame. |
| Rendering | Backend-neutral frame description | Editor chrome and scene submission stay separate from backend implementation. |
| Native acceleration | Narrow optional boundary | Rust is introduced only for a profiled workload with a deterministic fallback or typed failure. |

## Model rules

Schema 77 adds shared clip controllers. The 3D runtime advances their movement/outcome conditions;
composed 2D visuals sample timeline tracks and sprite atlas crops. Schema 78 adds native glTF TRS
animation, bounded four-weight CPU skinning and two-pose blending, detailed in [ANIMATION.md](ANIMATION.md).
Simulation and queries reject distant pairs before testing exact contacts. Nested solid
parts still use their full world transforms. With `gravity3d` or `restitution3d`, the solver
resolves penetration and stops after a pass with no corrections. Without either field,
axis-by-axis movement also takes smaller steps near static colliders to reduce tunneling.
When a move would need more than 64 substeps, the runtime limits movement and reports it.
[Ragdolls](#ragdoll-physics) support joints, rotation and two-way impacts.
Impulse exchange between two ordinary dynamic bodies, general-purpose joints
and a production character controller remain open. See [Production workflows](PRODUCTION-WORK.md).

1. Keep `Transform2D` and `Transform3D` distinct. A 2D field must not acquire
   a new meaning merely because a 3D viewport exists.
2. Do not overload the current deformation `Node.mesh` with imported triangle meshes.
   A 3D renderable references a stable asset id and carries material bindings explicitly.
3. Authoring entities use stable ids. Runtime ECS handles are transient projections and
   never become persisted identity.
4. Cameras, lights, colliders, bodies and renderables are typed components rather than
   conventions in `userData`.
5. Asset source paths are metadata, not identity. Imports produce stable asset records;
   recompilation and relocation preserve references.
6. Every backend advertises capabilities. An unsupported feature is visible and typed,
   never silently rendered as a different feature.
7. A scene saved by the previous release must either preserve its meaning or migrate
   explicitly under the existing schema freeze rule.

## What to reuse from the first engine

Promote the behavior, tests and invariants before considering a direct code port:

| Legacy subsystem | Canvas Fogworks use |
|---|---|
| Compiled-asset envelope | Version, kind, declared lengths, checksum and corruption tests for derived assets. |
| Reload generations | Last-generation-wins asset compilation with stale-result rejection. |
| Reload equivalence harness | Assert hot-reloaded output equals a clean import/load. |
| Determinism recorder | Reproducible runtime input streams and per-step state digests. |
| Backend capability table | Honest 2D/3D feature availability in UI and tests. |
| Editor scene session | Preserve authored identity while rebuilding or patching transient runtime state. |

Do not port the raw Win32 layer, native editor UI, hand-written OpenGL/Vulkan FFI,
software renderer, or duplicate browser scene codec. Canvas Fogworks already owns those boundaries
in a form compatible with its product.

## Delivery sequence

### 3D-0 — contracts and fixtures

**Delivered in schema 74.** The contracts live in `src/core/document/Spatial3D.ts`, their
write paths in `SetSpatial3DAction.ts` and `SetAssets3DAction.ts`, and the owned fixture in
`src/core/tests/fixtures/triangle.gltf`.

- Specify `Transform3D`, camera, light, renderable, material and collider components.
- Specify stable mesh/texture/material asset records and migration behavior.
- Add tiny owned glTF fixtures covering hierarchy, normals, UVs and materials.
- Add document round-trip, Action undo/redo and malformed-input tests before UI work.

### 3D-1 — viewport proof

**Delivered.** The backend-neutral frame, perspective/orthographic projection, camera-view
inversion, hierarchy composition and deterministic reference pixel capture live in
`src/renderer/Scene3D.ts`. `src/renderer/emitWebGL3D.ts` draws indexed triangles with a depth
buffer and maintains an RGBA8/depth framebuffer for object-id picking. The live 3D workspace
loads confined glTF/GLB imports, commits the asset, model and first camera as one undoable
transaction, renders through WebGL and selects nodes through GPU object-id picking. Unit tests pin
camera scaling, hierarchy, front-face winding, depth winner and pick-id encoding; `smoke:3d`
verifies indexed depth rendering and synchronous readback in Electron's real GPU path.

The CPU reference applies the same four joint influences to GPU-skinned positions,
ignores edge-on triangles and rejects fragments outside the depth range. It still
skips triangles crossing the eye plane. Directional shadow fitting reuses local
position sums for repeated primitives and finds the radius and light-space bounds
in one pass. Planes and billboards share a quad within a frame.

- Render one indexed mesh through the existing GPU backend.
- Add perspective and orthographic cameras, depth buffering and object-id picking.
- Keep selection, hierarchy, inspector and history on existing Canvas Fogworks interfaces.
- Establish pixel captures for camera, depth, winding and lighting correctness.

### 3D-2 — authored scene

**Delivered.** Persisted project-relative mesh sources now rehydrate through confined IPC when a
project is reopened. Missing files are reported per asset without preventing other meshes from
loading, and the Open–Edit–Save Electron smoke waits until a restored mesh reaches the GPU draw
list. Decoded mesh data remains transient and is never serialized into the document. Selected 3D
nodes now expose fixed-screen X/Y/Z translation handles in world or local space; camera-parallel
axes receive a deterministic diagonal handle until orbit controls land. Dragging writes through
`SetSpatial3DAction`, coalesces into undo history, and the Electron smoke verifies serialization.
Color-coded rotation rings compose normalized quaternions in local or world space. Scale handles
operate on local axes and clamp the drag factor above zero, preserving schema validity throughout
the gesture. The live smoke performs and verifies translate, rotate and scale edits.

- Transform gizmos are delivered: translate and rotate support local/world modes; scale is local.
- Import glTF into stable assets and scene entities without flattening hierarchy.
- Material assignment, authored directional/point lights, orbit/pan/dolly camera controls,
  metallic-roughness PBR, base-color/metallic-roughness/normal/emissive texture sampling, two UV
  sets, sampler state, `KHR_texture_transform`, OPAQUE/MASK/BLEND rendering, and authored Radiance
  HDR equirectangular environments are delivered. HDR pixels and their diffuse/GGX prefilters
  remain transient; persisted scene state contains only a texture asset id, project-relative
  source, intensity and rotation.
- Schema 76 explicitly composes a 2D node as a transform-following plane or camera-facing
  billboard with authored pixels-per-unit and lit/unlit behavior.

### 3D-3 — runtime projection

**Baseline delivered.** `core/runtime/World3D.ts` projects authored transforms and box/sphere
colliders into transient bodies, advances them through a bounded 60 Hz accumulator, exposes stable
collision queries, follows the controlled body with the runtime camera, and stamps transforms only
onto a derived render document. Restart, typed-anchor respawn, goal transitions and stable replay
digests have unit coverage and are wired into 3D play mode. Rotated-box SAT and sphere contacts,
bounded CPU skinning and opt-in gravity/restitution are delivered. Destination level meshes,
material textures and HDR environments now stage before runtime publication; failed or late loads
cannot replace the current runtime. Authoring asset libraries remain independent. A pluggable
physics backend, general rigid-body dynamics and production character control remain later fidelity work.

In editor Play and the [standalone player](STANDALONE-PLAYER.md#controls-and-lifecycle),
the left stick and on-screen stick drive movement on X/Z. Both produce digital directions.
Use the gamepad bumpers or the on-screen **Up** and **Down** buttons for height.

Read-only level and asset hydration now lives in `src/runtime`, independent of editor Actions,
with compatibility exports preserving existing editor callers. The subsequent standalone-player
work adds a bounded package export, event/render host, unsigned Windows unpacked executable,
embedded sound cues and screen-space text over the 3D view. Buffer, image and HDR chunks can stream
on demand, and `check:player-exe-evidence` scores a clean-machine record without launching or
signing the EXE. A recorded clean-machine pass remains open. See [Shared player runtime](PLAYER-RUNTIME.md) and
[Standalone player](STANDALONE-PLAYER.md).

### 3D-4 — production renderer

**Baseline delivered.** The renderer releases programs, buffers, framebuffers and textures
on disposal and disables vertex arrays before deleting their buffers. A canvas allows 32
pending image decodes and uploads combined. Two uploads per frame free slots for deferred
images. Source invalidation cancels stale work. After context loss the latest frame can
rebuild resources unless disposal or a newer frame supersedes it. Directional shadows
scan vertex data for bounds without passing all vertices as function arguments.
Capability reporting exposes float
texture/filtering, index and texture-size support. Source invalidation and clean renderer reload
cover texture/material/shader hot reload; meshes are streamed from the current transient frame and
therefore have clean-load equivalence without a second GPU cache. `smoke:3d` compiles the production
IBL and shadow shaders and exercises recovery/reload in Electron Chromium.
- Profile first; move a workload into Rust only when the result pays for packaging,
  IPC/ABI, debugging and cross-platform complexity.

The authored-HDR path now performs deterministic offline cosine-weighted diffuse convolution and
GGX roughness prefiltering. WebGL 1's guaranteed eight fragment texture units are budgeted as four
material maps, diffuse irradiance, two specular endpoints and one shadow map; roughness interpolates
between the specular endpoints. Unsupported float textures retain the neutral analytic fallback.

## Original implementation gate (completed)

The `3D-0` contract slice established a schema, a minimal fixture, a reversible Action and
round-trip tests without merging the legacy renderer. Continue using those boundaries for later
renderer/runtime work. Current limits and measured priorities are in [PRODUCTION-WORK.md](PRODUCTION-WORK.md).
