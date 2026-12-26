/** @module ExternalScenes.test @description Scene refresh, nested placement, conflict handling and cancellation. */
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { styleActionFor } from "../core/actions/nodeEdit";
import { PrefabAction, PrefabCommand } from "../core/actions/PrefabAction";
import { ReparentNodeAction } from "../core/actions/ReparentNodeAction";
import { createEmptyDocument } from "../core/document/Document";
import { Node } from "../core/document/Node";
import { findPrefabInstance } from "../core/document/PrefabInstances";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { ExternalSceneMonitor } from "./ExternalScenes";
import { SceneConflict, UnlinkSceneAction } from "./SceneTransfer";

const active = () => true;
const path = "props/Box.vde";
function box(id: string): Node {
    return { id, type: "core.rectangle", parent: null, children: [], layout: {},
        geometry: { x: 0, y: 0, width: 12, height: 12 }, style: { fill: "#888", opacity: 1 } };
}
function file(revision: string, children: Record<string, string[]> = { box: ["lid"] }, rootId = "box") {
    const source = createEmptyDocument();
    source.metadata.project_name = "Box";
    source.rootNodeUuids = [rootId];
    const root = { ...box(rootId), children: children[rootId] ?? [] };
    for (const [parent, siblings] of Object.entries(children)) {
        for (const id of siblings) source.nodes.set(id, { ...box(id), parent, children: children[id] ?? [] });
    }
    if (revision !== "a") {
        root.geometry.x = 90;
        root.style = { fill: "#fff", opacity: 0.8 };
    }
    source.nodes.set(rootId, root);
    return { content: serializeDocument(source), digest: revision.repeat(64), stamp: revision };
}

async function harness() {
    const host = createEmptyDocument();
    host.rootNodeUuids = ["room", "barn", "camp"];
    for (const id of host.rootNodeUuids) host.nodes.set(id, box(id));
    const dispatcher = new ActionDispatcher(host);
    const state = { disk: file("a"), current: true };
    const api = {
        pickProjectScene: jest.fn(async () => path as string | null),
        readProjectScene: jest.fn(async () => state.disk),
        projectSourceStamps: jest.fn(async () => [state.disk.stamp])
    };
    const refresh = jest.fn();
    const monitor = new ExternalSceneMonitor(dispatcher, api, "/game/Game.vde", () => state.current, refresh);
    const id = (await monitor.link(active))!;
    function run(command: PrefabCommand) {
        const action = new PrefabAction(dispatcher.getDocument(), command);
        expect(dispatcher.dispatchAction(action).success).toBe(true);
        return action;
    }
    const serialize = () => serializeDocument(dispatcher.getDocument());
    const prefab = () => dispatcher.getDocument().prefabs!.find(p => p.id === id)!;
    return { dispatcher, state, api, refresh, monitor, id, run, serialize, prefab };
}

async function review(request: Promise<unknown>) {
    try { await request; }
    catch (error) {
        if (error instanceof SceneConflict) return error;
        throw error;
    }
    throw new Error("Expected a conflict review");
}

function keepLocal(issue: SceneConflict) {
    return issue.resolve(Object.fromEntries(issue.rows.map(row => [row.key, "local"])));
}

test("a linked edit updates nested and direct placements atomically and keeps overrides and local names", async () => {
    const { dispatcher, state, api, monitor, id, run, serialize, prefab } = await harness();
    expect(api.readProjectScene).toHaveBeenCalledWith("/game/Game.vde", path);
    expect(deserializeDocument(serialize()).prefabs![0].source).toEqual({ path, digest: state.disk.digest });
    run({ kind: "rename", id, name: "Shared crate" });
    const offset = { x: 14, y: 23, z: 0 };
    const inner = run({ kind: "place", id, offset, parentId: "room" }).getCreatedRootId()!;
    const outer = run({ kind: "capture", rootId: "room", name: "Room" }).getPrefabId();
    const direct = run({ kind: "place", id, offset }).getCreatedRootId()!;
    const edit = styleActionFor(dispatcher.getDocument(), inner, { opacity: 0.4 })!;
    expect(dispatcher.dispatchAction(edit).success).toBe(true);
    const before = serialize();
    await monitor.poll();
    expect(api.readProjectScene).toHaveBeenCalledTimes(1);
    state.disk = file("b");
    await monitor.poll();
    expect(serialize()).toBe(before);
    expect(monitor.status(id)).toMatchObject({ error: true, conflicts: 1, canKeep: true });
    const conflict = await review(monitor.sync(id, active));
    expect(conflict.rows[0]).toMatchObject({ base: "1", local: "0.4", incoming: "0.8" });
    await keepLocal(conflict);
    expect(monitor.status(id)).toEqual({ error: false, message: "Up to date" });
    expect(prefab()).toMatchObject({ name: "Shared crate", source: { path, digest: state.disk.digest } });
    const doc = dispatcher.getDocument();
    expect(doc.nodes.get(direct)).toMatchObject({ style: { fill: "#fff", opacity: 0.8 }, geometry: { x: 14, y: 23 } });
    expect(doc.nodes.get(inner)).toMatchObject({ parent: "room", style: { fill: "#fff", opacity: 0.4 }, geometry: { x: 14, y: 23 } });
    const parent = doc.prefabs!.find(p => p.id === outer)!;
    expect(parent.nodes.find(n => n.id === inner)!.style).toMatchObject({ fill: "#fff", opacity: 0.8 });
    const after = serialize();
    dispatcher.undo();
    expect(serialize()).toBe(before);
    dispatcher.redo();
    expect(serialize()).toBe(after);
    expect(dispatcher.dispatchAction(new UnlinkSceneAction(doc, id)).success).toBe(true);
    expect(prefab().source).toBeUndefined();
    expect(prefab().instances[0].rootId).toBe(direct);
    dispatcher.undo();
    expect(serialize()).toBe(after);
});

