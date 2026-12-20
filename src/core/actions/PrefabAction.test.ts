/**
 * @module PrefabAction.test
 * @description Linked scene editing, local overrides, reference translation, gameplay, history and persistence.
 */
import { PrefabAction, PrefabCommand } from "./PrefabAction";
import { ActionDispatcher } from "./ActionDispatcher";
import { AddNodeAction } from "./AddNodeAction";
import { DeleteNodeAction } from "./DeleteNodeAction";
import { applyFrame } from "../document/Timeline";
import { contentActionFor, geometryActionFor, styleActionFor } from "./nodeEdit";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { findPrefabInstance, prefabOverrides } from "../document/PrefabInstances";
import { remapActorNode } from "../document/ActorHierarchy";
import { world3DFrom, stepWorld3D } from "../runtime/World3D";
import { worldFrom, NO_INPUT } from "../runtime/World";
import { stepGameplay } from "../runtime/GameplaySession";

function fixture(spatial = false) {
    const doc = gameplayFixture();
    if (!spatial) for (const node of doc.nodes.values()) delete node.spatial3d;
    doc.nodes.get("lever")!.children = ["template"];
    doc.nodes.get("template")!.parent = "lever";
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== "template");
    return doc;
}
function setup(doc = fixture()) {
    const dispatcher = new ActionDispatcher(doc);
    const run = (command: PrefabCommand) => {
        const action = new PrefabAction(dispatcher.getDocument(), command);
        if (!dispatcher.dispatchAction(action).success) throw new Error(action.getError() ?? "Dispatch failed.");
        return action;
    };
    const capture = (rootId = "lever") => run({ kind: "capture", rootId, name: "Gate" }).getPrefabId();
    const place = (id: string, x = 25) => run({ kind: "place", id, offset: { x, y: 0, z: 0 } }).getCreatedRootId()!;
    const live = () => dispatcher.getDocument();
    const node = (id: string) => live().nodes.get(id)!;
    const overrides = (id: string) => {
        const { prefab, binding } = findPrefabInstance(live(), id)!;
        return prefabOverrides(live(), prefab, binding);
    };
    return { dispatcher, live, node, run, capture, place, overrides };
}

test("apply from any instance keeps conflicting fields local, remaps children and preserves placement after reopening", () => {
    const { dispatcher, live, node, run, capture, place, overrides } = setup();
    const id = capture(), a = place(id), b = place(id, 50);
    const childA = node(a).children[0], childB = node(b).children[0];
    expect(overrides(childB)).toEqual([]);
    expect(node(b).entity!.rules![0].action).toEqual({ kind: "spawn", templateId: childB });
    dispatcher.dispatchAction(styleActionFor(live(), childB, { fill: "#555" })!);
    dispatcher.dispatchAction(styleActionFor(live(), childA, { fill: "#999", opacity: .5 })!);
    dispatcher.dispatchAction(geometryActionFor(live(), a, { x: 92, width: 12 })!);
    expect(overrides(a).map(o => o.path.join(".")).sort()).toEqual(["geometry.width", "style.fill", "style.opacity"]);
    const before = serializeDocument(live());
    run({ kind: "apply", id, rootId: a });
    expect(node("template").style).toMatchObject({ fill: "#999", opacity: .5 });
    expect(node(childB).style).toMatchObject({ fill: "#555", opacity: .5 });
    expect(node(b).geometry).toMatchObject({ x: 50, width: 12 });
    expect(node(a).geometry.x).toBe(92);
    expect(overrides(a)).toEqual([]);
    expect(overrides(b)).toEqual([{ nodeId: childB, path: ["style", "fill"] }]);
    const after = serializeDocument(live());
    dispatcher.undo();
    expect(serializeDocument(live())).toEqual(before);
    dispatcher.redo();
    expect(serializeDocument(live())).toEqual(after);
    const reopened = setup(deserializeDocument(after));
    const c = reopened.place(id, 80);
    expect(reopened.node(c).geometry).toMatchObject({ x: 80, width: 12 });
    expect(reopened.node(reopened.node(c).children[0]).style.fill).toBe("#999");
    expect(reopened.overrides(c)).toEqual([]);
});

