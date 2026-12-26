/** @module SceneTransfer.test @description Portable scene dependency closure, isolated identifiers and atomic undo. */
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { PrefabAction } from "../core/actions/PrefabAction";
import { TransactionAction } from "../core/actions/TransactionAction";
import { createEmptyDocument, ProjectDocument } from "../core/document/Document";
import { restMesh } from "../core/document/Mesh";
import { Node } from "../core/document/Node";
import { deserializeDocument, serializeDocument } from "../core/document/Serializer";
import { IDENTITY_TRANSFORM_3D } from "../core/document/Spatial3D";
import { exportPrefabScene, ImportSceneAction } from "./SceneTransfer";

function rectangle(id: string): Node {
    return { id, type: "core.rectangle", parent: null, children: [], layout: {},
        geometry: { x: 0, y: 0, width: 16, height: 16 }, style: { fill: "#fff", opacity: 1 } };
}

function fixture() {
    const doc = createEmptyDocument();
    doc.metadata.project_name = "Moving cart";
    doc.rootNodeUuids = ["cart"];
    doc.nodes.set("cart", {
        ...rectangle("cart"), children: ["wheel"], entity: { behaviorAssetId: "drive" },
        style: { fill: "$paint", opacity: 1 },
        animation: { initial: "run", states: [{ name: "run", clip: "rolling" }], transitions: [], driver: "wheel" },
        spatial3d: { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "body", materialAssetIds: ["red"] } }
    });
    doc.nodes.set("wheel", { ...rectangle("wheel"), parent: "cart", type: "core.tilemap",
        tilemap: { tilesetId: "road", tileWidth: 16, tileHeight: 16, cols: 1, rows: 1, tiles: [0] } });
    doc.tilesets = [{ id: "road", name: "Road", src: "data:image/png;base64,AAAA",
        sheet: { columns: 1, tileWidth: 16, tileHeight: 16, spacing: 0, margin: 0 }, offsetX: 0, offsetY: 0, tiles: [] }];
    doc.timeline = { fps: 24, frames: 12 };
    doc.clips = [{ name: "rolling", from: 0, to: 11 }, { name: "idle", from: 0, to: 3 }];
    doc.variables = {
        paint: { type: "color", value: "#f00", modes: { dark: "$night" } },
        night: { type: "color", value: "#d00" }, unused: { type: "color", value: "#000" }
    };
    doc.assets3d = [
        { id: "body", kind: "mesh", source: "art/cart.glb" },
        { id: "red", kind: "material", source: "art/donor.glb#material-0" },
        { id: "donor", kind: "mesh", source: "art/donor.glb" },
        { id: "spare", kind: "mesh", source: "art/spare.glb" }
    ];
    doc.behaviorAssets = [{ id: "drive", name: "Drive", graph: { version: 5, enabled: true, nodes: [
        { id: "start", kind: "event", event: "spawn", other: "any", next: "call" },
        { id: "call", kind: "call", functionId: "init", inputs: [], outputs: [], next: null }
    ] } }];
    doc.gameplayVariables = [
        { id: "fuel", scope: "entity", type: "number", initial: 0 },
        { id: "fuel", scope: "game", type: "number", initial: 100 }
    ];
    doc.behaviorFunctions = [
        { id: "init", name: "Initialize", inputs: [], outputs: [], locals: [], entry: "call", nodes: [
            { id: "call", kind: "call", functionId: "refill", inputs: [], outputs: [], next: "done" },
            { id: "done", kind: "return", values: [] }
        ] },
        { id: "refill", name: "Refill", inputs: [], outputs: [], locals: [], entry: "set", nodes: [
            { id: "set", kind: "assign", scope: "entity", variable: "fuel", operation: "set", value: { kind: "literal", value: 5 }, next: "done" },
            { id: "done", kind: "return", values: [] }
        ] }
    ];
    return doc;
}

