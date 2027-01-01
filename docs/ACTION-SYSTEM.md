# Action System

<!-- describes: src/core/actions -->
<!-- re-read 2026-10-20: fog, particles and light strings are written through the existing SetSpatial3DAction. No action was added. -->
<!-- re-read 2026-10-04: SetSaveMigrationsAction writes the optional document save list. Other actions are unchanged. -->
<!-- re-read 2026-08-13 after schema 67: the catalogue was missing SIX actions — SetTilesetsAction
     and SetClipsAction (both new, and both the write path a shipped field had gone without), plus
     SetLightingAction, SetMeshAction, SetInteractionsAction and SetNodeFlagsAction, which had been
     absent since they landed. Added; the rest re-read and accurate. -->
<!-- re-read 2026-08-11 after schema 66: accurate. The no-op check now also compares a material's
     NAME and swatch, because a rename leaves the picture identical and would otherwise be refused. -->
<!-- re-read 2026-08-10 after schema 65: accurate. `SetTilemapAction`'s no-op check now compares a
     terrain's material LIST position by position, because reordering two materials redraws every
     shore while touching no cell — an edit a set-comparison would refuse as nothing. -->

> 🔒 Frozen contract · schema v100 (app v0.0.5) · includes animation-controller, gameplay-rule and native 3D playback authoring. Code in `src/core/actions/`.

Reusable behavior tables use `SetBehaviorAssetsAction`; promotion may bind an entity in the same
mutation. Transactions preserve the independent `behaviorAssets` document delta. Referenced assets
cannot be removed; entity edits reject missing asset IDs. Timers, repeat stacks and debugger controls
belong to transient worlds, never the undo history. See [Behavior graphs](BEHAVIOR-GRAPHS.md).

Schema 78 gameplay rules/audio and opt-in 3D physics fields use `UpdateNodeContentAction` on `entity`; native mesh playback uses `SetSpatial3DAction`. Runtime commands, audio voices, sampled mesh buffers, file savepoints and recovery snapshots are not history entries. See [Production workflows](PRODUCTION-WORK.md).

`SetAnimationControllerAction(document, nodeId, controller | undefined)` validates and copies
the complete controller into a node patch. `animation: null` clears it. State names and
transition references are validated together; deleting a state in the panel repairs its
initial/transition references in the same Action. Preview and runtime playback create no revisions.

The action system is the engine's spine: it is **the only way the document changes**,
and it is what makes undo/redo, and later AI, plugins, and collaboration, safe.

## Prefab edits and file updates

`PrefabAction` stages an entire nesting or propagation operation and validates the
combined document before committing. Dependency order lets each parent merge changes
after its children. Independent local overrides are retained. Undo restores placements,
bindings and definitions together. A compatible file revision uses `ImportSceneAction`
with a prior source guard. `planPrefabUpdate` maps surviving template IDs through each
occurrence, allocates IDs for new branches and checks removed IDs for references and
overrides. Moves retain local transforms. The transaction records sibling order even
when a node changes position within one parent. A conflict leaves history unchanged.

Editor calls pass an empty decision map to begin a `ConflictReview` in
`PrefabAction` or `ImportSceneAction`. The planner can preview downstream changes
without mutating live nodes. It rejects a missing or unsupported decision before
commit. Field keys distinguish the containing definition, occurrence, node and path.
Accepting a parent edit can require a second review of newly affected placements.
The scene monitor rechecks the source digest and history checkpoint before applying
a reviewed revision. A completed merge creates a single history entry.

A plain asset reload only refreshes decoded cache entries. Applying import settings
validates the replacement first and changes all aliases in one undoable edit.

## PaintSurfaceAction — a stroke through the dispatcher (schema 55)

```ts
new PaintSurfaceAction(document, nodeId, patch: PixelPatch)
```

Painting is an Action like everything else, so undo, transactions and coalescing work by default
rather than through a private stack beside them.

**IT CARRIES A PATCH, NOT A SURFACE.** A 4096-square buffer is 67 MB; an action holding one would
make twenty pencil dots cost 1.3 GB of history. The patch is the rectangle that changed, already
measured by `capturePatch` rather than trusted from the caller.

**The new payload is computed IN the action** — decode, patch, re-encode. A caller supplying both
the patch and the encoded result could get them out of step, and the disagreement would only appear
on the next load.

**An EMPTY patch is invalid**, not a harmless no-op: it would put a step on the undo stack that
undoes nothing, so a user pressing undo once would appear to have been ignored.

**There is no `reverse` flag.** An earlier version had one and nothing reached it — the dispatcher
undoes by REPLAYING DELTAS, never by running an inverted action. A parameter no path reaches is a
second way to express undo that can disagree with the real one.

> **A DELTA FIELD THIS LAYER EMITS MUST EXIST IN `applyMutations`.** `surface` did not, so the
> action validated, returned `success: true`, and the document kept its old pixels. Nothing threw.
> `success` is not evidence that anything changed — a test must read the RESULT back out of the
> document, not assert on the action's return.

