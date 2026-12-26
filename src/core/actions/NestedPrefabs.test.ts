/**
 * @module NestedPrefabs.test
 * @description Multi-level prefab editing, independent overrides, DAG expansion and hidden templates.
 */
import { createEmptyDocument } from "../document/Document";
import { prefabInstancePath, prefabOverrides } from "../document/PrefabInstances";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { ActionDispatcher } from "./ActionDispatcher";
import { AddNodeAction } from "./AddNodeAction";
import { IDENTITY_TRANSFORM_3D } from "../document/Spatial3D";
import { SetSpatial3DAction } from "./SetSpatial3DAction";
import { ReparentNodeAction } from "./ReparentNodeAction";
import { PrefabAction, PrefabCommand } from "./PrefabAction";
import { contentActionFor, styleActionFor } from "./nodeEdit";

function scene() {
    const doc = createEmptyDocument();
    for (const id of ["lamp", "car", "truck", "fleet", "bulb"]) {
        doc.nodes.set(id, { id, parent: null, children: [], type: "core.rectangle", layout: {},
            geometry: { x: 1, y: 0, width: 10, height: 10 }, style: { fill: "#fff", opacity: 1 } });
        doc.rootNodeUuids.push(id);
    }
    return doc;
}

function setup(doc = scene()) {
    const dispatcher = new ActionDispatcher(doc);
    const live = () => dispatcher.getDocument();
    const save = () => serializeDocument(live());
    const run = (command: PrefabCommand) => {
        const action = new PrefabAction(live(), command);
        if (!dispatcher.dispatchAction(action).success) throw new Error(action.getError() ?? "Dispatch failed");
        return action;
    };
    const node = (id: string) => live().nodes.get(id)!;
    const child = (id: string, i = 0) => node(id).children[i];
    const path = (id: string) => prefabInstancePath(live(), id).map(link => link.prefab.name);
    const prefab = (id: string) => live().prefabs!.find(p => p.id === id)!;
    const capture = (rootId: string) => run({ kind: "capture", rootId, name: rootId }).getPrefabId();
    const place = (id: string, parentId?: string, x = 10) =>
        run({ kind: "place", id, parentId, offset: { x, y: 0, z: 0 } }).getCreatedRootId()!;
    const edit = (id: string, style: { fill?: string; opacity?: number }) =>
        expect(dispatcher.dispatchAction(styleActionFor(live(), id, style)!).success).toBe(true);
    return { dispatcher, live, save, run, node, child, path, prefab, capture, place, edit };
}

test("capture a whole child placement, preserve parent and live overrides, then edit a nested instance after reopening", () => {
    const { capture, place, edit, run, node, child, path, save, prefab } = setup();
    const lamp = capture("lamp"), front = place(lamp, "car", 50);
    edit(front, { fill: "#bad" });
    const car = capture("car"), other = place(car);
    expect(prefab(lamp).instances).toHaveLength(1);
    expect(path(child(other))).toEqual(["car", "lamp"]);
    edit(child(other), { fill: "#123" });
    edit("lamp", { fill: "#999", opacity: .5 });
    run({ kind: "apply", id: lamp, rootId: "lamp" });
    expect(node(front).style).toMatchObject({ fill: "#bad", opacity: .5 });
    expect(node(child(other)).style).toMatchObject({ fill: "#123", opacity: .5 });
    expect(node(front).geometry.x).toBe(51);
    const again = setup(deserializeDocument(save()));
    const third = again.place(car);
    expect(again.node(again.child(third)).style).toMatchObject({ fill: "#bad", opacity: .5 });
    again.edit(front, { opacity: .3 });
    again.run({ kind: "apply", id: lamp, rootId: front });
    expect(again.node("lamp").style.opacity).toBe(.3);
    expect(again.node(child(other)).style).toMatchObject({ fill: "#123", opacity: .3 });
    again.run({ kind: "revert", id: lamp, rootId: child(other) });
    expect(again.node(child(other)).style.fill).toBe("#bad");
});

