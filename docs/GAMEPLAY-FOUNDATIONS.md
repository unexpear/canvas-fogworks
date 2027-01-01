# Reusable gameplay foundations

Schema 80 follow-up (2026-09-16): [Behavior graphs](BEHAVIOR-GRAPHS.md) now author event/condition/
action paths through the same 2D/3D commands. Schema 81 adds delays/repeats, reusable graph assets
and debugging; general behavior lifecycle remains open. Player-progress v2 retains pending graph
continuations and accepts v1 saves without them.

<!-- describes: src/core/document/Gameplay.ts, src/core/runtime/InputActions.ts, src/core/runtime/InputKeyboard.ts, src/core/runtime/InputSettings.ts, src/core/runtime/InputSettingsView.ts, src/core/runtime/InputDevices.ts, src/core/runtime/InputGamepad.ts, src/core/runtime/InputTouch.ts, src/core/runtime/InputDeviceView.ts, src/app/InputSettingsHost.tsx, src/core/export/PlayerStyles.ts, src/core/runtime/Interaction.ts, src/core/runtime/GameplaySession.ts, src/core/runtime/Gameplay3D.ts, src/core/runtime/World3D.ts, src/runtime/PlayerProgress.ts, src/runtime/CampaignProgress.ts, src/runtime/PlayerSession3D.ts, src/runtime/SaveMigration.ts, src/electron/SaveCompatibility.ts, src/player3d, src/player, src/app/GameplayPanel.tsx -->
<!-- re-read 2026-10-04: schema 90 stores the migration list on the document. Player-progress formats are unchanged. Full prefabs remain open. -->
<!-- re-read 2026-10-02: explicit save-build maps and progress-writer kill checks are described above. Schema 89 and progress v1–v6 records are unchanged. -->

Implemented 2026-09-12 as the first bounded Q06 slice. These features serve both 2D and 3D;
they do not replace the physics solver or constitute a general scripting/component framework.
App version remains 0.0.5. Document schema **79** adds optional `interact` events, interaction
`range`, template `spawn` and `checkpoint` actions. Migration 78→79 does not inject rules or
change existing entity values. Older readers reject new schema files instead of misreading them.

## Author and try it

In 2D, hiding or despawning a group also removes its descendants from active play.
Its platforms stop supporting bodies and its sensors stop triggering rules. Hidden
templates remain available for spawning. During a slow frame, simulation stops at
a result, level transition or debugger pause. The 3D player emits the last step’s
sound cues once and drops unused catch-up time when stopped.

The existing Entity gameplay panel now exposes:

- **interact** events: press F near the nearest eligible target in editor Play or either player.
  Range defaults to 96 document units in 2D or 2 world units in 3D; set it per rule when needed.
  Equal-distance targets use stable node-ID order. Hidden/despawned targets do not interact.