test("one undoable import merges only reachable dependencies and leaves identically named live nodes alone", () => {
    const source = fixture(), host = createEmptyDocument();
    host.nodes.set("cart", rectangle("cart"));
    host.rootNodeUuids = ["cart"];
    host.assets3d = [{ kind: "mesh", source: "art/cart.glb", id: "body" }];
    host.activeTheme = "dark";
    host.background = "#aba";
    host.gameplayVariables = [{ id: "fuel", scope: "game", type: "number", initial: 12 }];
    const before = serializeDocument(host);
    const dispatcher = new ActionDispatcher(host);
    const action = new ImportSceneAction(host, serializeDocument(source));
    expect(action.hasRelativeAssets).toBe(true);
    expect(dispatcher.dispatchAction(action).success).toBe(true);
    const merged = dispatcher.getDocument();
    expect([...merged.nodes.values()]).toEqual([rectangle("cart")]);
    expect(merged.rootNodeUuids).toEqual(["cart"]);
    expect(merged.activeTheme).toBe("dark");
    expect(merged.prefabs).toEqual([{ id: action.prefabId, name: "Moving cart", rootId: "cart", nodes: [...source.nodes.values()], instances: [] }]);
    expect(merged.assets3d).toEqual(source.assets3d!.slice(0, 3));
    expect(merged.clips).toEqual([source.clips![0]]);
    expect(merged.timeline).toEqual(source.timeline);
    expect(merged.tilesets).toEqual(source.tilesets);
    expect(Object.keys(merged.variables)).toEqual(["paint", "night"]);
    expect(merged.behaviorAssets).toEqual(source.behaviorAssets);
    expect(merged.behaviorFunctions).toEqual(source.behaviorFunctions);
    expect(merged.gameplayVariables).toEqual([{ id: "fuel", scope: "game", type: "number", initial: 12 }, source.gameplayVariables![0]]);
    const serialized = serializeDocument(merged);
    dispatcher.undo();
    expect(serializeDocument(dispatcher.getDocument())).toEqual(before);
    dispatcher.redo();
    expect(serializeDocument(dispatcher.getDocument())).toEqual(serialized);
    const exported = deserializeDocument(exportPrefabScene(dispatcher.getDocument(), action.prefabId));
    expect(exported.rootNodeUuids).toEqual(["cart"]);
    expect(exported.nodes).toEqual(source.nodes);
    expect(exported.prefabs).toBeUndefined();
    expect(exported.background).toBeUndefined();
    expect(exported.gameplayVariables).toEqual([source.gameplayVariables![0]]);
    expect(exported.assets3d).toEqual(merged.assets3d);
    expect(exported.behaviorFunctions).toEqual(source.behaviorFunctions);
    const second = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(exported));
    expect(dispatcher.dispatchAction(second).success).toBe(true);
    expect(dispatcher.getDocument().prefabs?.map(item => item.name)).toEqual(["Moving cart", "Moving cart (2)"]);
    expect(dispatcher.getDocument().assets3d).toHaveLength(3);
    expect(dispatcher.getDocument().behaviorFunctions).toHaveLength(2);
});

test.each<[string, (doc: ProjectDocument) => void]>([
    ["3D asset", doc => { doc.assets3d![0].source = "changed.glb"; }],
    ["design token", doc => { doc.variables.night.value = "#fff"; }],
    ["behavior function", doc => { doc.behaviorFunctions![1].name = "Other"; }],
    ["behavior asset", doc => { doc.behaviorAssets![0].name = "Other"; }],
    ["gameplay variable", doc => { doc.gameplayVariables![0].initial = 50; }],
    ["tileset", doc => { doc.tilesets![0].name = "Other"; }],
    ["animation clip", doc => { doc.clips![0].to = 6; }],
    ["timeline", doc => { doc.timeline!.fps = 30; }]
])("a conflicting %s refuses every change before touching history", (label, change) => {
    const host = fixture(), incoming = serializeDocument(host);
    change(host);
    const before = serializeDocument(host);
    const dispatcher = new ActionDispatcher(host);
    const action = new ImportSceneAction(host, incoming);
    expect(dispatcher.dispatchAction(action).success).toBe(false);
    expect(action.error).toContain(label);
    expect(serializeDocument(dispatcher.getDocument())).toBe(before);
    expect(dispatcher.undo()).toBeNull();
});