test("Undo retains a local snapshot through unchanged, touched and temporarily missing files until explicit sync", async () => {
    const { dispatcher, state, api, monitor, id, serialize } = await harness();
    const before = serialize();
    state.disk = file("b");
    await monitor.poll();
    const synced = serialize();
    dispatcher.undo();
    await monitor.poll();
    expect(api.readProjectScene).toHaveBeenCalledTimes(2);
    state.disk.stamp = "unavailable";
    api.readProjectScene.mockRejectedValueOnce(new Error("Missing file"));
    await monitor.poll();
    expect(monitor.status(id)).toEqual({ error: true, message: "Missing file" });
    state.disk.stamp = "touched";
    await monitor.poll();
    expect(serialize()).toBe(before);
    expect(monitor.status(id)?.message).toMatch(/snapshot/);
    await monitor.sync(id, active);
    expect(serialize()).toBe(synced);
});

test("failed imports and a replaced root retain the last working snapshot and do not keep parsing bad files", async () => {
    const { dispatcher, state, api, monitor, id, serialize, prefab } = await harness();
    const before = serialize(), checkpoint = dispatcher.getHistoryCheckpoint();
    await expect(monitor.link(active)).rejects.toThrow(/already linked/);
    state.disk = { ...file("b"), content: "{" };
    await monitor.poll();
    expect(monitor.status(id)?.error).toBe(true);
    await monitor.poll();
    expect(api.readProjectScene).toHaveBeenCalledTimes(3);
    state.disk = file("c", {}, "other");
    await monitor.poll();
    expect(monitor.status(id)?.message).toMatch(/original root/);
    expect(serialize()).toBe(before);
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);
    state.disk = file("d");
    await monitor.poll();
    expect(prefab().source!.digest).toBe(state.disk.digest);
    expect(monitor.status(id)?.error).toBe(false);
});

test("relink verifies compatibility and never changes the original link on cancel or failure", async () => {
    const { dispatcher, state, api, monitor, id, serialize, prefab } = await harness();
    const before = serialize();
    api.pickProjectScene.mockResolvedValueOnce(null);
    expect(await monitor.link(active, id)).toBeNull();
    api.pickProjectScene.mockResolvedValue("Box.vde");
    state.disk = file("b", {}, "new-box");
    await expect(monitor.link(active, id)).rejects.toThrow(/original root/);
    expect(serialize()).toBe(before);
    expect(monitor.status(id)?.error).toBe(false);
    state.disk = file("b", { box: ["lid", "knob"] });
    expect(await monitor.link(active, id)).toBe(id);
    expect(prefab().source!.path).toBe("Box.vde");
    expect(prefab().nodes).toHaveLength(3);
    expect(monitor.status(id)?.message).toContain("1 added");
    dispatcher.undo();
    expect(serialize()).toBe(before);
});