## SetTilemapAction — a tile edit through the dispatcher (schema 61)

```ts
new SetTilemapAction(document, nodeId, next: Tilemap)
```

The same seam for tiles: a map could be imported and drawn and **not painted**, and a tile tool with
its own undo stack would be the one edit that could not join a transaction.

**IT CARRIES THE WHOLE GRID**, which is the opposite of the stroke above, and the difference is
arithmetic rather than taste: a 4096-square RGBA surface is 67 MB, while the corpus's largest grid is
10,000 small integers and the cap is a million. A whole value also keeps the delta protocol's
existing rule and leaves the stored document describing its own map with nothing to replay.

**THE CALLER COMPUTES THE NEXT MAP** — also the opposite, and for the same reason stated the other
way round: there the payload is an *encoding* of the patch, so computing it twice could disagree,
while here the next map IS the value. The rules live in `document/TilemapEdit`, which returns `null`
for an edit that changes nothing; this checks that what arrived can be *stored*.

**It refuses three things:** a grid `tilemapError` would refuse (so an edit cannot author a file that
opens as corrupt art), a node that is not a `core.tilemap`, and a **no-op** — where "no-op" counts an
all-zero `flips` array as equal to no array at all, which is what makes that invariant enforceable.

**"No-op" had to learn about TERRAIN (schema 63), and its absence was a silent refusal.** An
autotiled layer's tiles are empty *by rule* — the picture is derived — so a terrain stroke changes no
tile, and a `sameMap` that stopped at the tiles saw every terrain edit as nothing and `validate()`
rejects those. The field, the validator and the derivation were all correct while the only action
that could write terrain refused every edit there is. Found by asking what the brush would do before
writing the brush; the art counts too, because reassigning a class's tile repaints every cell in that
class's orbit.

## 1. The Action contract

`Action` (`Action.ts`) is abstract. Every mutation is a subclass.

```ts
abstract class Action {
  protected document: ReadonlyDocument;      // an Action only READS its document
  constructor(document: ReadonlyDocument);
  rebind(document: ReadonlyDocument): void;  // retarget (transactions; and the
                                             // dispatcher, before validate)
  abstract validate(): boolean;              // may this run against `document`?
  abstract execute(): MutationResult;         // compute deltas — DO NOT mutate
  abstract serialize(): ActionPayload;        // for the history payload
}
```

**Rules an Action must obey:**
- `execute()` **must not** mutate the document. It returns a `MutationResult` describing
  the change. (Mutation happens later, once, in `applyMutationsToDocument`.)
- `execute()` should re-check `validate()` and throw if invalid (defensive — the
  dispatcher already validated, but state may have changed).
- `validate()` must reject non-finite numbers and out-of-range values (see schema invariants).
- Actions are **reversible** by virtue of snapshot history — they don't implement `undo()`.