test("grow an already shared branch in a diamond, including repeated slots and all live placements, in one undo", () => {
    const { dispatcher, save, capture, place, run, edit, node, child, path } = setup();
    const lamp = capture("lamp"), car = capture("car"), truck = capture("truck"), fleet = capture("fleet"), bulb = capture("bulb");
    place(lamp, "car");
    place(lamp, "car", 20);
    place(lamp, "truck");
    place(car, "fleet");
    place(truck, "fleet");
    const other = place(fleet);
    const before = save();
    const fresh = place(bulb, child(child(other, 1)));
    expect(path(fresh)).toEqual(["fleet", "truck", "lamp", "bulb"]);
    const after = save();
    dispatcher.undo();
    expect(save()).toEqual(before);
    dispatcher.redo();
    expect(save()).toEqual(after);
    const bulbs = [child("lamp"), child(child("car")), child(child("car", 1)), child(child("truck"))];
    for (const root of ["fleet", other, place(fleet)]) {
        bulbs.push(child(child(child(root))), child(child(child(root), 1)), child(child(child(root, 1))));
    }
    expect(new Set(bulbs).size).toBe(13);
    edit(fresh, { fill: "#fa0" });
    run({ kind: "apply", id: bulb, rootId: fresh });
    for (const id of bulbs) expect(node(id).style.fill).toBe("#fa0");
    expect(() => deserializeDocument(save())).not.toThrow();
});

test("cycle rejection is atomic, detaching, unlinking and removing preserve child links and geometry", () => {
    const { save, capture, place, run, node, child, path, prefab } = setup();
    const lamp = capture("lamp"), car = capture("car"), fleet = capture("fleet");
    place(lamp, "car");
    const slot = place(car, "fleet"), other = place(fleet);
    const before = save();
    expect(() => place(fleet, child(slot))).toThrow(/cycle/);
    expect(() => run({ kind: "detach", id: car, rootId: slot })).toThrow(/containing instance/i);
    expect(save()).toEqual(before);
    run({ kind: "detach", id: fleet, rootId: other });
    expect(path(child(child(other)))).toEqual(["car", "lamp"]);
    run({ kind: "unlinkNested", id: fleet, rootId: prefab(fleet).nested![0].rootId });
    expect(path(child(slot))).toEqual(["fleet", "lamp"]);
    run({ kind: "remove", id: car });
    expect(path(child(child(other)))).toEqual(["lamp"]);
    expect(node(child(other)).geometry.x).toBe(11);
    expect(() => deserializeDocument(save())).not.toThrow();
});

test("a hidden, linked spawn template keeps visibility local on apply and revert", () => {
    const { capture, run, place, edit, node, live, prefab } = setup();
    const lamp = capture("lamp"), car = capture("car");
    place(lamp, "car");
    const rootId = run({ kind: "place", id: car, spawnTemplate: true, offset: { x: 0, y: 0, z: 0 } }).getCreatedRootId()!;
    expect(node(rootId).hidden).toBe(true);
    expect(prefabOverrides(live(), prefab(car), prefab(car).instances[1])).toEqual([]);
    edit(rootId, { opacity: .3 });
    run({ kind: "apply", id: car, rootId });
    expect(node("car").style.opacity).toBe(.3);
    expect(node("car").hidden).toBeFalsy();
    expect(node(place(car)).hidden).toBeFalsy();
    edit(rootId, { opacity: .8 });
    run({ kind: "revert", id: car, rootId });
    expect(node(rootId).hidden).toBe(true);
    expect(node(rootId).style.opacity).toBe(.3);
});