test("late reads cannot write into a replacement project, a newer edit, a closed picker or a paused monitor", async () => {
    const { state, api, monitor, id, serialize, run, prefab } = await harness();
    const before = serialize();
    state.disk = file("b");
    const pending = monitor.sync(id, active);
    state.current = false;
    await expect(pending).rejects.toThrow(/changed/);
    expect(serialize()).toBe(before);
    state.current = true;
    const next = monitor.sync(id, active);
    run({ kind: "rename", id, name: "Mine" });
    await expect(next).rejects.toThrow(/changed/);
    const renamed = serialize();
    let open = true;
    const choosing = monitor.link(() => open, id);
    open = false;
    await expect(choosing).rejects.toThrow(/changed/);
    const checking = monitor.poll();
    monitor.cancelPending();
    await checking;
    expect(serialize()).toBe(renamed);
    expect(api.readProjectScene).toHaveBeenCalledTimes(3);
    await monitor.poll();
    expect(prefab()).toMatchObject({ name: "Mine", source: { path, digest: state.disk.digest } });
});

test("an in-flight file update waits for an active edit and cannot clear the redo stack after Undo", async () => {
    const { dispatcher, state, api, monitor, id, serialize } = await harness();
    const before = serialize();
    state.disk = file("b");
    let idle = true;
    api.readProjectScene.mockImplementationOnce(async () => {
        idle = false;
        return state.disk;
    });
    await monitor.poll(() => idle);
    expect(serialize()).toBe(before);
    expect(monitor.status(id)?.error).toBe(false);
    await monitor.poll();
    const synced = serialize();
    state.disk = file("c");
    api.readProjectScene.mockImplementationOnce(async () => {
        dispatcher.undo();
        return state.disk;
    });
    await monitor.poll();
    expect(serialize()).toBe(before);
    dispatcher.redo();
    expect(serialize()).toBe(synced);
});

test("structural edits cross shared parent definitions and retain live IDs, placement, overrides and local targets", async () => {
    const { dispatcher, state, monitor, id, run, serialize } = await harness();
    const live = () => dispatcher.getDocument();
    const node = (id: string) => live().nodes.get(id)!;
    const capture = (rootId: string) => run({ kind: "capture", name: rootId, rootId }).getPrefabId();
    const place = (id: string, parentId?: string, spawnTemplate = false) =>
        run({ kind: "place", id, parentId, spawnTemplate, offset: { x: 34, y: 0, z: 0 } }).getCreatedRootId()!;
    const front = place(id, "room");
    const frontLid = node(front).children[0];
    expect(dispatcher.dispatchAction(styleActionFor(live(), frontLid, { fill: "#a70" })!).success).toBe(true);
    const room = capture("room");
    const back = place(id, "barn"), barn = capture("barn"), camp = capture("camp");
    place(room, "camp");
    place(barn, "camp");
    const next = place(camp), hidden = place(camp, undefined, true);
    const nested = (parent: string) => node(parent).children.map(id => node(id).children[0]);
    const direct = place(id);
    const boxes = [direct, front, back, ...nested("camp"), ...nested(next), ...nested(hidden)];
    const lids = boxes.map(id => node(id).children[0]);
    expect(new Set(lids).size).toBe(9);
    expect(dispatcher.dispatchAction(styleActionFor(live(), lids[5], { opacity: .55 })!).success).toBe(true);
    const before = serialize();
    const added = file("b", { box: ["knob", "hinge"], hinge: ["lid"] });
    const changed = deserializeDocument(added.content);
    changed.nodes.get("lid")!.style = { fill: "#1eb", opacity: .75 };
    changed.nodes.get("lid")!.entity = { respawnAt: "knob" };
    state.disk = { ...added, content: serializeDocument(changed) };
    await monitor.poll();
    expect(serialize()).toBe(before);
    await keepLocal(await review(monitor.sync(id, active)));
    expect(monitor.status(id)?.message).toContain("2 added · 1 reparented");
    const hinges: string[] = [], knobs: string[] = [];
    for (const [i, boxId] of boxes.entries()) {
        const [knob, hinge] = node(boxId).children;
        hinges.push(hinge);
        knobs.push(knob);
        expect(node(boxId).geometry.x).toBe(34);
        expect(node(hinge).children).toEqual([lids[i]]);
        expect(node(lids[i])).toMatchObject({
            parent: hinge,
            style: { fill: i % 2 ? "#a70" : "#1eb", opacity: i === 5 ? .55 : .75 },
            entity: { respawnAt: knob }
        });
        expect(findPrefabInstance(live(), knob)?.prefab.id).toBe(id);
    }
    expect(new Set([...hinges, ...knobs]).size).toBe(18);
    expect(node(hidden).hidden).toBe(true);
    const after = serialize();
    dispatcher.undo();
    expect(serialize()).toBe(before);
    dispatcher.redo();
    expect(serialize()).toBe(after);
    expect(deserializeDocument(after).nodes.size).toBe(live().nodes.size);

    state.disk = file("c", { box: ["hinge", "knob"], hinge: ["lid"] });
    await keepLocal(await review(monitor.sync(id, active)));
    expect(monitor.status(id)?.message).toContain("1 child list reordered");
    for (const [i, boxId] of boxes.entries()) expect(node(boxId).children).toEqual([hinges[i], knobs[i]]);
    const reordered = serialize();
    state.disk = file("d");
    await monitor.poll();
    expect(monitor.status(id)?.message).toContain("2 removed · 1 reparented");
    for (const [i, boxId] of boxes.entries()) {
        expect(node(boxId).children).toEqual([lids[i]]);
        expect(node(lids[i]).parent).toBe(boxId);
        expect(live().nodes.has(hinges[i])).toBe(false);
        expect(live().nodes.has(knobs[i])).toBe(false);
    }
    const restored = deserializeDocument(serialize());
    expect(restored.prefabs!.map(p => p.nodes.length)).toEqual([2, 3, 3, 7]);
    dispatcher.undo();
    expect(serialize()).toBe(reordered);
});