test("review combines project and incoming definitions by key and commits all dependencies only after a full decision", () => {
    const host = fixture(), source = fixture();
    source.assets3d![0].source = "new-model.glb";
    source.variables.paint.value = "#0df";
    source.behaviorAssets![0].name = "Drive 2";
    source.behaviorFunctions![0].name = "Initialize 2";
    source.gameplayVariables![0].initial = 45;
    source.clips![0].to = 9;
    source.tilesets![0].name = "Highway";
    const dispatcher = new ActionDispatcher(host);
    const incoming = serializeDocument(source), before = serializeDocument(host);
    const attempt = (choices: Record<string, string>) => {
        const action = new ImportSceneAction(dispatcher.getDocument(), incoming, undefined, choices);
        dispatcher.dispatchAction(action);
        return action;
    };
    const rows = attempt({}).conflicts;
    expect(rows).toHaveLength(7);
    expect(new Set(rows.map(row => row.key)).size).toBe(7);
    expect(rows.find(r => r.title.includes("paint"))).toMatchObject({
        local: expect.stringContaining("#f00"), incoming: expect.stringContaining("#0df")
    });
    const choice = Object.fromEntries(rows.map(row => [
        row.key, /3D asset|design token|behavior asset|gameplay variable/.test(row.title) ? "incoming" : "local"
    ]));
    expect(attempt({ ...choice, [rows[0].key]: "invalid" }).error).toMatch(/1 unresolved/);
    expect(serializeDocument(dispatcher.getDocument())).toBe(before);
    expect(dispatcher.undo()).toBeNull();
    expect(attempt(choice).error).toBeUndefined();
    const result = dispatcher.getDocument();
    expect(result.assets3d![0].source).toBe("new-model.glb");
    expect(result.variables.paint.value).toBe("#0df");
    expect(result.behaviorAssets![0].name).toBe("Drive 2");
    expect(result.behaviorFunctions![0].name).toBe("Initialize");
    expect(result.gameplayVariables![0].initial).toBe(45);
    expect(result.clips![0].to).toBe(11);
    expect(result.tilesets![0].name).toBe("Road");
    expect(result.prefabs).toHaveLength(1);
    const after = serializeDocument(result);
    dispatcher.undo();
    expect(serializeDocument(dispatcher.getDocument())).toBe(before);
    dispatcher.redo();
    expect(serializeDocument(dispatcher.getDocument())).toBe(after);
});

test("resolution cannot strand a material, switch an asset kind or break an unplaced prefab’s binding", () => {
    const host = createEmptyDocument(), source = fixture();
    host.assets3d = [{ id: "donor", kind: "mesh", source: "art/local.glb" }];
    const content = serializeDocument(source);
    const decide = (choice: string) => {
        const preview = new ImportSceneAction(host, content, undefined, {});
        expect(preview.validate()).toBe(false);
        const decisions = Object.fromEntries(preview.conflicts.map(row => [row.key, choice]));
        const action = new ImportSceneAction(host, content, undefined, decisions);
        action.validate();
        return action.error;
    };
    expect(decide("local")).toMatch(/Material.*source model/);
    expect(decide("incoming")).toBeUndefined();
    host.assets3d = [{ id: "donor", kind: "texture", source: "art/local.hdr" }];
    expect(decide("incoming")).toMatch(/Conflicting 3D asset/);
    host.assets3d = undefined;
    host.behaviorFunctions = [{ id: "init", name: "Local init", inputs: [{ id: "n", type: "number" }],
        outputs: [], locals: [], entry: "end", nodes: [{ id: "end", kind: "return", values: [] }] }];
    host.prefabs = [{ id: "prop", rootId: "prop", name: "Prop", instances: [], nodes: [
        { ...rectangle("prop"), entity: { behavior: { version: 5, enabled: true, nodes: [
            { id: "start", kind: "event", event: "spawn", other: "any", next: "call" },
            { id: "call", kind: "call", functionId: "init", inputs: [{ id: "n", value: { kind: "literal", value: 1 } }],
                outputs: [], next: null }
        ] } } }
    ] }];
    expect(decide("incoming")).toMatch(/Incompatible gameplay bindings.*Prop/);
});