test("reject broken links, overlapping slots, duplicate sources and paths outside the saved project", () => {
    const { capture, place, save } = setup();
    place(capture("lamp"), "car");
    capture("car");
    const data = save();
    for (const path of ["../enemy.vde", "dir/../enemy.vde", "/abs.vde", "C:\\enemy.vde", "a.glb", "a//b.vde"]) {
        const doc = deserializeDocument(data);
        doc.prefabs![0].source = { path, digest: "a".repeat(64) };
        expect(() => deserializeDocument(serializeDocument(doc))).toThrow(/source/);
    }
    for (const fault of ["overlap", "id", "cycle", "duplicate"]) {
        const doc = deserializeDocument(data);
        const [a, b] = doc.prefabs!;
        const link = b.nested![0];
        if (fault === "duplicate") {
            delete b.nested;
            a.source = b.source = { path: "foo.vde", digest: "a".repeat(64) };
        } else if (fault === "overlap") b.nested!.push(link);
        else if (fault === "cycle") link.prefabId = b.id;
        else link.nodeIds[0].templateId = "missing";
        expect(() => deserializeDocument(serializeDocument(doc))).toThrow(/nested|cycle|source/i);
    }
});

test("adding a child cannot silently break a prepared Play hierarchy", () => {
    const doc = scene();
    doc.nodes.get("car")!.transform = { rotation: .45 };
    const { capture, place, run, save } = setup(doc);
    const car = capture("car"), lamp = capture("lamp");
    run({ kind: "place", id: car, spawnTemplate: true, offset: { x: 0, y: 0, z: 0 } });
    const before = save();
    expect(() => place(lamp, "car")).toThrow(/rotated or scaled/);
    expect(save()).toEqual(before);
});

test("apply new children from the second nested slot, retain their IDs and translate internal references in siblings", () => {
    const { dispatcher, live, capture, place, run, node, child, path, save, edit } = setup();
    const lamp = capture("lamp"), car = capture("car"), fleet = capture("fleet");
    place(lamp, "car");
    place(lamp, "car", 60);
    place(car, "fleet");
    const other = place(fleet);
    const source = child(child(other), 1);
    edit(child(child(other)), { fill: "#abc" });
    for (const [id, parent] of [["glass", source], ["filament", "glass"], ["pin", source]]) {
        expect(dispatcher.dispatchAction(new AddNodeAction(live(), "core.rectangle", 3, 4, 5, 6, "#aaa", id, parent)).success).toBe(true);
    }
    dispatcher.dispatchAction(contentActionFor(live(), "glass", { entity: { respawnAt: "filament" } })!);
    const before = save();
    run({ kind: "apply", id: lamp, rootId: source });
    expect(node(source).children).toEqual(["glass", "pin"]);
    expect(path("filament")).toEqual(["fleet", "car", "lamp"]);
    const ids = ["lamp", ...node("car").children, ...node(child("fleet")).children, ...node(child(other)).children];
    expect(new Set(ids.map(id => child(id))).size).toBe(7);
    for (const root of ids) {
        expect(node(child(root)).entity?.respawnAt).toBe(child(child(root)));
        expect(node(root).children).toHaveLength(2);
    }
    expect(node(child(child(other))).style.fill).toBe("#abc");
    const after = save();
    dispatcher.undo();
    expect(save()).toBe(before);
    dispatcher.redo();
    expect(save()).toBe(after);
    const restored = setup(deserializeDocument(after));
    const first = restored.child(restored.child(restored.place(fleet)));
    expect(restored.node(restored.child(first)).entity?.respawnAt).toBe(restored.child(restored.child(first)));
});