test("removing an overridden child in any placement blocks the entire revision until the conflict is resolved", async () => {
    const { dispatcher, state, monitor, id, run, serialize } = await harness();
    const child = () => {
        const root = run({ kind: "place", id, offset: { x: 20, y: 0, z: 0 } }).getCreatedRootId()!;
        return dispatcher.getDocument().nodes.get(root)!.children[0];
    };
    const first = child(), last = child();
    const edit = styleActionFor(dispatcher.getDocument(), last, { opacity: .25 })!;
    expect(dispatcher.dispatchAction(edit).success).toBe(true);
    const before = serialize(), checkpoint = dispatcher.getHistoryCheckpoint();
    state.disk = file("b", {});
    await monitor.poll();
    expect(monitor.status(id)?.error).toBe(true);
    expect(serialize()).toBe(before);
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);
    dispatcher.undo();
    await monitor.sync(id, active);
    expect(monitor.status(id)?.message).toContain("1 removed");
    expect(dispatcher.getDocument().nodes.has(first)).toBe(false);
    expect(dispatcher.getDocument().nodes.has(last)).toBe(false);
});

test("Undo during a batch of structural updates stops later links from clearing the user's redo history", async () => {
    const { dispatcher, state, monitor, id, run, api, serialize } = await harness();
    api.pickProjectScene.mockResolvedValueOnce("props/Spare.vde");
    const other = (await monitor.link(active))!;
    const before = serialize();
    run({ kind: "rename", id, name: "Locally renamed" });
    const renamed = serialize();
    state.disk = file("b", { box: ["lid", "knob"] });
    api.projectSourceStamps.mockResolvedValue(["b", "b"]);
    api.readProjectScene.mockImplementationOnce(async () => {
        dispatcher.undo();
        return state.disk;
    });
    await monitor.poll();
    expect(serialize()).toBe(before);
    expect(api.readProjectScene).toHaveBeenCalledTimes(3);
    dispatcher.redo();
    expect(serialize()).toBe(renamed);
    await monitor.poll();
    for (const linked of [id, other]) expect(monitor.status(linked)?.message).toContain("1 added");
});

test("dismiss one revision, retry manually and reject stale choices after file, project, history or selection changes", async () => {
    const { dispatcher, state, api, monitor, id, run, serialize } = await harness();
    const copy = run({ kind: "place", id, offset: { x: 24, y: 0, z: 0 } }).getCreatedRootId()!;
    dispatcher.dispatchAction(styleActionFor(dispatcher.getDocument(), copy, { fill: "#351", opacity: .2 })!);
    const original = serialize(), checkpoint = dispatcher.getHistoryCheckpoint();
    state.disk = file("b", { box: ["lid", "foot"] });
    await monitor.poll();
    expect(monitor.status(id)).toMatchObject({ error: true, canKeep: true, conflicts: 2 });
    await monitor.keep(id, active);
    expect(monitor.status(id)?.message).toMatch(/snapshot/);
    state.disk.stamp = "touched";
    await monitor.poll();
    expect(monitor.status(id)?.message).toMatch(/snapshot/);
    expect(serialize()).toBe(original);
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);

    const fileReview = await review(monitor.sync(id, active));
    expect(monitor.status(id)?.conflicts).toBe(2);
    state.disk = file("c", { box: ["lid", "foot", "hinge"] });
    await expect(keepLocal(fileReview)).rejects.toThrow(/file changed/);
    expect(serialize()).toBe(original);

    let selected = true;
    const closed = await review(monitor.sync(id, () => selected));
    selected = false;
    const reads = api.readProjectScene.mock.calls.length;
    await expect(keepLocal(closed)).rejects.toThrow(/changed/);
    expect(api.readProjectScene).toHaveBeenCalledTimes(reads);

    const replaced = await review(monitor.sync(id, active));
    state.current = false;
    await expect(keepLocal(replaced)).rejects.toThrow(/changed/);
    state.current = true;

    const edited = await review(monitor.sync(id, active));
    const pending = keepLocal(edited);
    run({ kind: "rename", id, name: "Renamed" });
    const renamed = serialize();
    await expect(pending).rejects.toThrow(/changed/);
    expect(serialize()).toBe(renamed);

    const retry = await review(monitor.sync(id, active));
    const missing = await review(retry.resolve({ [retry.rows[0].key]: "incoming" }));
    expect(serialize()).toBe(renamed);
    await missing.resolve(Object.fromEntries(missing.rows.map(row => [row.key,
        row.title.includes("fill") ? "incoming" : "local"])));
    const result = dispatcher.getDocument().nodes.get(copy)!;
    expect(result.style).toMatchObject({ fill: "#fff", opacity: .2 });
    expect(result.geometry.x).toBe(24);
    expect(result.children).toHaveLength(3);
    dispatcher.undo();
    expect(serialize()).toBe(renamed);
    await monitor.poll();
    expect(serialize()).toBe(renamed);
    expect(dispatcher.canRedo()).toBe(true);
});