test("a mixed resolution cannot introduce a dark-mode alias cycle between previously valid tokens", () => {
    const source = fixture(), host = createEmptyDocument();
    host.variables = {
        paint: { type: "color", value: "#aaa" },
        night: { type: "color", value: "#222", modes: { dark: "$paint" } }
    };
    const content = serializeDocument(source);
    const preview = new ImportSceneAction(host, content, undefined, {});
    expect(preview.validate()).toBe(false);
    const decisions = Object.fromEntries(preview.conflicts.map(row => [row.key, row.title.includes("paint") ? "incoming" : "local"]));
    const mixed = new ImportSceneAction(host, content, undefined, decisions);
    expect(mixed.validate()).toBe(false);
    expect(mixed.error).toMatch(/cyclic alias in the dark theme/);
    const safe = Object.fromEntries(preview.conflicts.map(row => [row.key, "incoming"]));
    expect(new ImportSceneAction(host, content, undefined, safe).validate()).toBe(true);
});

test("rejects multiple roots, dangling dependencies, external node bindings and unembedded sidecars", () => {
    const source = fixture(), host = createEmptyDocument();
    const read = () => new ImportSceneAction(host, serializeDocument(source));
    source.nodes.set("other", rectangle("other"));
    source.rootNodeUuids.push("other");
    expect(read).toThrow("exactly one root");
    source.nodes.delete("other");
    source.rootNodeUuids.pop();
    const cart = source.nodes.get("cart")!;
    cart.entity!.transitionTo = "next.vde";
    expect(read).toThrow("another level");
    delete cart.entity!.transitionTo;
    cart.entity!.respawnAt = "other";
    expect(read).toThrow("external node");
    delete cart.entity!.respawnAt;
    cart.mesh = restMesh(2, 2);
    cart.mesh.points[0].bones = [{ node: "other", weight: 1 }];
    expect(read).toThrow("external node");
    delete cart.mesh;
    source.assets3d = source.assets3d!.filter(asset => asset.id !== "donor");
    expect(read).toThrow("source model");
    source.assets3d = fixture().assets3d;
    source.tilesets![0].src = "roads.png";
    expect(read).toThrow("embedded 2D images");
    source.assets3d = [];
    expect(read).toThrow("mesh asset");
});

test("a shared spawn graph becomes instance-local and points to the placed child, even when its old ID is occupied", () => {
    const source = fixture(), host = createEmptyDocument();
    source.behaviorAssets![0].graph.nodes = [
        { id: "start", kind: "event", event: "spawn", other: "any", next: "create" },
        { id: "create", kind: "action", target: "self", action: { kind: "spawn", templateId: "wheel" }, next: null }
    ];
    host.nodes.set("wheel", rectangle("wheel"));
    host.rootNodeUuids = ["wheel"];
    const dispatcher = new ActionDispatcher(host);
    const imported = new ImportSceneAction(host, serializeDocument(source));
    expect(dispatcher.dispatchAction(imported).success).toBe(true);
    expect(dispatcher.getDocument().behaviorAssets).toBeUndefined();
    expect(dispatcher.getDocument().behaviorFunctions).toBeUndefined();
    const place = new PrefabAction(dispatcher.getDocument(), { kind: "place", id: imported.prefabId, offset: { x: 0, y: 0, z: 0 } });
    expect(dispatcher.dispatchAction(place).success).toBe(true);
    const root = dispatcher.getDocument().nodes.get(place.getCreatedRootId()!)!;
    expect(root.children[0]).not.toEqual("wheel");
    expect(root.animation?.driver).toEqual(root.children[0]);
    expect(root.entity?.behavior?.nodes[1]).toMatchObject({ action: { kind: "spawn", templateId: root.children[0] } });
});