test("reparent into a newly created container, reorder and remove nested slots without breaking other links", () => {
    const { dispatcher, live, capture, place, run, node, child, path, save, prefab } = setup();
    const lamp = capture("lamp"), car = capture("car"), fleet = capture("fleet");
    const first = place(lamp, "car"), second = place(lamp, "car", 42);
    const copy = place(car, "fleet"), replica = place(fleet);
    const [a, b] = node(copy).children;
    expect(dispatcher.dispatchAction(new AddNodeAction(live(), "core.rectangle", 0, 0, 3, 3, "#fff", "bar", "car")).success).toBe(true);
    expect(dispatcher.dispatchAction(new ReparentNodeAction(live(), first, "bar")).success).toBe(true);
    run({ kind: "apply", id: car, rootId: "car" });
    expect(node(copy).children[0]).toBe(b);
    expect(node(child(copy, 1)).children).toEqual([a]);
    expect(path(a)).toEqual(["fleet", "car", "lamp"]);
    const [slot1, slot2] = prefab(car).nested!;
    run({ kind: "moveBranch", id: car, nodeId: slot1.rootId, parentId: "car", index: 0 });
    expect(node("car").children).toEqual([first, second, "bar"]);
    run({ kind: "moveBranch", id: car, nodeId: slot2.rootId, parentId: "car", index: 0 });
    expect(node(copy).children.slice(0, 2)).toEqual([b, a]);
    const before = save();
    run({ kind: "removeBranch", id: car, nodeId: slot2.rootId });
    expect(node(b)).toBeUndefined();
    expect(node(second)).toBeUndefined();
    expect(node(copy).children[0]).toBe(a);
    expect(node(child(replica)).children).toHaveLength(2);
    expect(path(a)).toEqual(["fleet", "car", "lamp"]);
    expect(prefab(lamp).instances).toHaveLength(1);
    expect(() => deserializeDocument(save())).not.toThrow();
    dispatcher.undo();
    expect(save()).toBe(before);
});

test("branch deletion guards overridden nodes, outside references and player control", () => {
    const { dispatcher, live, capture, place, run, edit, prefab, child, save } = setup();
    const lamp = capture("lamp"), car = capture("car");
    place(lamp, "car");
    const copy = place(car), target = child(copy);
    const remove = () => run({ kind: "removeBranch", id: car, nodeId: prefab(car).nested![0].rootId });
    edit(target, { fill: "#99f" });
    const before = save();
    expect(remove).toThrow(/override/);
    expect(save()).toBe(before);
    dispatcher.undo();
    dispatcher.dispatchAction(contentActionFor(live(), "truck", { entity: { respawnAt: target } })!);
    expect(remove).toThrow(/references/);
    dispatcher.undo();
    dispatcher.dispatchAction(contentActionFor(live(), target, { entity: { player: true, body: "dynamic" } })!);
    expect(remove).toThrow(/player/);
    dispatcher.undo();
    expect(remove).not.toThrow();
});

test("cannot move into a descendant, edit inside another definition, steal a placement or drop a mapped child by accident", () => {
    const { dispatcher, live, capture, place, run, prefab, save, child } = setup();
    const bulb = capture("bulb"), lamp = capture("lamp"), car = capture("car");
    place(bulb, "lamp");
    place(lamp, "car");
    const nested = prefab(car).nested![0], inner = nested.nodeIds[1].nodeId;
    expect(() => run({ kind: "moveBranch", id: car, nodeId: nested.rootId, parentId: inner, index: 0 })).toThrow(/nested|cycle/);
    expect(() => run({ kind: "removeBranch", id: car, nodeId: inner })).toThrow(/nested/);
    dispatcher.dispatchAction(new ReparentNodeAction(live(), "lamp", "car"));
    const before = save();
    expect(() => run({ kind: "apply", id: car, rootId: "car" })).toThrow(/adopt/);
    expect(save()).toBe(before);
    dispatcher.undo();
    dispatcher.dispatchAction(new ReparentNodeAction(live(), child("car"), null));
    expect(() => run({ kind: "apply", id: car, rootId: "car" })).toThrow(/left this hierarchy/);
});

test("restore local tree order independently from overrides and reject undoing an unmapped addition", () => {
    const { capture, place, child, node, live, dispatcher, run, edit, save } = setup();
    const lamp = capture("lamp"), car = capture("car");
    const a = place(lamp, "car"), b = place(lamp, "car");
    dispatcher.dispatchAction(new ReparentNodeAction(live(), b, "car", 0));
    edit(a, { fill: "#123" });
    const before = save();
    run({ kind: "restoreHierarchy", id: car, rootId: "car" });
    expect(node("car").children).toEqual([a, b]);
    expect(node(a).style.fill).toBe("#123");
    dispatcher.undo();
    expect(save()).toBe(before);
    expect(child("car")).toBe(b);
    dispatcher.dispatchAction(new AddNodeAction(live(), "core.rectangle", 0, 0, 2, 2, "#fff", "extra", "car"));
    expect(() => run({ kind: "restoreHierarchy", id: car, rootId: "car" })).toThrow(/new children/);
});