test("one field can be reverted without removing sibling edits or moving the root", () => {
    const { dispatcher, live, node, run, capture, place, overrides } = setup();
    const id = capture(), rootId = place(id);
    dispatcher.dispatchAction(styleActionFor(live(), rootId, { fill: "#000", opacity: .2 })!);
    run({ kind: "revert", id, rootId, field: { nodeId: rootId, path: ["style", "fill"] } });
    expect(node(rootId).style).toMatchObject({ fill: "#fff", opacity: .2 });
    expect(() => run({ kind: "revert", id, rootId, field: { nodeId: rootId, path: ["geometry", "x"] } })).toThrow(/no longer/);
    run({ kind: "revert", id, rootId });
    expect(node(rootId).geometry.x).toBe(25);
    expect(overrides(rootId)).toEqual([]);
});

test("a deleted source can still be placed and detached, library removal and rename are reversible", () => {
    const { dispatcher, live, node, run, capture, place } = setup();
    const id = capture();
    expect(dispatcher.dispatchAction(new DeleteNodeAction(live(), "lever")).success).toBe(true);
    expect(live().prefabs![0].instances).toHaveLength(0);
    run({ kind: "rename", id, name: "  Vault  " });
    const rootId = place(id);
    expect(node(node(rootId).children[0]).parent).toBe(rootId);
    run({ kind: "detach", id, rootId });
    expect(findPrefabInstance(live(), rootId)).toBeNull();
    const second = place(id);
    run({ kind: "remove", id });
    expect(live().prefabs).toBeUndefined();
    expect(node(second)).toBeDefined();
    expect(node(rootId)).toBeDefined();
    dispatcher.undo();
    expect(findPrefabInstance(live(), second)?.prefab.name).toBe("Vault");
});

test("invalid offsets, overlap and divergent hierarchies fail without any partial edit", () => {
    const { dispatcher, live, run, capture, place } = setup();
    const id = capture(), rootId = place(id);
    expect(() => capture("template")).toThrow(/linked/);
    expect(() => place(id, NaN)).toThrow(/offset/);
    dispatcher.dispatchAction(new AddNodeAction(live(), "core.rectangle", 0, 0, 2, 2, "#fff", "extra", rootId));
    dispatcher.dispatchAction(styleActionFor(live(), "lever", { opacity: .5 })!);
    const before = serializeDocument(live());
    expect(() => run({ kind: "apply", id, rootId: "lever" })).toThrow(/hierarchy/);
    expect(() => run({ kind: "revert", id, rootId })).toThrow(/hierarchy/);
    expect(serializeDocument(live())).toBe(before);
    run({ kind: "detach", id, rootId });
    run({ kind: "apply", id, rootId: "lever" });
    expect(live().nodes.get(rootId)?.style.opacity).toBe(1);
});

test("3D placements keep player ownership and translation local even when applying from the copy", () => {
    const { dispatcher, live, node, run, capture, place, overrides } = setup(fixture(true));
    const id = capture("player"), rootId = place(id, 7);
    expect(overrides(rootId)).toEqual([]);
    expect(node(rootId).entity?.player).toBe(false);
    dispatcher.dispatchAction(styleActionFor(live(), rootId, { opacity: .7 })!);
    run({ kind: "apply", rootId, id });
    expect(node("player").spatial3d!.transform.position.x).toBe(0);
    expect(node(rootId).spatial3d!.transform.position.x).toBe(7);
    expect(node("player").entity!.player).toBe(true);
    expect(node("player").style.opacity).toBe(.7);
});

test.each([false, true])("shared graphs spawning a child bind to each placed hierarchy in Play (3D = %s)", spatial => {
    const doc = fixture(spatial);
    doc.nodes.get("lever")!.entity = { behaviorAssetId: "shared" };
    doc.behaviorAssets = [{ id: "shared", name: "Spawn child", graph: { version: 5, enabled: true, nodes: [
        { id: "start", kind: "event", event: "start", other: "any", next: "spawn" },
        { id: "spawn", kind: "action", target: "self", action: { kind: "spawn", templateId: "template" }, next: null }
    ] } }];
    const { capture, place, live, node, overrides } = setup(doc);
    const id = capture(), a = place(id), b = place(id, 50);
    const expected = new Set(["template", node(a).children[0], node(b).children[0]]);
    expect(overrides("lever")).toEqual([]);
    const saved = deserializeDocument(serializeDocument(live()));
    if (spatial) {
        let world = world3DFrom(saved);
        for (let i = 0; i < 10; i++) world = stepWorld3D(saved, world);
        expect(new Set(world.spawns?.map(s => s.templateId))).toEqual(expected);
    } else {
        let world = worldFrom(saved);
        for (let i = 0; i < 10; i++) world = stepGameplay(saved, world, { controlled: "player", input: NO_INPUT }).world;
        expect(new Set(world.spawns?.map(s => s.templateId))).toEqual(expected);
    }
});

