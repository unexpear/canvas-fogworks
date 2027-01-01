/**
 * @module Prefabs.test
 * @description Prefab persistence, isolated graph checks, instance ownership and atomic history.
 */
import { Action } from "../actions/Action";
import { ActionDispatcher } from "../actions/ActionDispatcher";
import { DeleteNodeAction } from "../actions/DeleteNodeAction";
import { ReparentNodeAction } from "../actions/ReparentNodeAction";
import { TransactionAction } from "../actions/TransactionAction";
import { UpdateNodeGeometryAction } from "../actions/UpdateNodeGeometryAction";
import { applyMutationsToDocument } from "../actions/applyMutations";
import { documentDeltaKey, NodeDelta } from "../actions/types";
import { createEmptyDocument, ReadonlyDocument, SCHEMA_VERSION } from "./Document";
import { validateDocumentIntegrity } from "./Integrity";
import { Node } from "./Node";
import {
    PREFAB_INSTANCE_LIMIT, PREFAB_LIMIT, PREFAB_NAME_LIMIT, PREFAB_NODE_LIMIT,
    PREFAB_TOTAL_NODE_LIMIT, ProjectPrefab
} from "./Prefabs";
import { deserializeDocument, migrateIfNeeded, serializeDocument } from "./Serializer";
import { IDENTITY_TRANSFORM_3D } from "./Spatial3D";
import { DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_DRIVE } from "../geometry/BoneCollision3D";
import { nodeMatrix } from "../import/Gltf";

function rectangle(id: string, parent: string | null = null, children: string[] = []): Node {
    return {
        id, parent, children, type: "core.rectangle", layout: {},
        geometry: { x: 0, y: 0, width: 10, height: 10 }, style: { fill: "#fff", opacity: 1 }
    };
}

function binding(rootId: string) {
    return { rootId, nodeIds: [
        { templateId: "root", nodeId: rootId },
        { templateId: "child", nodeId: rootId + "-child" }
    ] };
}

function template(): ProjectPrefab {
    return {
        id: "lamp", name: "Street lamp", rootId: "root",
        nodes: [rectangle("root", null, ["child"]), rectangle("child", "root")],
        instances: [binding("first"), binding("second")]
    };
}

function scene() {
    const doc = createEmptyDocument();
    const prefab = template();
    for (const instance of prefab.instances) {
        const id = instance.rootId;
        doc.nodes.set(id, rectangle(id, null, [id + "-child"]));
        doc.nodes.set(id + "-child", rectangle(id + "-child", id));
        doc.rootNodeUuids.push(id);
    }
    doc.prefabs = [prefab];
    return doc;
}

test("schema 91 upgrades without adding templates or modifying the scene", () => {
    expect(SCHEMA_VERSION).toBe("101");
    const doc = scene();
    delete doc.prefabs;
    const original = JSON.parse(serializeDocument(doc));
    const legacy = { ...original, version: "91" };
    expect(migrateIfNeeded(legacy)).toEqual(original);
    const restored = deserializeDocument(JSON.stringify(legacy));
    expect(restored.prefabs).toBeUndefined();
    expect(JSON.parse(serializeDocument(restored))).toEqual(original);
});

test.each(["94", "95", "96", "97", "98", "99", "100"])("schema %s upgrades retain prefab bindings and the original data", version => {
    const original = JSON.parse(serializeDocument(scene()));
    const previous = { ...original, version };
    expect(migrateIfNeeded(previous)).toEqual(original);
    expect(previous.version).toBe(version);
    expect(JSON.parse(serializeDocument(deserializeDocument(JSON.stringify(previous))))).toEqual(original);
});

test("schema 100 prefab ragdolls retain their drives without opting into get-up playback", () => {
    const doc = scene();
    doc.prefabs![0].instances = [];
    doc.prefabs![0].nodes[0].spatial3d = {
        transform: IDENTITY_TRANSFORM_3D,
        renderable: { meshAssetId: "actor" },
        collider: {
            kind: "bones",
            bones: [{ joint: 1, center: { x: 0, y: 0, z: 0 }, halfExtents: { x: 1, y: 1, z: 1 },
                rest: nodeMatrix({}), driveWeight: 0.5 }],
            ragdoll: { ...DEFAULT_RAGDOLL, drive: DEFAULT_RAGDOLL_DRIVE }
        }
    };
    const current = JSON.parse(serializeDocument(doc));
    const previous = { ...current, version: "100" };
    const upgraded = deserializeDocument(JSON.stringify(previous));
    expect(JSON.parse(serializeDocument(upgraded))).toEqual(current);
    expect(() => migrateIfNeeded(current, "100")).toThrow(/newer/);

    // The same validation applies to old envelopes and to unplaced prefab templates.
    previous.document.prefabs[0].nodes[0].spatial3d.collider.ragdoll.drive.stiffness = -1;
    expect(() => deserializeDocument(JSON.stringify(previous))).toThrow(/stiffness/);
});