test("a template with no placements can gain linked children and still reject cycles", () => {
    const { capture, run, place, path, child } = setup();
    const car = capture("car"), lamp = capture("lamp");
    run({ kind: "detach", id: car, rootId: "car" });
    run({ kind: "nestBranch", id: car, childId: lamp, parentId: "car" });
    expect(() => run({ kind: "nestBranch", id: lamp, childId: car, parentId: "lamp" })).toThrow(/cycle/);
    expect(path(child(place(car)))).toEqual(["car", "lamp"]);
});

test("a stored prefab reference protects live branches even when its instance overrides the reference", () => {
    const { capture, place, run, live, dispatcher, prefab, save } = setup();
    const car = capture("car"), lamp = capture("lamp");
    const target = place(lamp, "car");
    dispatcher.dispatchAction(contentActionFor(live(), "truck", { entity: { respawnAt: target } })!);
    capture("truck");
    dispatcher.dispatchAction(contentActionFor(live(), "truck", { entity: { respawnAt: "bulb" } })!);
    const before = save();
    expect(() => run({ kind: "removeBranch", id: car, nodeId: prefab(car).nested![0].rootId })).toThrow(/references/);
    expect(save()).toBe(before);
});

test("a new child's external reference cannot be silently captured by its enclosing template", () => {
    const { capture, place, run, live, dispatcher, child, save } = setup();
    const car = capture("car"), lamp = capture("lamp");
    place(lamp, "car");
    const source = child(place(car));
    dispatcher.dispatchAction(new AddNodeAction(live(), "core.rectangle", 0, 0, 2, 2, "#fff", "glass", source));
    dispatcher.dispatchAction(contentActionFor(live(), "glass", { entity: { respawnAt: "car" } })!);
    const before = save();
    expect(() => run({ kind: "apply", id: lamp, rootId: source })).toThrow(/external reference/i);
    expect(save()).toBe(before);
});

test("a 2D parent cannot gain nested 3D content until its own transform has been authored", () => {
    const { capture, place, run, live, dispatcher, save } = setup();
    const car = capture("car"), lamp = capture("lamp");
    const source = place(lamp, "car");
    dispatcher.dispatchAction(new SetSpatial3DAction(live(), source, { transform: IDENTITY_TRANSFORM_3D }));
    const before = save();
    expect(() => run({ kind: "apply", id: lamp, rootId: source })).toThrow(/3D transform/);
    expect(save()).toBe(before);
    dispatcher.dispatchAction(new SetSpatial3DAction(live(), "car", { transform: IDENTITY_TRANSFORM_3D }));
    run({ kind: "apply", id: car, rootId: "car" });
    expect(() => run({ kind: "apply", id: lamp, rootId: source })).not.toThrow();
});

/** The editor supplies {} to request review before accepting any overlapping change. */
function reviewed(dispatcher: ActionDispatcher, command: PrefabCommand, choices: Record<string, string> = {}) {
    const action = new PrefabAction(dispatcher.getDocument(), command, choices);
    const result = dispatcher.dispatchAction(action);
    return { rows: action.conflicts, success: result.success, error: action.getError() };
}