test("review retains one edited copy as independent and accepts removal on another without losing unrelated nodes", async () => {
    const { dispatcher, state, monitor, id, run, serialize, prefab } = await harness();
    const place = () => run({ kind: "place", id, offset: { x: 0, y: 0, z: 0 } }).getCreatedRootId()!;
    const first = place(), second = place();
    const child = (root: string) => dispatcher.getDocument().nodes.get(root)!.children[0];
    const kept = child(first), deleted = child(second);
    for (const id of [kept, deleted]) dispatcher.dispatchAction(styleActionFor(dispatcher.getDocument(), id, { opacity: .3 })!);
    const before = serialize();
    state.disk = file("b", {});
    await monitor.poll();
    expect(serialize()).toBe(before);
    const issue = await review(monitor.sync(id, active));
    expect(issue.rows).toHaveLength(2);
    await issue.resolve({ [issue.rows[0].key]: "detach", [issue.rows[1].key]: "remove" });
    const doc = dispatcher.getDocument();
    expect(prefab().instances.map(b => b.rootId)).toEqual([second]);
    expect(doc.nodes.get(first)?.children).toEqual([kept]);
    expect(doc.nodes.get(kept)?.style.opacity).toBe(.3);
    expect(doc.nodes.get(second)?.children).toEqual([]);
    expect(doc.nodes.has(deleted)).toBe(false);
    dispatcher.undo();
    expect(serialize()).toBe(before);
});

test("an external branch insertion can preserve a new local child as an independent root", async () => {
    const { dispatcher, state, monitor, id, run, serialize } = await harness();
    const copy = run({ kind: "place", id, offset: { x: 10, y: 0, z: 0 } }).getCreatedRootId()!;
    expect(dispatcher.dispatchAction(new ReparentNodeAction(dispatcher.getDocument(), "camp", copy, 0)).success).toBe(true);
    const before = serialize();
    state.disk = file("b", { box: ["lid", "knob"] });
    const issue = await review(monitor.sync(id, active));
    expect(issue.rows[0].options.map(o => o.value)).toEqual(expect.arrayContaining(["restore", "detach"]));
    await issue.resolve({ [issue.rows[0].key]: "restore" });
    const after = dispatcher.getDocument();
    expect(after.nodes.get(copy)?.children).toHaveLength(2);
    expect(after.rootNodeUuids).toContain("camp");
    expect(after.nodes.get("camp")?.parent).toBeNull();
    dispatcher.undo();
    expect(serialize()).toBe(before);
});

test("keep snapshot refuses changed bytes, skips an incompatible revision and resumes for the next edit", async () => {
    const { dispatcher, state, monitor, id, serialize, prefab } = await harness();
    const before = serialize(), checkpoint = dispatcher.getHistoryCheckpoint();
    state.disk = file("b", {}, "other");
    await monitor.poll();
    expect(monitor.status(id)?.canKeep).toBe(true);
    state.disk = file("c", {}, "other");
    await expect(monitor.keep(id, active)).rejects.toThrow(/file changed/);
    await monitor.poll();
    await monitor.keep(id, active);
    expect(monitor.status(id)?.error).toBe(false);
    expect(serialize()).toBe(before);
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);
    state.disk = file("d");
    await monitor.poll();
    expect(prefab().source?.digest).toBe(state.disk.digest);
});