test("a function cannot spawn by a template-local ID", () => {
    const source = fixture();
    source.behaviorFunctions![1].nodes = [
        { id: "set", kind: "action", target: "self", action: { kind: "spawn", templateId: "wheel" }, next: "done" },
        { id: "done", kind: "return", values: [] }
    ];
    expect(() => new ImportSceneAction(createEmptyDocument(), serializeDocument(source))).toThrow(/spawn/i);
});

test("linked scenes rebase 3D dependencies and reject stale reads or changed shared definitions", () => {
    const scene = fixture();
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const previous = { path: "scenes/props/cart.vde", digest: "a".repeat(64) };
    const link = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), { source: previous });
    expect(dispatcher.dispatchAction(link).success).toBe(true);
    expect(dispatcher.getDocument().assets3d?.map(asset => asset.source)).toEqual([
        "scenes/props/art/cart.glb", "scenes/props/art/donor.glb#material-0", "scenes/props/art/donor.glb"
    ]);
    const before = serializeDocument(dispatcher.getDocument());
    const source = { path: previous.path, digest: "b".repeat(64) };
    const replace = { prefabId: link.prefabId, previous };
    const stale = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), {
        source, replace: { ...replace, previous: source }
    });
    expect(dispatcher.dispatchAction(stale).success).toBe(false);
    expect(stale.error).toMatch(/link changed/);
    scene.nodes.get("cart")!.geometry.width = 48;
    scene.variables.night.value = "#ccc";
    const conflict = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), { source, replace });
    expect(dispatcher.dispatchAction(conflict).success).toBe(false);
    expect(conflict.error).toMatch(/Conflicting design token/);
    expect(serializeDocument(dispatcher.getDocument())).toBe(before);
    scene.variables.night.value = "#d00";
    const refresh = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), { source, replace });
    expect(dispatcher.dispatchAction(refresh).success).toBe(true);
    expect(dispatcher.getDocument().prefabs![0].nodes[0].geometry.width).toBe(48);
    expect(dispatcher.getDocument().assets3d).toHaveLength(3);
    dispatcher.undo();
    expect(serializeDocument(dispatcher.getDocument())).toBe(before);
});

function hierarchy(children: Record<string, string[]>): string {
    const scene = createEmptyDocument();
    scene.rootNodeUuids = ["box"];
    scene.nodes.set("box", { ...rectangle("box"), children: children.box });
    for (const [parent, ids] of Object.entries(children)) {
        for (const id of ids) scene.nodes.set(id, { ...rectangle(id), parent, children: children[id] ?? [] });
    }
    return serializeDocument(scene);
}