test("a resting template may have stale targets and uses its own node ID space", () => {
    const doc = scene();
    doc.prefabs![0].nodes[0].entity = { behaviorAssetId: "removed" };
    doc.prefabs![0].instances.push(binding("missing"));
    doc.nodes.set("root", rectangle("root"));
    doc.rootNodeUuids.push("root");
    const restored = deserializeDocument(serializeDocument(doc));
    expect(restored).toEqual(doc);
    restored.nodes.get("root")!.entity = restored.prefabs![0].nodes[0].entity;
    expect(() => validateDocumentIntegrity(restored)).toThrow(/missing behavior asset/);
});

test("malformed template values, shape, graph links and instance bindings are rejected on load", () => {
    const faults: Array<(p: ProjectPrefab) => void> = [
        p => { p.id = ""; },
        p => { p.id = "x".repeat(4097); },
        p => { p.id = "a\nb"; },
        p => { p.name = " "; },
        p => { p.name = "x".repeat(PREFAB_NAME_LIMIT + 1); },
        p => { p.rootId = "absent"; },
        p => { p.nodes = []; },
        p => { p.nodes.push(p.nodes[0]); },
        p => { p.nodes[1].type = "invalid" as Node["type"]; },
        p => { p.nodes[1].style.opacity = 2; },
        p => { p.nodes[1].geometry.width = -1; },
        p => { p.nodes[0].children = ["first-child"]; },
        p => { p.nodes[1].parent = null; },
        p => { p.nodes.push(rectangle("orphan")); },
        p => { p.nodes.push(rectangle("cycle", "cycle", ["cycle"])); },
        p => { p.instances[0].rootId = "different"; },
        p => { p.instances[0].nodeIds.pop(); },
        p => { p.instances[0].nodeIds[1].templateId = "root"; },
        p => { p.instances[0].nodeIds[1].templateId = "unknown"; },
        p => { p.instances[0].nodeIds[1].nodeId = "first"; },
        p => { p.instances[0].nodeIds[1].nodeId = "second-child"; },
        p => { p.instances[0].nodeIds[1].nodeId = "instance::child"; },
        p => { p.instances[0].nodeIds[1].nodeId = ""; }
    ];
    for (const mutate of faults) {
        const doc = scene();
        mutate(doc.prefabs![0]);
        expect(() => deserializeDocument(serializeDocument(doc))).toThrow(/Invalid document/);
    }
    for (const prefabs of [null, {}, [null], [{ ...template(), instances: null }], [{ ...template(), nodes: [null] }]]) {
        const raw = JSON.parse(serializeDocument(scene()));
        raw.document.prefabs = prefabs;
        expect(() => deserializeDocument(JSON.stringify(raw))).toThrow(/Invalid document/);
    }
});

test("IDs and bound nodes are unique across templates, with bounded library size", () => {
    const doc = scene();
    doc.prefabs!.push({ ...template(), instances: [] });
    expect(() => validateDocumentIntegrity(doc)).toThrow(/unique/);
    doc.prefabs![1] = { ...template(), id: "another" };
    expect(() => validateDocumentIntegrity(doc)).toThrow(/overlapping/);
    doc.prefabs = Array(PREFAB_LIMIT + 1).fill(template());
    expect(() => validateDocumentIntegrity(doc)).toThrow(/prefabs/);
    doc.prefabs = [{ ...template(), instances: Array(PREFAB_INSTANCE_LIMIT + 1).fill(binding("first")) }];
    expect(() => validateDocumentIntegrity(doc)).toThrow(/instances/);
    const children = Array.from({ length: PREFAB_NODE_LIMIT - 1 }, (_, i) => "node" + i);
    const nodes = [rectangle("root", null, children), ...children.map(id => rectangle(id, "root"))];
    doc.prefabs = [{ ...template(), instances: [], nodes: [...nodes, rectangle("overflow")] }];
    expect(() => validateDocumentIntegrity(doc)).toThrow(/each prefab/);
    doc.prefabs = Array.from({ length: PREFAB_TOTAL_NODE_LIMIT / PREFAB_NODE_LIMIT },
        (_, i) => ({ ...template(), id: "template" + i, instances: [], nodes }));
    expect(() => validateDocumentIntegrity(doc)).not.toThrow();
    doc.prefabs.push(template());
    expect(() => validateDocumentIntegrity(doc)).toThrow(/library exceeds/);
});

