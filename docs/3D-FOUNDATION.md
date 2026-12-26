# 3D Foundation — adoption plan

Desktop auto reimport watches the model and its external buffers and images, as well
as HDR environments. A failed reload keeps the previous decoded data. Spawnable 3D
hierarchies require a spatial root and exclude cameras, lights and environments.

Use the [project library](PRODUCTION-WORK.md#project-library) to find models and HDR
environments, reload or relink their sources, and place linked 3D hierarchies. A plain
parent of 3D nodes receives an identity transform on capture so its offset moves the group.

<!-- describes: src/core/document, src/core/runtime, src/core/import, src/runtime, src/renderer -->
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

## Asset cooking for games

[Export presets](PRODUCTION-WORK.md#cook-assets-and-save-export-presets) apply a
size cap to supported PNG model textures and HDR environments. Color textures use
linear-light averaging with premultiplied alpha. Material data maps use independent
channels. The exporter preserves UV coordinates, authored transforms and import
settings. It can repack disjoint glTF buffer views and narrow eligible indices to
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
limit of 0.01. Only indices change. Deforming primitives, shared index accessors
and unsupported layouts are skipped. The per-primitive budget is 131,072 vertices
and 262,144 triangles, with four times those budgets per model. A target is a
percentage to keep. Boundaries and the error limit can prevent reaching it.

**Automatic mesh LODs** are optional. Enable `autoLod` in the cooking settings
to generate up to two smaller triangle sets for each eligible primitive. A
`meshRatio` of 100 keeps the original near geometry. Other ratios reduce the
near mesh first. Each additional level shares the near mesh's vertex attributes,
locks its borders and targets a percentage of its triangle count.

| Estimated diameter in viewport pixels | Target triangle count | Normalized error limit |
| --- | --- | --- |
| Above 160 | Near mesh | As selected above |
| Above 64 through 160 | 50% of near | 0.02 |
| Up to 64 | 25% of near | 0.04 |

The frame builder estimates the diameter of each instance's bounding sphere
using its transform, the camera projection and the viewport height. Orthographic
zoom affects the choice independently of distance. Color, shadows and picking
share the selected indices. A sphere touching the near plane keeps full detail.
Missing levels use the nearest available finer mesh.

The cooker appends standard glTF index accessors and stores their IDs in
`primitive.extras.canvasFogworksLods`. Other glTF readers can draw the base
primitive. A malformed chain produces a diagnostic and leaves the base drawable.
The extra indices count against file and package limits, including external
`.bin` files. The export summary reports generated levels and those dropped for
size. The original project and collision shapes stay unchanged.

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
Dynamic-body impulses, joints, angular dynamics and a production character controller
remain open. See [Production workflows](PRODUCTION-WORK.md).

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
physics backend, dynamic-body impulses and production character control remain later fidelity work.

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