test.each<[string, Record<string, string[]>, Record<string, string[]>]>([
    ["prepend", { box: ["a", "b"] }, { box: ["new", "a", "b"] }],
    ["insert and reorder", { box: ["c", "b", "a"] }, { box: ["a", "new", "b", "c"] }],
    ["replace a parent", { box: ["old", "a", "b"], old: ["c"] }, { box: ["b", "new", "a"], new: ["c", "d"] }]
])("transactional scene sync preserves IDs and sibling order through undo and redo when sources %s", (_, from, to) => {
    const serial = new ActionDispatcher(createEmptyDocument());
    const previous = { path: "box.vde", digest: "a".repeat(64) };
    const link = new ImportSceneAction(serial.getDocument(), hierarchy(from), { source: previous });
    expect(serial.dispatchAction(link).success).toBe(true);
    for (const x of [0, 30]) {
        expect(serial.dispatchAction(new PrefabAction(serial.getDocument(), {
            kind: "place", id: link.prefabId, offset: { x, y: 0, z: 0 }
        })).success).toBe(true);
    }
    const before = serializeDocument(serial.getDocument());
    const atomic = new ActionDispatcher(deserializeDocument(before));
    const steps = [
        new ImportSceneAction(serial.getDocument(), hierarchy(to), {
            source: { ...previous, digest: "b".repeat(64) }, replace: { prefabId: link.prefabId, previous }
        }),
        new PrefabAction(serial.getDocument(), { kind: "rename", id: link.prefabId, name: "Updated box" })
    ];
    for (const action of steps) expect(serial.dispatchAction(action).success).toBe(true);
    const expected = serializeDocument(serial.getDocument());
    expect(atomic.dispatchAction(new TransactionAction(atomic.getDocument(), "Refresh library", steps)).success).toBe(true);
    expect(serializeDocument(atomic.getDocument())).toBe(expected);
    expect(deserializeDocument(expected).nodes).toEqual(atomic.getDocument().nodes);
    atomic.undo();
    expect(serializeDocument(atomic.getDocument())).toBe(before);
    atomic.redo();
    expect(serializeDocument(atomic.getDocument())).toBe(expected);
});

test("source additions merge dependencies once, with project import settings shared across rebased aliases", () => {
    const scene = fixture();
    scene.assets3d![0].importSettings = { unitScale: .01 };
    const host = createEmptyDocument();
    host.assets3d = [{ id: "body", kind: "mesh", source: "parts/art/cart.glb", importSettings: { upAxis: "Z" } }];
    host.rootNodeUuids = ["axle"];
    host.nodes.set("axle", rectangle("axle"));
    const dispatcher = new ActionDispatcher(host);
    const live = () => dispatcher.getDocument();
    const previous = { path: "parts/cart.vde", digest: "a".repeat(64) };
    const link = new ImportSceneAction(live(), serializeDocument(scene), { source: previous });
    expect(dispatcher.dispatchAction(link).success).toBe(true);
    expect(live().assets3d![0].importSettings).toEqual({ upAxis: "Z" });
    const place = new PrefabAction(live(), { kind: "place", id: link.prefabId, offset: { x: 1, y: 1, z: 1 } });
    expect(dispatcher.dispatchAction(place).success).toBe(true);
    const before = serializeDocument(live());
    const rootId = place.getCreatedRootId()!;
    const wheel = live().nodes.get(rootId)!.children[0];
    const source = { path: previous.path, digest: "b".repeat(64) };
    const replace = { prefabId: link.prefabId, previous };
    scene.assets3d!.push({ ...scene.assets3d![0], id: "body-alias" });
    scene.assets3d![3].importSettings = { unitScale: 2 };
    scene.nodes.set("axle", { ...rectangle("axle"), parent: "cart", children: ["wheel", "guard"],
        spatial3d: { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "body-alias" } } });
    scene.nodes.set("guard", { ...rectangle("guard"), parent: "axle",
        spatial3d: { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "spare" } } });
    scene.nodes.get("cart")!.children = ["axle"];
    scene.nodes.get("wheel")!.parent = "axle";
    const refresh = new ImportSceneAction(live(), serializeDocument(scene), { source, replace });
    expect(refresh.validate()).toBe(true);
    const planned = refresh.execute();
    expect(refresh.structureSummary).toBe("2 added · 1 reparented");
    const synced = dispatcher.dispatchAction(refresh);
    expect(synced.success).toBe(true);
    expect(synced.updatedNodeIds).toEqual(planned.updatedNodeIds);
    const axle = live().nodes.get(rootId)!.children[0];
    expect(axle).not.toBe("axle");
    expect(live().nodes.get("axle")).toEqual(rectangle("axle"));
    expect(live().nodes.get(axle)!.children[0]).toBe(wheel);
    expect(live().nodes.get(wheel)!.parent).toBe(axle);
    expect(live().nodes.get(rootId)!.animation!.driver).toBe(wheel);
    expect(live().assets3d!.find(a => a.id === "body-alias")!.importSettings).toEqual({ upAxis: "Z" });
    expect(live().assets3d!.find(a => a.id === "spare")).toMatchObject({
        source: "parts/art/spare.glb", importSettings: { unitScale: 2 }
    });
    const exported = deserializeDocument(exportPrefabScene(live(), link.prefabId));
    expect(exported.nodes.get("axle")!.children).toEqual(["wheel", "guard"]);
    expect(exported.assets3d!.find(a => a.id === "body")!.importSettings).toEqual({ upAxis: "Z" });
    const after = serializeDocument(live());
    dispatcher.undo();
    expect(serializeDocument(live())).toBe(before);
    dispatcher.redo();
    expect(serializeDocument(live())).toBe(after);
});

