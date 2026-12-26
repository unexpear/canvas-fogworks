/** @module ExternalScenes.test @description Scene refresh, nested placement, conflict handling and cancellation. */
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { styleActionFor } from "../core/actions/nodeEdit";
import { PrefabAction, PrefabCommand } from "../core/actions/PrefabAction";
import { createEmptyDocument } from "../core/document/Document";
import { Node } from "../core/document/Node";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { ExternalSceneMonitor } from "./ExternalScenes";
import { UnlinkSceneAction } from "./SceneTransfer";

const active = () => true;
const path = "props/Box.vde";
function box(id: string): Node {
    return { id, type: "core.rectangle", parent: null, children: [], layout: {},
        geometry: { x: 0, y: 0, width: 12, height: 12 }, style: { fill: "#888", opacity: 1 } };
}
function file(revision: string, child = true) {
    const source = createEmptyDocument();
    source.metadata.project_name = "Box";
    source.rootNodeUuids = ["box"];
    const root = box("box");
    if (child) {
        root.children.push("lid");
        source.nodes.set("lid", { ...box("lid"), parent: "box" });
    }
    if (revision !== "a") {
        root.geometry.x = 90;
        root.style = { fill: "#fff", opacity: 0.8 };
    }
    source.nodes.set("box", root);
    return { content: serializeDocument(source), digest: revision.repeat(64), stamp: revision };
}

async function harness() {
    const host = createEmptyDocument();
    host.nodes.set("room", box("room"));
    host.rootNodeUuids = ["room"];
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

test("failed imports and structural changes retain the last working snapshot and do not keep parsing bad files", async () => {
    const { dispatcher, state, api, monitor, id, serialize, prefab } = await harness();
    const before = serialize(), checkpoint = dispatcher.getHistoryCheckpoint();
    await expect(monitor.link(active)).rejects.toThrow(/already linked/);
    state.disk = { ...file("b"), content: "{" };
    await monitor.poll();
    expect(monitor.status(id)?.error).toBe(true);
    await monitor.poll();
    expect(api.readProjectScene).toHaveBeenCalledTimes(3);
    state.disk = file("c", false);
    await monitor.poll();
    expect(monitor.status(id)?.message).toMatch(/hierarchy/);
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
    state.disk = file("b", false);
    await expect(monitor.link(active, id)).rejects.toThrow(/hierarchy/);
    expect(serialize()).toBe(before);
    expect(monitor.status(id)?.error).toBe(false);
    state.disk = file("b");
    expect(await monitor.link(active, id)).toBe(id);
    expect(prefab().source!.path).toBe("Box.vde");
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
