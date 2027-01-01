# Animation workflow

A nested prefab keeps its placement inside the enclosing definition. Updating its
animation through the Library propagates to enclosing definitions while preserving
locally overridden tracks. Spawned roots carry the placed copy’s animation data.

[Prefab placement](PRODUCTION-WORK.md#build-a-linked-prefab) offsets absolute X and Y
positions on the 2D root, its states, keyframes and channels. Relative motion handles
retain their shape. A local change to a keyframe list overrides that list as a unit.

[Automatic mesh LODs](3D-FOUNDATION.md#asset-cooking-for-games) reuse vertex
attributes across levels. [Skins and morph targets](3D-FOUNDATION.md#animated-mesh-lods)
retain full near detail. Distance levels reduce triangles. For characters that also need
less joint animation, set **Library → Assets → Import settings → Skeletal LODs**.
Schema 98 lets you [override individual bones](3D-FOUNDATION.md#override-individual-bones)
at each distance. Choose **Keep joint** for a hand that needs to grip a prop
or **Collapse to ancestor** for fingers that can move with it.
Preview silhouettes at joint bends and expression extremes when adjusting [custom model thresholds](3D-FOUNDATION.md#per-mesh-lod-overrides).
[Fitted boxes, spheres and single or compound hulls](3D-FOUNDATION.md#generate-collision-for-imported-3d-models)
follow placement transforms. Their shapes stay fixed in the imported pose
throughout a clip. For a moving hit area, choose **Per-bone boxes** on a
skinned model. These boxes follow the full joint animation and stay rigid
through morphs. Scrub extreme poses and test the fit in Play.
[Ragdoll physics](3D-FOUNDATION.md#ragdoll-physics) takes over from the current
pose. Simulated ragdolls use the full skeleton at all distances.
[Active ragdoll motors](3D-FOUNDATION.md#follow-animation-with-active-ragdolls)
follow blended joint rotations while the actor responds to contacts.
After changing a clip, repeat the [save check](GAMEPLAY-FOUNDATIONS.md#checking-save-compatibility)
against the edited revision before shipping it.

<!-- describes: src/core/document/AnimationController.ts, src/core/runtime/AnimationPlayback.ts, src/core/runtime/AnimationWorld.ts, src/core/import/Aseprite.ts, src/core/actions/asepriteImport.ts, src/app/ImportPlacement.ts, src/app/AnimationPanel.tsx, src/app/TimelineTransport.tsx, src/app/App.tsx -->
<!-- re-read 2026-10-20: inspector extraction and the 3D effects panel do not change animation authoring. -->
<!-- re-read 2026-10-04: the inspector shows the document save-migration editor. Animation authoring is unchanged. -->
<!-- re-read 2026-10-02: Play, scrub, key, hold and onion skin are TimelineTransport.tsx.
     App.tsx still owns the preview clock, keyframe actions, one-shot restart and clip selection.
     Clip authoring stays in AnimationPanel. Runtime sampling is unchanged. -->

Delivered in schema 77: named timeline clips, preview and per-node runtime controllers,
shared by 2D editing and animated 2D planes/billboards in the 3D workspace.

## Try an exercise

Choose an exercise to open it in **Animate** as a new, unsaved project. If your current
project has edits, cancel the discard prompt to keep working on it. While a save is in
progress, the editor keeps that project open. Each exercise gets its own recovery
snapshot with no file path. The first desktop **Save** opens **Save As**.

## Author and preview

1. Enable Timeline or import an Aseprite file. On import, the editor selects the
   new node and turns valid tags into clips.
2. Expand **Animation clips and states** above the timeline. Choose a clip or create one
   with a name, inclusive From/To frames and Loop setting.
3. Use timeline Play to preview the chosen range. Scrubbing pauses preview. A one-shot
   holds the final frame for one frame duration before stopping. Play restarts a finished shot.
4. Select the character/root node and click **Add controller** with a clip selected.
5. Add named states, assign clips and playback speeds, and select the initial state.
6. Add From/To/Condition transitions. Move higher-priority rules up. Choose another node
   as Driver when the art is separate from the physics body. Runtime Play shows active states
   and frames in the status bar.

To test a moving/idle transition, start runtime Play and move the controlled body
with the [keyboard, gamepad or touch controls](GAMEPLAY-FOUNDATIONS.md#named-input-actions).
Watch its velocity. Pushing against a wall can leave the driver idle even while you hold a direction.

Controller and clip edits are undoable and saved. Preview selection and running clocks are not.
Timeline removal is disabled while named clips still depend on it; remove those clips first.
The panel refuses deletion/renaming of a clip still used by a controller. Imported or manually
edited missing clip/driver references remain loadable and are reported for repair.

## Aseprite imports

The editor places one animated image at the center of the current view, using the file's
original canvas dimensions. Tags outside the file's timeline are skipped with a console
warning. If a clip named `Walk` already exists, the editor names the new clip `Walk (2)`
and increments the number until the name is unique.

The importer derives a single frame rate from the shortest positive frame duration,
so variable frame durations can change. If the project already has a timeline, it keeps
its frame rate, clips, tracks and controller references. The editor rejects the import
if the converted timing requires fractional project frames. One undo removes the image
and restores the previous timeline and clips.

Switching projects while an Aseprite or image sequence import is pending discards
the result. Reopening the same file also starts a new editing session.

## Runtime contract

Controllers drive the authored node and its descendants; a descendant with its own controller
owns a separate playback scope. A state entry starts at its clip's first frame. Frames advance
at timeline fps × state speed using simulation time, independent of display refresh rate.
First matching outgoing transition wins; at most one transition occurs per step. A self-transition
restarts the clip. `finished` means the complete inclusive duration of a non-looping clip elapsed;
looping clips never fire it. A transition may set `fade` in seconds. While that fade runs, the outgoing
clip keeps advancing, the incoming clip starts at its first frame, and the displayed pose blends
from one to the other. Another rule waits until the fade finishes. Absent `fade` still switches
immediately.

2D supports moving/idle (horizontal velocity), grounded/airborne, rising/falling, enter/leave,
contact/separate, bump and won/lost. Events belong to the selected driver. The shell adapts
settled simulation facts after gameplay commands on every fixed step. 3D currently supports
moving/idle (3D speed), won/lost and clip completion; it does not infer 2D ground/contact events.
Restart, respawn and level changes create fresh players. The existing stopped/finished-world
behavior freezes simulation time and therefore freezes animations too.

Native 3D level changes now stage destination mesh/motion/material/environment libraries before
adopting the new runtime document. Stop or a superseding request invalidates pending hydration;
the author's mesh library, document history and Save path are not replaced by playback assets.

Unconfigured nodes keep their previous animation behavior, including distance-driven poses.
Configured node playheads take priority on the derived render document. Physics continues to
read authored geometry, never animated render geometry. Missing target clips cannot be entered;
a missing active clip is inert until repaired. Runtime edits to controller/clip/timeline definitions
reset the affected clock. Each component instance of a mastered controller keeps its own clock,
keyed by the expanded copy, so two placements can be in different states at the same time. The
instance node's body supplies movement and event signals when the controller does not name another
stored driver.

## 3D boundary and next work

For glTF or GLB, [import settings](PRODUCTION-WORK.md#set-import-settings) apply the
same scale and axis conversion to the model and its sampled poses. To use only the
bind pose, clear clip assignments on all users of that source, including prefab
definitions. Then turn off **Import animations** and apply the change in the Library.

Composed 2D visuals now sample timeline tracks and image source rectangles in the 3D renderer.
Sprite atlas crops share one uploaded texture and preserve nearest-neighbor filtering when authored.
Schema 78 additionally imports native glTF TRS tracks and four-influence skins. Choose a clip in the 3D inspector, Run to play or scrub an enabled timeline to preview. STEP, LINEAR and CUBICSPLINE sampling and two-clip pose blending are supported. CPU skinning is bounded to 100,000 vertices and 128 joints per skin. Morph weights (at most 8 targets) are applied before skinning. Skins of at most 16 joints upload a palette and deform in the vertex shader; larger skins stay on the CPU path, which is the reference for the same formula. A 3D `fade` crossfades from the previous clip when the selected clip changes during a run. This is not a complete character-animation system.

Within one frame, placements of the same mesh asset with matching playback settings
reuse one sampled pose. Different clips, speeds and blends stay independent. The renderer
recalculates poses on the next frame and applies each placement's transform separately.
Restart and level changes clear held movement, so a repeating key cannot restart a walk
cycle until the player presses it again.

The implementation follows the existing inclusive `Clips.ts` contract. Transition condition/at-end
behavior was checked against [Godot's animation state machine documentation](https://docs.godotengine.org/en/stable/tutorials/animation/animation_tree.html);
preview timer lifetime against [React's Effect contract](https://react.dev/reference/react/useEffect);
texture upload orientation against the [Khronos WebGL specification](https://registry.khronos.org/webgl/specs/1.0/).