test("existing node types and the root dimension stay stable when syncing a linked hierarchy", () => {
    const scene = createEmptyDocument();
    scene.nodes.set("cart", { ...rectangle("cart"), children: ["sign"] });
    scene.nodes.set("sign", { ...rectangle("sign"), parent: "cart" });
    scene.rootNodeUuids = ["cart"];
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const previous = { path: "cart.vde", digest: "a".repeat(64) };
    const link = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), { source: previous });
    expect(dispatcher.dispatchAction(link).success).toBe(true);
    const before = serializeDocument(dispatcher.getDocument());
    const attempt = () => {
        const action = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), {
            source: { path: "cart.vde", digest: "b".repeat(64) }, replace: { prefabId: link.prefabId, previous }
        });
        expect(dispatcher.dispatchAction(action).success).toBe(false);
        expect(serializeDocument(dispatcher.getDocument())).toBe(before);
        return action.error;
    };
    scene.nodes.get("sign")!.type = "core.ellipse";
    expect(attempt()).toMatch(/sign.*changed type/);
    scene.nodes.get("sign")!.type = "core.rectangle";
    scene.nodes.get("cart")!.spatial3d = { transform: IDENTITY_TRANSFORM_3D };
    expect(attempt()).toMatch(/2D and 3D/);
});

test("a new camera cannot invalidate a prepared spawn template or leave its incoming assets behind", () => {
    const scene = fixture();
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const previous = { path: "cart.vde", digest: "a".repeat(64) };
    const link = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), { source: previous });
    expect(dispatcher.dispatchAction(link).success).toBe(true);
    const place = new PrefabAction(dispatcher.getDocument(), {
        kind: "place", id: link.prefabId, spawnTemplate: true, offset: { x: 0, y: 0, z: 0 }
    });
    expect(dispatcher.dispatchAction(place).success).toBe(true);
    const before = serializeDocument(dispatcher.getDocument());
    scene.nodes.get("cart")!.children.push("camera", "spare");
    scene.nodes.set("camera", { ...rectangle("camera"), parent: "cart",
        spatial3d: { transform: IDENTITY_TRANSFORM_3D,
            camera: { kind: "perspective", near: .1, far: 100, verticalFovDegrees: 60 } } });
    scene.nodes.set("spare", { ...rectangle("spare"), parent: "cart",
        spatial3d: { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "spare" } } });
    const update = new ImportSceneAction(dispatcher.getDocument(), serializeDocument(scene), {
        source: { path: "cart.vde", digest: "b".repeat(64) }, replace: { prefabId: link.prefabId, previous }
    });
    expect(dispatcher.dispatchAction(update).success).toBe(false);
    expect(update.error).toMatch(/spawn template.*camera/i);
    expect(serializeDocument(dispatcher.getDocument())).toBe(before);
    expect(dispatcher.getDocument().assets3d?.some(asset => asset.id === "spare")).toBe(false);
});