- **Spawn** copies the selected hierarchy at the rule’s self or other target. The level
  budget is 256 spawned nodes per run. Parent-first IDs are deterministic. An incomplete
  or over-budget tree is refused as a unit. Hidden roots activate on spawn. Hidden
  children remain inactive. The [Library](PRODUCTION-WORK.md#spawn-a-hierarchy-in-play)
  can place a hidden template. In 2D, use translation-only parents without layout
  containers or grids and at most 64 ancestors. Dynamic bodies simulate in world space.
  In 3D, use a spatial root and omit cameras, lights and environments. Motion is local
  to the parent, with contact positions resolved in world coordinates.
- **despawn**: removes a runtime actor without changing the project. The active 3D camera is
  protected; a despawned 3D subtree loses its runtime bodies and presentation.
- **checkpoint**: records the controlled player's position. Respawn returns there, clears motion
  and terminal/transition state, and keeps that level's counters, spawns and removals. Existing
  authored respawn anchors remain the fallback when no checkpoint has been set.

The [original demo](../reference-projects/gameplay-foundation.vde) uses the existing owned
`triangle.gltf` and `triangle.bin` beside it. Open it, enter 3D Play, press F near the second
triangle to spawn a collectible and set a checkpoint, then move into the collectible to despawn
it and increment its counter. Export it to use the dedicated progress controls. The hidden template
remains editable in the project. This is a technical example, not a completed game.

3D executes start, contact, enter, leave and separate rules, including win/lose, counters,
despawn and X/Y velocity commands. Interaction needs neither a collider nor line of sight.
Range checks and root spawns use the current world position, including translation,
rotation and scale inherited from a moving parent. Both runtimes play embedded sound cues
through [shared audio](PLAYER-RUNTIME.md).

### Make a 3D pickup or checkpoint

1. Add a collider to the object and choose **Collectible** or **Checkpoint** in Logic.
2. In **Metadata**, leave **Body** blank. An enabled **On enter** or **On leave** event
   gives this collider a nonblocking sensor. This also works with shared graphs and
   gameplay rules. Choose **static** to keep an ordinary wall solid.
3. Start outside the sensor and walk into it with a dynamic player that has a collider.
   Collectible adds one point and removes the object. Checkpoint stores the player's
   position for Respawn.

3D Logic detects overlaps in world space. **On contact** and **On enter** each run once
when the two colliders first overlap. **On separate** and **On leave** run once when
the overlap ends. Walking back in starts a new pair of events. For compatibility, a
3D `contact` rule in the older gameplay panel still runs on every overlapping step.
See [behavior graphs](BEHAVIOR-GRAPHS.md) for spawn and update events.

Fast 3D boxes, spheres and [single or compound hulls](3D-FOUNDATION.md#generate-collision-for-imported-3d-models)
use smaller steps near static obstacles, even without gravity. A hull follows
its body's transform and keeps the same shape across visual LOD changes.
**Per-bone boxes** follow the full skeleton even with [per-bone LOD overrides](3D-FOUNDATION.md#override-individual-bones).
By default the boxes share one response. Disable a box to exclude it from
contacts and triggers. Ordinary movement allows up to 64 substeps per tick.

For a fall on impact, enable [Ragdoll physics](3D-FOUNDATION.md#ragdoll-physics)
and **Wait for velocity command** in the 3D inspector. Set the actor's
velocity in the hit event. The command starts the delay before the enabled
boxes move as linked bodies. Ragdolls take up to eight substeps per tick.
**Self-collision** separates limbs that have no direct joint between them.
Enable **Dynamic body contacts** to push a crate or receive an impulse.
Two ragdolls need this setting on both actors. A hit can fire contact
events even when the solver has already separated the pair.
Saving preserves ragdoll poses and velocities. Ordinary actors retain their
checkpoint rules. A crate can return to its authored position on load.
Trigger events still depend on overlap at the sampled position. A thin trigger can be
crossed between samples.

## Named input actions

`InputActions` maps host key codes to named actions and exposes held, consume-once pressed/released
edges, opposing-key axes, clear and validated rebind operations. Aliased keys count as one action;
repeated keydown does not trigger another interaction. Clearing or rebinding drops held keys and
pending edges. Both standalone players and editor Play read it. Editor shortcuts still win when
the key is not bound, a text field is focused, or Ctrl, Alt or Command is held.

The default actions include movement, jump, run and interact. Editor Play and both standalone
players share a Controls panel that lists those actions, captures the next physical key, and
refuses to remove an action's last key. Version 1 bindings are stored in the host's
`localStorage` under `canvas-fogworks.input-settings.v1`, outside the document schema. Malformed
or newer payloads are ignored and the built-in bindings stay in effect. Rebinding and focus loss
clear held keys. Closing Controls, pressing Escape, switching tabs or losing focus cancels
key capture. A restart, respawn or level change also releases movement. After any reset
the player must press the key again. Keyboard auto-repeat cannot resume an action.
The 3D standalone player additionally pauses on focus loss and requires Resume.
ArrowUp remains on both Move forward and Jump; the panel names that overlap
instead of silently splitting it. Editor Play uses these same named actions, so W is Move forward
in 3D and is not an extra 2D jump key. Per-game input assets remain future work.
Physical `KeyboardEvent.code` bindings follow key position, not the printed character on every
keyboard layout; see [browser key-code behavior](https://developer.mozilla.org/en-US/docs/Web/API/KeyboardEvent/code).

### Play with a controller or touchscreen

Open **Controls** in the editor, an exported HTML game or the 3D player. Keyboard,
gamepad and touch input work together for one player. Holding Interact on two devices
activates a lever once. Release both before the next interaction. In 2D, a quick Jump
tap between simulation steps still reaches the next step. Holding the button keeps
the existing variable jump height.

| Action | Standard gamepad | Touch |
| --- | --- | --- |
| Move | Left stick or D-pad | Drag the stick, including diagonals |
| Jump in 2D | South (A) | Jump or push up |
| Down in 2D | Pull back or press D-pad down | Pull down |
| Change height in 3D | Right bumper up, left bumper down | Up and Down |
| Run | Right trigger | Hold Run while moving |
| Interact | West (X) | Tap Interact |

In **Gamepad**, press a button to connect. The live display shows standard controllers
while gameplay ignores their input. Choose a button for each action, select **Unbound**
to remove a button or use **Reset gamepad**. The left stick still works with unbound
direction buttons. It acts as digital directions, engaging at 50% travel and releasing
below 35%. After a pause, focus loss or remap, center the stick and release the buttons
before continuing. Only controllers that the browser reports with a standard mapping
participate. All connected gamepads control the same character.

In **Touch**, choose **Automatic** for devices that report touch points,
**Always show** to try a mouse or pen, or **Hide**. Start Play to see the controls.
Keep one finger on movement while using another for actions. When space permits,
controls sit below or beside the play area. On compact screens they overlap the scene.
A canceled pointer releases its own action. Stopping Play removes the controls.

Button preferences and touch display mode use local browser storage under
`canvas-fogworks.gamepad.v1` and `canvas-fogworks.touch-mode.v1`. They stay separate
from the project, keyboard bindings and saved progress. With blocked storage, these two
settings apply for the current session. The isolated 3D desktop window has in-memory
browser storage, so a new window starts with defaults.

## Checkpoint progress, not editor saves

Exported players provide **Set checkpoint**, **Respawn**, **Save progress**, and **Load progress**.
Saves retain the current level key, player checkpoint (or current position if none is set), template
instances and their positions, despawned IDs and counters. 2D also retains player power and changed
tile cells. Restore builds a fresh simulation and resets ordinary body velocities, contacts,
animation clocks and temporary invincibility. Start rules do not replay
and duplicate previously saved effects. Player-progress v6 also retains other visited levels and
game-scoped values. Leaving a level stores that level's actors, entity values, counters and waiting
graphs, and lifts game-scoped values into one campaign table. Entering a level already visited
restores that snapshot instead of replaying start events; a new level starts fresh but can read the
carried game values when it declares the same name and type. A declaration that is missing or a
different type on one level does not erase the campaign value. Restart and a new editor Play clear
the campaign. At most 32 levels are remembered,
matching the linked-level package cap. Entity-local values stay on their level. [Linked prefab placements](PRODUCTION-WORK.md#build-a-linked-prefab)
participate as ordinary authored nodes. Progress stores one record per spawned node. Restore reconstructs each tree
against its source in order, including second-generation copies and suspended calls.
Incomplete trees and inconsistent removals are rejected. Player progress contains no
editor bindings or template library.

3D saves use **v7** whenever the current or a visited level has a waiting,
delayed or active ragdoll. Loading preserves the trigger state, remaining delay
and any simulated pose and velocities. Levels with [active motors](3D-FOUNDATION.md#follow-animation-with-active-ragdolls)
or [ragdoll blending](3D-FOUNDATION.md#blend-physics-and-get-back-up)
also retain simulation time. A save during get-up keeps the selected clip
and the pose it started from, including during a campaign level change.
**Respawn** still
returns the player to the checkpoint. Other runs use v5 for one level
or v6 for a campaign.

The save format has its own version and profile (`2d`/`3d`), and is tied to the package-content
SHA-256 hash. Changed package content gets a different slot. A later build adopts an older slot
only when that build names the previous hash and the save's progress version in an explicit list
of at most eight entries. Same-build loading accepts v1–v6 in both profiles and v7 in 3D.
The adopted record is rewritten to the current hash in memory.
The previous slot file is left in place, and the current slot is written when the player saves,
not when the older slot is loaded. A current slot that exists is used even if a predecessor also
exists. When the current slot is missing, an [updated desktop game](STANDALONE-PLAYER.md#desktop-game-updates-and-rollback)
tries the immediate predecessor first if explicitly allowed, then other declared
sources in order. A corrupt current slot is not replaced by an older build. This hash is not an executable
signature or a compatibility promise across engine changes.
Malformed, oversized, wrong-game/profile, duplicate-ID, missing-template, unknown-level and invalid
position/reference data are refused before adoption. Save size is capped at 2MiB; instance, counter,
despawn and cell tables are bounded. Saves contain IDs/primitive state, not serialized project nodes,
scripts, filesystem paths or arbitrary resource requests.

The 3D session stages saved-level assets and world construction before replacing the current world.
Failed restore retains the prior state; Stop/Restart invalidate pending restores. Restore leaves
the 3D player paused for explicit Resume. Progress errors are visible in a separate status area.
2D restore similarly validates a fresh world before replacing the active level and then resumes.

Desktop 2D builds use the same progress hash as 2D HTML, calculated from the
parsed game JSON. The host reads migration IDs from that payload and gives a 2D
game an empty stream catalog. The 3D host reads the package hash and declared
streams. Both use the existing `canvas-fogworks-game` profile so changing the title,
version or icon leaves save locations stable. Browser builds use browser storage.

The desktop preload exposes `playerProgress.read()`, `playerProgress.write(content)` and
`playerStreams.read(id)` for streams declared in the package. The main process checks the
owning main frame and the exact URL used to load the game. It selects a hash-named save slot
under the app's user-data `player-progress` directory. The renderer cannot choose a path, game ID
or IPC channel. Writes use the existing flushed-temporary-file/atomic-rename helper, which also flushes the
parent directory when the platform allows it. Failed writes do not deliberately truncate the
previous slot. This is not a power-loss durability guarantee.
The sandbox, context isolation, navigation/network denial and absence of editor APIs remain.
This follows [Electron's per-operation bridge guidance](https://www.electronjs.org/docs/latest/tutorial/context-isolation#security-considerations).

Browser HTML exports use a namespaced localStorage slot and report quota/permission errors.
Persistence for `file:` URLs is browser-dependent, and private browsing/clearing site data can
remove it; it is **not** the desktop save-file guarantee. See [localStorage limitations](https://developer.mozilla.org/en-US/docs/Web/API/Window/localStorage).
Portable save-file import/export, multiple slots, backups and cloud saves remain future work.

## Checking save compatibility

The [automatic updater](STANDALONE-PLAYER.md#automatic-game-updates) checks
the save the incoming build would actually read, including inherited saves.
If progress might be lost or the restore fails, players must confirm the
switch. Each build keeps its own slot after rollback. [Named update channels](STANDALONE-PLAYER.md#update-channels)
isolate these slots. To test a migration, start with progress from the same
channel. [Automatic rollback](STANDALONE-PLAYER.md#automatic-rollback)
during an update's first launch preserves progress from both versions.

Before shipping an update, open **Folders → Export → Check save compatibility…**.
Choose the intended 2D, 3D HTML or 3D desktop export and use the same settings you
plan to ship. Cooking assets or switching between inline and streamed 3D payloads
can change the game ID. The report shows the input and current IDs.

| Input | What a passing check establishes |
| --- | --- |
| Player progress JSON, up to 2 MiB | The player accepts the build ID, profile and save version. The active level and every visited snapshot restore in memory, including saved spawns, tile edits and pending behavior. |
| Previous game HTML, `.cfupdate` or original 3D `game.cfgame.json` | The build ID matches or has a declared migration. The report lists permitted versions for a migration and checks previous level keys and player identities. |
| Previous `game.provenance.json` | The unsigned report claims a matching or listed 3D build ID. This file alone cannot verify levels, save contents or authorship. |

For a desktop save, select a copy of `player-progress/<game-id>.json` from the
game's user-data directory. For browser saves, copy the JSON value of
`canvas-fogworks:progress:v1:<game-id>` from that game's local storage into a file.
If the ID changed, review **Save migrations** in the inspector. Add the previous
ID and the progress versions you intend to support, then check representative
saves again. Keep original level, player and template IDs stable. A migration
allows adoption of an older build's saves and cannot repair a removed actor.
Select **7** explicitly for ragdoll saves. Test a mid-fall save after editing
the rig, joint hierarchy or enabled boxes.
The check leaves the project and save slots unchanged.

For 3D packaging, repeat `--check-save` to test several samples against one build.
The first failed check stops packaging before the game files are written.

```sh
npm run package:game -- game.vde build-next --check-save saves/first-level.json --check-save saves/campaign.json
```

Use real saves that exercise level changes and runtime spawns. A previous export
alone cannot show which actors a player spawned or which behaviors were pending.
A successful restore checks loading only. Play through the updated levels to
confirm the checkpoint still makes sense and progression remains possible.

## Verification and boundaries

Unit tests cover input edges/rebinding, rule validation/migration and Action-backed DOM authoring,
interaction ranges, template IDs/caps, despawn/respawn, hidden 3D presentation, save encoding/bounds,
references, staged restore cancellation and fresh native-slot reads/write refusal.
`smoke:player` now exercises real IPC-backed saving, closes and reopens the player window, restores
the second level with its spawned mesh, and refuses a corrupted save without losing the active level.
Existing 2D export and editor lifecycle smokes remain regression gates.

Verification on 2026-09-12: **2,287 Jest tests across 48 suites**, typecheck, module headers,
build and file-workflow/level/authoring/player smokes pass. A new unsigned Windows build of the
owned demo at `release/gameplay-foundation-20260912/desktop/win-unpacked/` also passes the
actual executable startup smoke. These are host-machine results, not clean-machine certification.

Embedded 3D sound cues now play through the same bounded Web Audio path as 2D. Streaming, buses and
reusable audio assets remain [AUDIO-001](BACKLOG.json). Explicit cross-build adoption is covered by
`SaveMigration` tests. `npm run test:progress-crash` kills the progress writer and reads the last
committed slot in a fresh process; it is not a power-loss proof or a GUI renderer crash.
The inspector authors the migration list on the document (schema 90).
Richer character physics and portable browser saves remain open.
The 3D package keeps version 1 and its optional `saveMigrations` field, following the same optional-field rule as `fonts`.
F1 clean-machine certification is also still open. Existing installers/assets are retained.