test("resolve two competing fields independently and preserve unrelated local values in a single undo", () => {
    const { dispatcher, capture, place, edit, save, node } = setup();
    const id = capture("car"), other = place(id), untouched = place(id);
    edit(other, { opacity: 0.25, fill: "#ff0" });
    edit(untouched, { fill: "#abc" });
    edit("car", { opacity: 0.4, fill: "#abc" });
    const start = save();
    const command = { kind: "apply", id, rootId: "car" } as const;
    const preview = reviewed(dispatcher, command);
    expect(preview.success).toBe(false);
    expect(preview.rows).toHaveLength(2);
    const opacity = preview.rows.find(r => r.title.includes("style.opacity"))!;
    const fill = preview.rows.find(r => r.title.includes("style.fill"))!;
    expect(opacity).toMatchObject({ base: "1", local: "0.25", incoming: "0.4" });
    expect(reviewed(dispatcher, command, { [opacity.key]: "incoming", [fill.key]: "bogus" }).success).toBe(false);
    expect(save()).toEqual(start);
    expect(reviewed(dispatcher, command, { [opacity.key]: "incoming", [fill.key]: "local" }).success).toBe(true);
    expect(node(other).style).toMatchObject({ fill: "#ff0", opacity: 0.4 });
    expect(node(untouched).style).toMatchObject({ fill: "#abc", opacity: 0.4 });
    const resolved = save();
    dispatcher.undo(); expect(save()).toBe(start);
    dispatcher.redo(); expect(save()).toBe(resolved);
});

test("review a parent override first, then resolve a newly exposed conflict in its placed copy", () => {
    const { dispatcher, capture, place, edit, node, save, child, run } = setup();
    const lamp = capture("lamp"), first = place(lamp, "car");
    edit(first, { opacity: 0.6 });
    const car = capture("car"), replica = place(car);
    edit(child(replica), { opacity: 0.4 });
    edit("lamp", { opacity: 0.2 });
    const start = save();
    const command = { kind: "apply", id: lamp, rootId: "lamp" } as const;
    const parent = reviewed(dispatcher, command);
    expect(parent.rows).toHaveLength(1);
    expect(parent.rows[0].detail).toContain("lamp inside car");
    const decisions = { [parent.rows[0].key]: "incoming" };
    const placements = reviewed(dispatcher, command, decisions);
    expect(placements.success).toBe(false);
    expect(placements.rows).toHaveLength(2);
    expect(save()).toBe(start);
    expect(reviewed(dispatcher, command, { ...decisions, [placements.rows[1].key]: "local" }).success).toBe(true);
    expect(node(first).style.opacity).toBe(0.2);
    expect(node(child(replica)).style.opacity).toBe(0.4);
    run({ kind: "revert", id: car, rootId: replica });
    expect(node(child(replica)).style.opacity).toBe(0.2);
});

test("accept a removal for one changed copy and detach a protected one without losing its gameplay references", () => {
    const { dispatcher, capture, place, run, edit, child, node, prefab, save, live, path } = setup();
    const lamp = capture("lamp"), car = capture("car");
    place(lamp, "car");
    const a = place(car), b = place(car);
    const first = child(a), second = child(b);
    edit(first, { opacity: 0.25 });
    expect(dispatcher.dispatchAction(contentActionFor(live(), "truck", { entity: { respawnAt: second } })!).success).toBe(true);
    const command = { kind: "removeBranch", id: car, nodeId: prefab(car).nested![0].rootId } as const;
    const before = save();
    const { rows } = reviewed(dispatcher, command);
    expect(rows).toHaveLength(2);
    expect(rows[1].options.map(o => o.value)).toEqual(["detach"]);
    expect(reviewed(dispatcher, command, { [rows[0].key]: "remove", [rows[1].key]: "remove" }).success).toBe(false);
    expect(save()).toBe(before);
    expect(reviewed(dispatcher, command, { [rows[0].key]: "remove", [rows[1].key]: "detach" }).success).toBe(true);
    expect(node(first)).toBeUndefined();
    expect(path(a)).toEqual(["car"]);
    expect(node(b).children).toEqual([second]);
    expect(node("truck").entity?.respawnAt).toBe(second);
    expect(path(second)).toEqual([]);
    expect(() => deserializeDocument(save())).not.toThrow();
    dispatcher.undo(); expect(save()).toBe(before);
    run({ kind: "detach", id: car, rootId: a });
    expect(path(first)).toEqual(["lamp"]);
});