### Command catalogue
| Action | Effect (delta) |
|--------|----------------|
| `PasteNodesAction` | `{ kind: "add", node }` per node — ONE action for the whole paste, so undo removes the group rather than its last node. `AddNodeAction` cannot serve: it builds one node from a type and a box, and a paste carries whole subtrees that already exist as nodes. The IDS ARE MINTED BEFORE the action (in `remapForPaste`) and held for its lifetime, because the dispatcher may execute an action more than once — minting inside `execute` would make a redo add a SECOND copy and leave the selection pointing at nodes that never existed. Refuses a colliding id (it would replace a node and orphan its children) and an orphan parent (which saves fine and fails to reopen) |
| `AddNodeAction` | `{ kind: "add", node }` — optional `content` carries a `core.text`'s text, a `core.path`'s commands, a `core.image`'s src, or a `core.raster`'s **surface** (validated by the shared `pathError`/`srcError`/`rasterSurfaceError`, the first EDIT-path callers of them). A raster MUST be creatable with pixels: one without a surface is not a smaller picture but a node `PaintSurfaceAction` refuses, so it would exist and be permanently inert — creating it and giving it pixels is one act. Only a `core.raster` may carry one, and an optional `stroke` makes the node an OUTLINE (`fill: "none"` + stroke). The assembled style is checked by the shared `styleError` — a created node's style was previously never validated at all |
| `FrameSelectionAction` | `{ kind: "add" }` for a frame rectangle + `{ kind: "patch", reparent, geometry }` per member — wraps the selection in a parent sized to fit it, rebasing each member onto the frame's origin so nothing MOVES on screen. The editor's only way to build a hierarchy. SIBLINGS ONLY (one shared parent = one space to rebase in) and NOT inside an auto-layout/grid container, where stored x/y is dead data. The frame is fitted to the members' TRANSFORMED boxes, takes the frontmost member's z-position, keeps their relative order, and CLEARS each member's constraints/constraintRef (they describe the old parent, and would undo the rebase) |
| `DeleteNodeAction` | `{ kind: "delete" }` for the node **and every descendant** (cycle-safe). Deliberately does NOT rewrite anything that referenced them: a dangling reference in this schema is inert, never invalid, and stripping on delete while preserving on reparent would be two answers to one question |
| `MoveNodeAction` | `{ kind: "patch", geometry: { x, y } }` |
| `ResizeNodeAction` | `{ kind: "patch", geometry: { width, height } }` |
| `UpdateNodeGeometryAction` | `{ kind: "patch", geometry: {…partial…} }` |
| `UpdateNodeStyleAction` | `{ kind: "patch", style: {…partial…} }` |
| `UpdateNodeTransformAction` | `{ kind: "patch", transform: {…partial…} }` — rotation/scale/origin |
| `UpdateNodeContentAction` | `{ kind: "patch", text?/src?/name?/className?/userData? }` — the write path for a node's CONTENT. Until this existed a `core.text` node's text was write-once-at-creation, an image's `src` could not be changed, and `Node.name` could not be set at all. `src` obeys the shared `srcError`; `name` is length-capped. An omitted field is left alone; the ORIGINAL three cannot be CLEARED back to absent (the delta layer encodes "not mentioned" as `undefined`). The later ones can, and say how: `sourceRect`/`nineSlice`/`className`/`userData` take `null` for the clear — and `className: ""` and an EMPTY `userData` clear too, because a text field hands back `""` the moment somebody deletes the word, and refusing that would make `validate` false, which is an action silently dropped |
| `UpdateNodeLayoutAction` | `{ kind: "patch", layout: {…partial…} }` — M2 layout (container/grid/grow/constraints/position/margin). Carries grid⊕container exclusivity IN the delta, and auto-captures `constraintRef` from a NON-container parent's stored size on first opt-in |
| `ReparentNodeAction` | `{ kind: "patch", reparent: { parent, index? } }` |
| `CreateInstanceAction` | `{ kind: "add", node }` — a `core.instance` sized to its MASTER (M6); the master must exist at creation time (a DANGLING reference is only valid at rest) |
| `SetInstanceOverrideAction` | `{ kind: "patch", overrides }` — set/clear ONE per-instance override (M6 slice 2), keyed by master node id; patches MERGE field-by-field so a move then a resize accumulate, `null` clears the entry (reset to master); validated via the shared `overridesError` **and** `overrideAgainstMasterError` (the type-aware half, which needs the document) |
| `SetVariantAction` | `{ kind: "patch", variant }` — tag a node into a variant SET, or (with `null`) untag it (schema 27). There is no set object to create: a set is the masters that name it, so this action both starts and ends one. Validated via the shared `variantError` |
| `SetInstanceVariantAction` | `{ kind: "patch", variants }` — choose ONE variant property on an instance (schema 27). The selection MERGES, so choosing `size` does not forget `state`; `null` clears a property (back to the master's own value), and an emptied selection is stored ABSENT rather than `{}` so equal documents still compare equal. Both variant deltas are applied with an `in` test, not `!== undefined`, because CLEARING is a real edit. A switch also RESIZES the instance to the new variant — but only when the box is still the size the old variant made it, so a deliberate resize survives — and REMAPS the overrides onto the new variant's nodes (`remapOverridesForVariant`), without which every edit to the copy vanished on switch. Validated via the shared `variantSelectionError` |
| `UpdateNodePathAction` | `{ kind: "patch", path }` — sets a `core.path`'s drawing commands. The write path `Node.path` never had: paths could only enter a document by hand-editing a file. A whole-array replace (a path is edited as a shape, not field by field); validated by the shared, TYPE-AWARE `pathError`, so it refuses path data on a non-path node without a separate check. |
| `SetSlotAction` | `{ kind: "patch", slot }` — name a node as a SLOT, or (with `null`) stop it being one (schema 29). Like a variant set, a slot needs no object of its own. Validated via the shared `slotError` |
| `SetSlotContentAction` | `{ kind: "patch", slotContent }` — put a node in ONE of an instance's slots, or (with `null`) empty it (schema 29). Fills MERGE; an emptied map is stored ABSENT, not `{}`. The fill is a REFERENCE — nothing is moved. Refuses filling a slot with the instance ITSELF, the one fill that could never draw. Validated via the shared `slotContentError` |
| `DetachInstanceAction` | one `{ kind: "add" }` per baked node + `{ kind: "delete" }` for the instance (M6 slice 3) — bakes what the instance was DRAWING into ordinary nodes via the shared `materializeNode`, severing the link to the master. The root takes the instance's position AND its `index` among its siblings (z-order). A NESTED instance is copied as an instance, not expanded. The baked root also inherits what the INSTANCE contributed on screen — its transform and its PARENT-facing layout (constraints/grow/shrink/margin/position/spans), while the master root keeps the CHILD-facing layout (container/grid). REFUSES: a dangling instance (nothing to bake), an instance nested inside its OWN master (baking would edit the component and change every other instance), and an instance whose transform would have to compose with the master root's (not representable as one Node.transform) |
| `alignAction` / `distributeAction` (factories) | a `TransactionAction` of routed geometry patches — one undo per click. Align references the SELECTION's own bounding box (so it is idempotent); distribute equalises the GAPS and pins the two extremes. Only selection ROOTS move, each must be a TRANSLATION-ONLY chain (a world delta is only a stored delta through one), and a laid-out child is skipped because its stored x/y is dead data. Returns null when nothing would move, so an already-aligned click pushes no empty undo step |
| `booleanAction` (factory) | a `TransactionAction` of `{ kind: "add" }` + the result's path + one `{ kind: "delete" }` per operand — combining shapes is ONE undo. Folds in DRAW order (bottom-most first, so `subtract` cuts the shapes above out of the one below whatever order they were clicked) and in WORLD space, the only space nodes with different parents and transforms share. Every operand converts to an outline first (`ShapeToPath`), which is how a rectangle and an ellipse can be combined at all; a `core.line` has no interior and is refused. Returns null — changing nothing — for fewer than two operands with an outline, or an empty result, rather than deleting shapes to produce a zero-area node. This is the destructive flatten path; `makeBooleanNodeAction` is the live schema-33 `core.boolean` path that retains editable children. Folds through `Resolve.resolveBooleanPaths`, NOT the older `PathBoolean.booleanPaths` — the latter classifies an edge piece by whether its midpoint lies inside the other shape, which has no answer when the shapes share an edge, so the UNION of two axis-aligned rectangles at the same `y` came back empty and this factory then correctly returned null and did nothing. Aligning two rectangles and merging them is close to the most ordinary thing anybody does here, and it was a silent no-op |
| `makeBooleanNodeAction` (factory) | a `TransactionAction` of `{ kind: "add" }` for a `core.boolean` + one reparent and one re-base per operand — the NON-destructive combine (schema 33). The operands become its children and stay editable; the shape is derived by `resolveBooleans` at the display seam, so moving a child or switching the operation re-derives it. Same sibling/re-basing rules as `FrameSelectionAction`: one shared parent, and never inside an auto-layout container, where stored x/y is dead data |
| `SetDepthAction` | `{ kind: "patch", depth }` — how far BACK a node sits (schema 40). One field on purpose, like `SetBooleanOpAction`: nudging a layer backwards is ONE undoable edit that re-sorts the drawing, re-parallaxes it and re-writes its z, with the shape untouched. A depth of exactly 0 REMOVES the field, so a node returned to the page serialises like one never layered |
| `SetTrackAction` | `{ kind: "patch", track }` — a node's KEYFRAMES (schema 39). Validated by the shared `trackError` (timing) plus `overrideValueError` (values), the same two rules the loader runs, so it cannot author a track a reload would refuse. An EMPTY track REMOVES the field, so a node whose animation was deleted serialises like one that was never animated |
| `SetTimelineAction` | `{ kind: "timeline", timeline }` under `DOCUMENT_DELTA_KEY` — the document's clock. Whole-value like `activeState`; `undefined` removes it. A transaction carrying more than ONE document-level delta (variables / active state / timeline) is REFUSED rather than silently losing the others — counted rather than compared pairwise, since a pairwise test stops covering them all the moment a third claimant arrives |
| `outlineStrokeAction` (factory) | a `TransactionAction` of `{ kind: "add" }` + the new path's commands + a style patch that REMOVES the source's stroke — one undo per click, for the whole selection. Turns each selected node's BORDER into a `core.path`, so it becomes something you can select, cut with a boolean and reshape; the node itself survives, minus its border, because outlining a border should not throw away the shape it went round. Offsets in LOCAL space and transforms afterwards, which is where `stroke-width` means what it means — a node scaled 2x has a border twice as thick, on screen and therefore in the outline. ALIGNMENT (center/inner/outer) is an argument HERE rather than a field on the node: no backend can draw an off-centre border, but every backend draws the resulting fill identically. Returns null when nothing in the selection has an outlineable border — a HAIRLINE most notably, whose width is one screen pixel at any zoom and so has no world-unit area to become a shape |
| `SetBooleanOpAction` | `{ kind: "patch", booleanOp }` — re-point a `core.boolean` at a different operation (schema 33). A one-field action precisely because the operation is meant to stay a decision: switching union → subtract is one undoable edit that re-derives the shape with the operands untouched. Validated by the shared, type-aware `booleanOpError` |
| `DuplicateNodesAction` | one `{ kind: "add" }` per copied node — deep-copies the selection ROOTS and their subtrees, offset by `DUPLICATE_OFFSET`, with ids remapped THROUGHOUT so links point inside the copy. Each copy is inserted directly AFTER its original in the sibling order (a duplicate must not re-stack the document). Only the root is offset; a child moved with its parent. Refuses an instance COPY — duplicating the INSTANCE is that gesture |
| `SetVariableAction` | `{ kind: "variables", variables, activeTheme }` — upsert one design token (M5); validated via the shared `variableStoreError` |
| `DeleteVariableAction` | `{ kind: "variables", … }` — remove one token; dangling references stay valid (they resolve to the visible fallback) |
| `SetActiveThemeAction` | `{ kind: "variables", … }` — switch the persisted light/dark theme |
| `SetTilesetsAction` | `{ kind: "tilesets", tilesets }` under `documentDeltaKey("tilesets")` — the only write path to `Document.tilesets` (schema 67). Document-level, because a tileset is shared by every layer that names it. WHOLE-VALUE like `SetClipsAction`: the table is validated as a SET (`tilesetsError` refuses duplicate ids), so a per-entry edit would re-validate all of it anyway, and last-wins composes correctly in a transaction. `undefined` removes the table. Deleting a set a layer still uses is ALLOWED — a dangling reference in this schema is inert, and the alternative is a file that will not open because of a deletion. It was missing for an hour after the field shipped, which is the second time this exact gap has appeared here |
| `SetClipsAction` | `{ kind: "clips", clips }` under `DOCUMENT_DELTA_KEY` — the only write path to `Document.clips`, which arrived at schema 46 validated, serialised, migrated, read by `Rig` and read by the SPRITE-SHEET EXPORTER, with nothing able to set it: every sheet ever exported carried an empty clip list. Document-level (a clip names frames of the document's clock) and whole-value (clips are identified by NAME and validated as a set). Validated against the timeline the document WILL have, because an Aseprite import sets both in one transaction |
| `SetLightingAction` | `{ kind: "lighting", lights, ambient }` under `DOCUMENT_DELTA_KEY` — the scene's LIGHTS and ambient floor (schema 42). Both fields move together because they are one decision: an ambient floor without lights is a dimmer, and lights without a floor put every unlit face at pure black. Validated by the shared `lightsError`/`ambientError` |
| `SetMeshAction` | `{ kind: "patch", mesh }` — a node's deformation GRID (schema 41), or `undefined` to clear it and make the shape rigid again. Validated by the shared `meshError`, which is where the point count is checked against the grid: every `warpPoint` lookup indexes by row and column, and a short array reads `undefined` as a coordinate |
| `SetInteractionsAction` | `{ kind: "patch", interactions }` — a node's prototype interactions (M7, schema 35). A whole-array replace, like `UpdateNodePathAction`, because a list is edited as a list; an emptied one is stored ABSENT rather than `[]`, so a node whose last interaction was removed compares equal to one that never had any |
| `SetNodeFlagsAction` | `{ kind: "patch", hidden?/locked? }` — the layer flags (schema 31). One action for both, and the patch is PARTIAL so toggling `hidden` never disturbs `locked`. `false` is stored as ABSENT, so a document where they were toggled on and off again stays byte-identical to one that never used them |
| `TransactionAction` | merges multiple actions into one atomic result + one revision |

The `"variables"` delta is DOCUMENT-level: it replaces the whole store + active theme
atomically and travels under the reserved `DOCUMENT_DELTA_KEY` (`"__document__"`) since the
delta map is keyed by node id. That id is reserved in NODE-id space too (`RESERVED_NODE_ID`,
rejected by `AddNodeAction` and `Integrity`) so a real node can never collide with the
sentinel, and `TransactionAction` excludes the sentinel from `updatedNodeIds`. In a
transaction the LAST variables delta wins — safe because each component action builds its
delta from the *working* document at execute time, so a later `SetActiveThemeAction` already
carries an earlier `SetVariableAction`'s store. These actions report an EMPTY
`updatedNodeIds` (no node changed; the id set feeds the geometry dirty-tracker, which token
edits never affect). `SetVariableAction` pre-checks its KEY via the shared
`variableKeyError` before building its candidate store — a reserved key like `"__proto__"`
would be swallowed by the assignment itself (the prototype setter fires), invisible to
store-level validation.

`AddNodeAction`/`ResizeNodeAction`/`UpdateNodeGeometryAction` validate dimensions through the
shared per-type `dimensionError` (so the edit and load paths cannot drift) — rect/ellipse/text/image
need a positive box; a `core.line` may collapse one axis (a horizontal/vertical line), not both.
`UpdateNodeGeometryAction` merges its partial patch over the current geometry before the check.
`UpdateNodeStyleAction` validates through the shared `styleError` (all `Style` fields incl. the
schema-18 shadow/blur effects), closing what was a duplicated inline style-validation copy.

## 2. MutationResult & the delta protocol

```ts
interface MutationResult {
  updatedNodeIds: Set<string>;
  propertyDeltas: Map<string, NodeDelta>;           // nodeId → delta
  success: boolean;
  fullReload?: boolean;   // set on undo/redo/load: reload from getDocument()
}
```

Deltas are interpreted by `applyMutationsToDocument` (`applyMutations.ts`) — the single
mutation site. A delta is a **discriminated union** (`NodeDelta`), not a bag of magic keys — the
terminal/composable rule below is enforced by the type system, so a malformed delta
is a compile error rather than a silently-dropped edit:

```ts
type NodeDelta =
  | { kind: "add";    node: Node; index?: number }
  | { kind: "delete" }
  | { kind: "patch";  reparent?: { parent: string | null; index?: number };
                      geometry?: Partial<Geometry>; transform?: Partial<Transform>;
                      style?: Partial<Style>; layout?: Partial<Layout>;
                      text?: string; src?: string; name?: string;
                      overrides?: Record<string, InstanceOverride> };  // whole-map replace
```

| Variant | Meaning | Applied as |
|---------|---------|-----------|
| `add` | create a node | `nodes.set`; if it has a resolvable `parent`, insert into `parent.children` at `index` (appended when omitted, clamped like `reparent`), else land it at the root. `index` exists so a node REPLACING another in place (`DetachInstanceAction`) keeps its z-order instead of jumping to the front |
| `delete` | remove a node | detach from `parent.children`, `nodes.delete`, drop from `rootNodeUuids` |
| `patch.reparent` | move within the tree | resolve the destination first, detach from **both** the source and the destination, then insert at `index` (appended if omitted) |
| `patch.geometry` / `.style` / `.layout` | patch | `Object.assign(node.<field>, …)` |
| `patch.transform` | patch | `node.transform = { ...node.transform, ...delta.transform }` (created if absent) |
| `patch.text` / `.src` / `.name` | scalar set | assigned when not `undefined` |
| `patch.overrides` | whole-map replace | `node.overrides = delta.overrides` — whole-map, not per-key, so a transaction merge is last-wins on a coherent value (the ACTION does the field-level merging) |

`applyMutationsToDocument` switches exhaustively on `kind`; adding a variant without
handling it fails to compile.

**Terminal vs. composable — now enforced by the type.** `add` and `delete` are
*terminal*: they fully describe the node's fate, and the union makes it impossible to
attach property edits to them. `reparent` lives **inside** `patch`, so it composes:
`{ kind: "patch", reparent, geometry }` is one delta that lands both (a transaction
that drops a node into a frame and repositions it emits exactly that).

`reparent` detaches from the **destination** before inserting, so re-parenting a node
the destination already lists (e.g. an `add` that baked the child into its new parent's
`children`) cannot duplicate the entry.

**`updatedNodeIds` under auto-layout (M2).** The dirty set must be a *superset* of the
nodes whose **rendered** output changed — and once a parent is a layout container, that
includes more than the node the action names, because a container's children are
positioned *relative to each other*. So a **structural** change to a container's
membership reports the container too: `ReparentNodeAction` adds both the **old and new**
parent, and `DeleteNodeAction` adds the removed child's parent. (A change to a child's
own size is handled by the engine's `expandDirtyForLayout`, which dirties the current
parent; but neither the old parent of a move nor the vanished parent of a delete is
derivable from the post-mutation document, so the *action* must report it.) Reporting a
non-container parent is harmless — recomputing an unaffected node yields the same result.
The `incremental === full` fuzz (see [TESTING.md](TESTING.md)) exercises exactly these
cases; a mutation-testing pass proved each report load-bearing.

## 3. Dispatch lifecycle

`ActionDispatcher.dispatchAction(action)` (`ActionDispatcher.ts`) runs:

```
validate → execute → apply → commit → notify
```

1. Guard: not an `Action` → `{ success: false }`.
2. **Rebind** the action to the current document, so the gate and the mutation always
   target the same document (a stale action then fails closed instead of half-applying).
3. A failed validation or an exception in `rebind()`, `validate()` or `execute()` returns `{ success: false }`.
4. `execute()` returns `{ success: false }` → returned as-is (no apply/commit).
5. Otherwise: `applyMutationsToDocument` → `commitRevision` → `notify`. If that stage
   throws, the document is **rolled back** to the last committed revision.

**The dispatcher never throws out of dispatch — no boundary.** Every stage is guarded,
so failures are values, not exceptions; a React event handler cannot be crashed by a
bad edit, and the live document can never end up ahead of history.

**Listener isolation:** `notify` wraps each `onChange` listener in try/catch, so one
throwing subscriber neither skips the others nor propagates after the mutation committed.

`onChange(listener) → unsubscribe` is the subscription API.

## 4. History & undo/redo (snapshot model)

`HistoryManager` stores immutable JSON snapshots and a cursor. Undo and redo restore a
full document without replaying actions.

- `commitRevision(payload, doc)` encodes the document and action once, recording the merge
  key before changing the stack. Nodes become an object and the date becomes an ISO string.
  A failed commit preserves the redo branch. The dispatcher restores the current revision
  and sends a full reload with the affected node IDs. A failed load also preserves the
  existing document and history.
- Both appended and coalesced revisions apply the same trim budget. The defaults are
  128 MiB, a floor of 50 entries and a hard cap of 10,000. The floor can exceed the byte
  budget for large documents.
- **Retained bytes are accounted at commit.** Each revision stores `serializedUtf8Bytes`
  (exact UTF-8 length of the canonical snapshot JSON) and `payloadUtf8Bytes`.
  `retainedAccounting()` / `retainedHistoryAccounting()` sum each distinct snapshot once.
  The pinned original is included again only after trimming detaches it from the stack.
  `sizeBytes` remains the UTF-16 trim estimate (JSON length × 2). `stackBudgetEstimateBytes`
  is what the 128 MB budget compares. `budgetEstimateBytes` adds the pinned original after
  trim detaches it. Process heap is not this ledger.
- **At the truncation boundary, undo STOPS — it does not teleport.** Trimming drops
  the oldest revisions, so after truncation index 0 is the oldest *retained* step, not
  the original. Undo walks back to there and stops. The document the history began
  from is pinned **outside** the trimmable list and reachable via
  `revertToOriginal()`, which commits as a normal revision (so the revert is itself
  undoable). `hasTruncatedHistory()` tells the UI when to offer it.

- **Grouping changes into one undo step.** A discrete edit gets its own revision.
  During a brush stroke or a live handle drag, create one fresh `Symbol()` on press and
  pass it as `{ coalesce: gesture }` on every sample. This also works when the first
  sample changes nothing. A pause leaves the gesture intact. A new press starts a
  separate step even at the same location and time. The symbol stays in memory.
  Text fields and sliders use `{ coalesce: true }` for gaps of 0–400 ms between edits.
  Timed edits cannot merge into a pointer gesture.

  Both modes require consecutive edits at the current history head with the same
  `actionId:nodeId` or transaction name. For example, a group rotation uses
  `rotate-group:<sorted ids>`. Navigating history breaks the run.

- **Cancelling live edits.** `cancelGesture(gesture)` removes the current gesture
  and restores the preceding snapshot if retained. It returns false after history
  navigation, an unrelated edit or a grab with no changes. Escape on an idle handle
  therefore preserves redo. Use `rollbackToCheckpoint(id)` only when the intent is
  to discard **all** revisions after an explicitly chosen checkpoint.
- `undo()/redo()`: move the cursor and return `hydrateDocument(snapshot)`.

**Critical invariant — hydrate deep-clones.** `hydrateDocument` parses the stored
JSON afresh before rebuilding the `Map` and rehydrating `date`. This guarantees the restored document shares **no** objects with the stored
revision. Without it, the next in-place edit after an undo would silently rewrite
committed history (regression **R2**; locked by the test
*"edit after undo does not corrupt earlier revisions"*).

The dispatcher's `undo`/`redo`/`loadDocument` swap `currentDocumentState` and notify
with `fullReload: true` and `updatedNodeIds` = the REAL dirty set so delta-driven
subscribers reload wholesale.

## 5. Transactions

`TransactionAction` groups actions into **one** atomic `MutationResult` and therefore
**one** revision. Component actions are `rebind`-ed onto a working copy so each observes
the effects of the previous ones (e.g. create-a-node-then-move-it in one transaction),
using the same `applyMutationsToDocument` as the live path. If any component fails
validation, the whole transaction is rejected.

**Merging two patches for the same node** (`mergePatch`) is **later-wins**, and the merge is a
**spread** — deliberately total, not a list of fields. A hand-written allow-list is correct only
until the next field is added to `PatchDelta`, and nothing forces that edit: the list silently ate
`path`, `hidden`, `locked`, `variant`, `variants`, `slot`, `slotContent` and `states`, which
surfaced as a vertex drag (a geometry action + a path action) moving a node's box and leaving its
ink behind. A spread also preserves **key presence**, which is exactly what the `in`-read fields
need — carrying a key with `undefined` is how they express a *clear*. The four object-valued
fields (`geometry`, `transform`, `style`, `layout`) still merge **field by field**, because their
actions emit partials: a move (`{x,y}`) and a resize (`{width,height}`) in one transaction must
both land, and `layout`'s grid ⊕ container exclusivity rides along as an explicit `undefined`
that resolves last-wins instead of dropping both.

**`surfaceEdit` is the same idea for a PANEL rather than a gesture.** A brush and a bucket are
gestures and live in `editor/tools`; quantising a canvas is a button, and a button has nowhere
testable to put its arithmetic. `surfaceEditAction(doc, nodeId, edit)` runs the sequence that is the
whole difficulty — capture the region BEFORE the edit, edit, then diff — and returns null when nothing
moved. Its two guards look redundant and are not: `edit` is a CALLER's function, so the count it
reports is a claim while the patch is the truth, and each catches the other's disagreement in one
direction (a count of 99 with no pixels moved, and a moved pixel reported as 0). Both are tested.

**A fourth argument confines it to a PIXEL SELECTION** (2026-08-09): `surfaceEditAction(doc, nodeId,
edit, mask)`. It is applied by putting back what fell OUTSIDE the mask — `Selection.restoreUnselected`
— rather than by asking `edit` to respect it, and the reason is the same one the two guards exist for:
`edit` is a stranger, and the only thing this can rely on is that it mutated the buffer. A clip
predicate can be threaded through code this project owns (`stampBrush` takes one per dab, `floodFill`
takes one as a WALL) and cannot be threaded through a callback. The order is the whole of it: edit,
THEN restore, THEN diff — restoring first has nothing to restore, and diffing first records the pixels
the restore put back. A mask whose size does not match the surface refuses the edit outright rather
than editing everything, because "your stale selection was ignored, so the whole canvas changed" is
the worst of the three outcomes.

**Actions can be BUILT outside the dispatcher and run inside a transaction**, which is what
`tileImport.tileImportActions` does: it returns the list of actions a placed Tiled map becomes, ids
and all. Every action after the first for a given node names a node the same list creates, so it only
works inside a `TransactionAction` — `rebind` is what makes the second action see the node the first
one made. Dispatched one by one they would all fail validation. It exists as a module rather than
inline in the panel for two reasons: a function returning actions can be tested, and `App.tsx` is
guarded against constructing `UpdateNodeStyleAction` directly (every id the inspector touches may be
a *virtual* one, which a raw action cannot write to). An import is the one case `nodeEdit`'s router
cannot serve, because its ids exist in no document yet — so moving the construction out satisfies the
guard honestly rather than by exemption.

**The list is an ORDERING, not a bag** (2026-08-10). Object layers join the same list tile layers
use, because a map interleaves the two and a separate call would put every entity above every tile
or below it, whichever way round the caller happened to write the two lines. Nesting rides on that
order: a `group` placement opens a frame and the `object` placements after it become its children,
because the caller cannot name a parent id — the ids are minted inside `tileImportActions`. A
`tilemap` or a loose `image` CLOSES the open group — which protects what comes AFTER it, not the grid
itself: a tile layer is added with an explicit null parent and could never be adopted. Without the
close, an `object` following a tile layer would be handed to a frame two layers up and inherit an
opacity from a group it is not in. A surviving mutant found this, because the comment beside the code
claimed the other effect and no test could see the real one.

**`sequenceImport.sequenceImportActions` is the second of these, and it sharpened the reason.**
A folder of numbered frames becomes one `core.image` — added, named, given a track, and given a
timeline long enough to reach the last keyframe — as ONE transaction, so one undo removes all of it
rather than leaving three intermediate documents nobody authored. The id is minted inside, for the
reason above; placing the node and then calling the panel's existing `importTrack` would read
`selectedNodeId` from a closure the render has not rebuilt, so the track would land on whatever was
selected *before* the import.

What the second one added to the argument is a measurement: **a panel's `onClick` cannot be run by
any harness at all.** `window.electronAPI` is frozen and non-configurable, so the native folder
dialog every importer opens with can be neither driven nor stubbed from CDP — assignment silently
no-ops and `Object.defineProperty` throws. Code that lives in a handler is verifiable only by
reading it. That is not an argument for testing panels; it is an argument for panels containing
almost nothing, and it is why the handler here holds the placement and hands off everything else.

## 6. Why this matters downstream

Because every change is a validated, serializable, reversible Action funnelled through
one dispatcher:
- **Milestone 15 (Scripting) is now real, and it is that promise mechanised.** A script runs
  in a WORKER (no DOM, no preload bridge, and the network globals deleted by the bootstrap), and
  the boundary is plain data in both directions: it receives a frozen SNAPSHOT, never the
  document, and returns REQUESTS, never Actions. `compileScript` turns those into ordinary
  Actions, each one validated by the SAME validator the inspector and the loader run — so a
  script can only ask for edits a person could make by hand, and the whole run lands as one
  transaction, one undo. Refusals are reported per request rather than thrown, because one bad
  line must not discard the good ones. A runaway script is stopped by TERMINATING the worker;
  that is the only reliable interrupt for a loop, and the reason scripts are not run on the
  main thread at all.
- **Milestone 14 (AI)** and **Milestone 15 (Plugins)** can only ever emit Actions — they
  cannot corrupt the document or bypass history.
- **Milestone 16 (Collaboration)** gets a clean, linear, serializable revision stream to
  branch, merge, and resolve against.

Do not add side-channels that mutate the document outside this system.