test("instance slots in states and animation values use the new IDs, independent of the original", () => {
    const node = fixture().nodes.get("lever")!;
    const value = { slotContent: { icon: "template" } };
    const copy = remapActorNode({ ...node, ...value, states: { on: value }, overrides: { template: value },
        track: [{ frame: 0, values: value }], channels: { icon: [{ frame: 0, values: value }] } },
        new Map([["template", "nested"]]), null);
    expect([copy, copy.states!.on, copy.overrides!.nested, copy.track![0].values,
        copy.channels!.icon[0].values].map(v => v.slotContent!.icon)).toEqual(Array(5).fill("nested"));
    expect(value.slotContent.icon).toBe("template");
});

test("applying an ambiguous external target refuses to redirect it into the copy", () => {
    const { dispatcher, capture, place, live, run } = setup();
    const id = capture(), rootId = place(id);
    expect(dispatcher.dispatchAction(contentActionFor(live(), rootId, { entity: { warpsTo: "template" } })!).success).toBe(true);
    const before = serializeDocument(live());
    expect(() => run({ kind: "apply", rootId, id })).toThrow(/external reference/);
    expect(serializeDocument(live())).toBe(before);
});

test("a 3D child gives an untransformed parent a placeable root and local offset", () => {
    const doc = fixture(true);
    delete doc.nodes.get("lever")!.spatial3d;
    const { dispatcher, live, capture, place, node, overrides, run } = setup(doc);
    const id = capture(), rootId = place(id, 7);
    expect(node("lever").spatial3d?.transform.position.x).toBe(0);
    expect(node(rootId).spatial3d?.transform.position.x).toBe(7);
    expect(overrides("lever")).toEqual([]);
    dispatcher.dispatchAction(styleActionFor(live(), rootId, { opacity: .5 })!);
    run({ kind: "apply", id, rootId });
    expect(node("lever").spatial3d?.transform.position.x).toBe(0);
    expect(node(rootId).spatial3d?.transform.position.x).toBe(7);
});

test("2D root offsets apply to states, channels and timeline motion in both directions", () => {
    const doc = fixture();
    const actor = doc.nodes.get("lever")!;
    actor.track = [{ frame: 0, values: { geometry: { x: 0 } } }, { frame: 10, values: { geometry: { x: 100 } } }];
    actor.states = { left: { geometry: { x: -2 } } };
    actor.channels = { "geometry.y": [{ frame: 0, values: { geometry: { y: 20 } } }] };
    const { dispatcher, live, capture, node, overrides, run } = setup(doc);
    const id = capture();
    const rootId = run({ kind: "place", id, offset: { x: 25, y: 6, z: 0 }, parentId: "camera" }).getCreatedRootId()!;
    expect(node(rootId).parent).toBe("camera");
    expect(node(rootId).states!.left.geometry!.x).toBe(23);
    expect(node(rootId).channels!["geometry.y"][0].values.geometry!.y).toBe(26);
    expect(applyFrame(live(), 5).nodes.get(rootId)!.geometry.x).toBe(75);
    expect(overrides(rootId)).toEqual([]);
    dispatcher.dispatchAction(styleActionFor(live(), rootId, { opacity: .5 })!);
    run({ kind: "apply", id, rootId });
    expect(node("lever").track![1].values.geometry!.x).toBe(100);
    expect(node(rootId).track![1].values.geometry!.x).toBe(125);
    expect(() => run({ kind: "place", id, parentId: rootId, offset: { x: 0, y: 0, z: 0 } })).toThrow(/Detach/);
});