test.each(["first", "first-child"])("deleting %s detaches just that instance and undo restores its link", id => {
    const doc = scene();
    const before = serializeDocument(doc);
    const dispatcher = new ActionDispatcher(doc);
    const result = dispatcher.dispatchAction(new DeleteNodeAction(doc, id));
    expect(result.success).toBe(true);
    expect(dispatcher.getDocument().prefabs![0].instances).toEqual([binding("second")]);
    expect(dispatcher.getDocument().nodes.has("first")).toBe(id === "first-child");
    const after = serializeDocument(dispatcher.getDocument());
    expect(serializeDocument(dispatcher.undo()!)).toBe(before);
    expect(serializeDocument(dispatcher.redo()!)).toBe(after);
});

class Edit extends Action {
    constructor(doc: ReadonlyDocument, private key: string, private delta: NodeDelta) { super(doc); }
    validate() { return true; }
    execute() {
        return { success: true, updatedNodeIds: new Set<string>(), propertyDeltas: new Map([[this.key, this.delta]]) };
    }
    serialize() { return { actionId: "Edit", payload: {}, timestamp: 1 }; }
}

test("a transaction preserves unrelated fields, the final library and the final node after replacement", () => {
    const doc = scene();
    doc.nodes.get("first")!.hidden = true;
    doc.background = "#aaa";
    const before = serializeDocument(doc);
    const dispatcher = new ActionDispatcher(doc);
    const node = rectangle("first");
    node.name = "Restored";
    const actions = [
        new Edit(doc, documentDeltaKey("prefabs"), { kind: "prefabs", prefabs: [{ ...template(), name: "Changed" }] }),
        new UpdateNodeGeometryAction(doc, "first", { width: 12 }),
        new Edit(doc, "first", { kind: "replaceNode", node }),
        new UpdateNodeGeometryAction(doc, "first", { height: 15 }),
        new DeleteNodeAction(doc, "second-child")
    ];
    const result = dispatcher.dispatchAction(new TransactionAction(doc, "Apply and edit", actions));
    expect(result.success).toBe(true);
    expect(result.updatedNodeIds.has(documentDeltaKey("prefabs"))).toBe(false);
    const live = dispatcher.getDocument();
    expect(live.background).toBe("#aaa");
    expect(live.prefabs).toEqual([{ ...template(), name: "Changed", instances: [binding("first")] }]);
    expect(live.nodes.get("first")).toEqual({
        ...node, geometry: { ...node.geometry, width: 10, height: 15 }, children: ["first-child"]
    });
    expect(node.geometry.height).toBe(10);
    expect(() => validateDocumentIntegrity(live)).not.toThrow();
    const after = serializeDocument(live);
    expect(serializeDocument(dispatcher.undo()!)).toBe(before);
    expect(serializeDocument(dispatcher.redo()!)).toBe(after);
});

test("replacement preserves live links and refuses missing or mismatched IDs", () => {
    const doc = scene();
    const replace = (id: string, node: Node) =>
        applyMutationsToDocument(doc, new Map([[id, { kind: "replaceNode", node }]]));
    expect(() => replace("missing", rectangle("missing"))).toThrow();
    expect(() => replace("first", rectangle("other"))).toThrow();
    replace("first-child", rectangle("first-child", "second", ["missing"]));
    expect(doc.nodes.get("first-child")).toEqual(rectangle("first-child", "first"));
    expect(() => validateDocumentIntegrity(doc)).not.toThrow();
});

test.each([true, false])("an explicit tree move composes with replacement (move first %s)", moveFirst => {
    const doc = scene();
    const dispatcher = new ActionDispatcher(doc);
    const replace = new Edit(doc, "first", { kind: "replaceNode", node: { ...rectangle("first"), name: "Updated" } });
    const move = new ReparentNodeAction(doc, "first", "second", 0);
    const actions = moveFirst ? [move, replace] : [replace, move];
    const result = dispatcher.dispatchAction(new TransactionAction(doc, "Move and replace", actions));
    expect(result.success).toBe(true);
    const live = dispatcher.getDocument();
    expect(live.nodes.get("first")).toMatchObject({ name: "Updated", parent: "second", children: ["first-child"] });
    expect(live.nodes.get("second")!.children).toEqual(["first", "second-child"]);
    expect(live.rootNodeUuids).toEqual(["second"]);
    expect(() => validateDocumentIntegrity(live)).not.toThrow();
    expect(dispatcher.undo()!.rootNodeUuids).toEqual(["first", "second"]);
    expect(dispatcher.redo()!.rootNodeUuids).toEqual(["second"]);
});