test("unlink a nested branch with edited descendants while allowing deletion in other parents", () => {
    const { dispatcher, capture, place, edit, node, save, child, prefab, path } = setup();
    const bulb = place(capture("bulb"), "lamp");
    const lamp = capture("lamp"), first = place(lamp, "car"), second = place(lamp, "truck");
    edit(child(first), { fill: "#abc" });
    const car = capture("car"), truck = capture("truck"), replica = place(car);
    const before = save();
    const command = { kind: "removeBranch", id: lamp, nodeId: bulb } as const;
    const { rows } = reviewed(dispatcher, command);
    expect(rows).toHaveLength(1);
    expect(reviewed(dispatcher, command, { [rows[0].key]: "detach" }).success).toBe(true);
    expect(prefab(car).nested).toBeUndefined();
    expect(path(child(first))).toEqual(["car"]);
    expect(node(child(child(replica))).style.fill).toBe("#abc");
    expect(prefab(truck).nested).toHaveLength(1);
    expect(node(second).children).toEqual([]);
    dispatcher.undo(); expect(save()).toBe(before);
});

test.each(["keep", "restore", "detach"])("resolve local child additions with %s without dropping any nodes", decision => {
    const { dispatcher, capture, place, edit, node, save, live, path } = setup();
    const id = capture("car"), copy = place(id);
    expect(dispatcher.dispatchAction(new AddNodeAction(live(), "core.rectangle", 0, 0, 2, 2, "#fff", "extra", copy)).success).toBe(true);
    edit(copy, { fill: "#111" });
    edit("car", { opacity: 0.5 });
    const command = { kind: "apply", id, rootId: "car" } as const;
    const before = save();
    const preview = reviewed(dispatcher, command);
    expect(preview.success).toBe(false);
    expect(preview.rows).toHaveLength(1);
    expect(reviewed(dispatcher, command, { [preview.rows[0].key]: decision }).success).toBe(true);
    expect(node("extra").parent).toBe(decision === "restore" ? null : copy);
    expect(node(copy).children).toEqual(decision === "restore" ? [] : ["extra"]);
    expect(node(copy).style.fill).toBe("#111");
    expect(node(copy).style.opacity).toBe(decision === "detach" ? 1 : 0.5);
    expect(path(copy)).toEqual(decision === "detach" ? [] : ["car"]);
    expect(() => deserializeDocument(save())).not.toThrow();
    dispatcher.undo(); expect(save()).toBe(before);
});

test("the same sibling move on both sides is already resolved", () => {
    const { dispatcher, capture, place, child, node, prefab, live, edit } = setup();
    const lamp = capture("lamp"), car = capture("car");
    place(lamp, "car"); place(lamp, "car");
    const copy = place(car), second = child(copy, 1);
    expect(dispatcher.dispatchAction(new ReparentNodeAction(live(), second, copy, 0)).success).toBe(true);
    edit(second, { fill: "#7fe" });
    const moved = reviewed(dispatcher, { kind: "moveBranch", id: car, nodeId: prefab(car).nested![1].rootId, parentId: "car", index: 0 });
    expect(moved).toMatchObject({ success: true, rows: [] });
    expect(child(copy)).toBe(second);
    expect(node(second).style.fill).toBe("#7fe");
});

test("a local sibling reference surviving removal offers detachment instead of leaving an unresolved target", () => {
    const { dispatcher, capture, place, child, node, live, path, prefab } = setup();
    const lamp = capture("lamp"), car = capture("car");
    place(lamp, "car"); place(lamp, "car");
    const copy = place(car), target = child(copy), actor = child(copy, 1);
    expect(dispatcher.dispatchAction(contentActionFor(live(), actor, { entity: { respawnAt: target } })!).success).toBe(true);
    const command = { kind: "removeBranch", id: car, nodeId: prefab(car).nested![0].rootId } as const;
    const { rows } = reviewed(dispatcher, command);
    expect(rows[0].options.map(o => o.value)).toEqual(["detach"]);
    expect(reviewed(dispatcher, command, { [rows[0].key]: "detach" }).success).toBe(true);
    expect(node(actor).entity?.respawnAt).toBe(target);
    expect(node(target)).toBeDefined();
    expect(path(copy)).toEqual([]);
    expect(node("car").children).toHaveLength(1);
});
