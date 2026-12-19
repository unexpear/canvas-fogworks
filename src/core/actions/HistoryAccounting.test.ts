/** @module HistoryAccounting.test @description Exact serialized retention of undo history, including the pinned original after trim. */
import { createEmptyDocument } from "../document/Document";
import { Node } from "../document/Node";
import { ActionDispatcher } from "./ActionDispatcher";
import { AddNodeAction } from "./AddNodeAction";
import { HistoryManager } from "./HistoryManager";
import { MoveNodeAction } from "./MoveNodeAction";

function namedDocument(name: string) {
    const doc = createEmptyDocument();
    doc.metadata.date = new Date("2026-09-28T00:00:00.000Z");
    doc.metadata.project_name = name;
    const node: Node = {
        id: "n", type: "core.rectangle", parent: null, children: [],
        geometry: { x: 0, y: 0, width: 10, height: 10 },
        style: { fill: "#000000", opacity: 1 }, layout: {}
    };
    doc.nodes.set(node.id, node);
    doc.rootNodeUuids = [node.id];
    return doc;
}

test("an untrimmed stack counts the pinned original once", () => {
    const doc = namedDocument("Signal");
    const accounting = new HistoryManager(doc).retainedAccounting();
    expect(accounting.revisionCount).toBe(1);
    expect(accounting.uniqueSnapshots).toBe(1);
    expect(accounting.truncated).toBe(false);
    expect(accounting.payloadUtf8Bytes).toBeGreaterThan(0);
    // ASCII JSON: the trim estimate is exactly two bytes per UTF-8 byte.
    expect(accounting.budgetEstimateBytes).toBe(accounting.serializedUtf8Bytes * 2);
    expect(accounting.stackBudgetEstimateBytes).toBe(accounting.budgetEstimateBytes);
});

test("non-ASCII snapshot text is counted in UTF-8, not as the trim estimate", () => {
    const accounting = new HistoryManager(namedDocument("é🙂")).retainedAccounting();
    expect(accounting.serializedUtf8Bytes).toBeGreaterThan(accounting.budgetEstimateBytes / 2);
});

test("coalesced edits replace one snapshot instead of retaining both", () => {
    const dispatcher = new ActionDispatcher(namedDocument("Signal"));
    expect(dispatcher.dispatchAction(new MoveNodeAction(dispatcher.getDocument(), "n", 1, 0)).success).toBe(true);
    const after = dispatcher.retainedHistoryAccounting();
    expect(dispatcher.dispatchAction(new MoveNodeAction(dispatcher.getDocument(), "n", 2, 0), { coalesce: true }).success).toBe(true);
    const coalesced = dispatcher.retainedHistoryAccounting();
    expect(coalesced.revisionCount).toBe(after.revisionCount);
    expect(coalesced.uniqueSnapshots).toBe(after.uniqueSnapshots);
    expect(coalesced.serializedUtf8Bytes).toBeGreaterThan(0);
});

test("a gesture groups across pauses and stays separate from a timed edit", () => {
    const dispatcher = new ActionDispatcher(namedDocument("Signal"));
    const gesture = Symbol("move");
    const move = (x: number, coalesce: symbol | boolean) =>
        dispatcher.dispatchAction(new MoveNodeAction(dispatcher.getDocument(), "n", x, 0), { coalesce });
    const clock = jest.spyOn(Date, "now").mockReturnValue(1000);
    try {
        expect(move(1, true).success).toBe(true);
        expect(move(2, gesture).success).toBe(true);
        clock.mockReturnValue(9000);
        expect(move(3, gesture).success).toBe(true);
        expect(move(4, true).success).toBe(true);
        expect(dispatcher.cancelGesture(gesture)).toBe(false);
        expect(dispatcher.retainedHistoryAccounting().revisionCount).toBe(4);
        expect(dispatcher.undo()?.nodes.get("n")?.geometry.x).toBe(3);
        expect(dispatcher.cancelGesture(gesture)).toBe(false);
        expect(dispatcher.canRedo()).toBe(true);
        expect(dispatcher.undo()?.nodes.get("n")?.geometry.x).toBe(1);
        expect(dispatcher.redo()?.nodes.get("n")?.geometry.x).toBe(3);
        expect(dispatcher.cancelGesture(gesture)).toBe(false);
    } finally { clock.mockRestore(); }
});

test("only the gesture that owns the last edit can cancel it", () => {
    const dispatcher = new ActionDispatcher(namedDocument("Signal"));
    const first = Symbol("move"), second = Symbol("move");
    dispatcher.dispatchAction(new MoveNodeAction(dispatcher.getDocument(), "n", 1, 0), { coalesce: first });
    const before = dispatcher.retainedHistoryAccounting();
    dispatcher.dispatchAction(new MoveNodeAction(dispatcher.getDocument(), "n", 2, 0), { coalesce: second });
    expect(dispatcher.cancelGesture(first)).toBe(false);
    expect(dispatcher.cancelGesture(second)).toBe(true);
    expect(dispatcher.getDocument().nodes.get("n")?.geometry.x).toBe(1);
    expect(dispatcher.retainedHistoryAccounting()).toEqual(before);
    expect(dispatcher.canRedo()).toBe(false);
    expect(dispatcher.cancelGesture(first)).toBe(false);
});

test("after trim the detached original is still in the retained total", () => {
    const dispatcher = new ActionDispatcher(namedDocument("Signal"), { maxBytes: 1, minEntries: 5, maxEntries: 10_000 });
    for (let i = 0; i < 20; i++) {
        expect(dispatcher.dispatchAction(new AddNodeAction(dispatcher.getDocument(), "core.rectangle", i, 0, 8, 8)).success).toBe(true);
    }
    const trimmed = dispatcher.retainedHistoryAccounting();
    expect(trimmed.truncated).toBe(true);
    expect(trimmed.uniqueSnapshots).toBe(trimmed.revisionCount + 1);
    expect(trimmed.budgetEstimateBytes).toBeGreaterThan(trimmed.stackBudgetEstimateBytes);
    expect(trimmed.serializedUtf8Bytes).toBeGreaterThan(0);
    expect(trimmed.payloadUtf8Bytes).toBeGreaterThan(0);
});

test("a failed commit after undo retains the redo branch and restores the cursor", () => {
    const dispatcher = new ActionDispatcher(namedDocument("Signal"));
    const move = (x: number) => new MoveNodeAction(dispatcher.getDocument(), "n", x, 0);
    dispatcher.dispatchAction(move(1));
    dispatcher.dispatchAction(move(2));
    dispatcher.undo();
    const checkpoint = dispatcher.getHistoryCheckpoint();
    const before = dispatcher.retainedHistoryAccounting();
    const notify = jest.fn();
    dispatcher.onChange(notify);
    const bad = move(3);
    const cyclic = { self: {} };
    cyclic.self = cyclic;
    bad.serialize = () => ({ actionId: "broken", payload: cyclic, timestamp: 0 });
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
        expect(dispatcher.dispatchAction(bad).success).toBe(false);
    } finally { error.mockRestore(); }
    expect(dispatcher.getDocument().nodes.get("n")!.geometry.x).toBe(1);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ fullReload: true, updatedNodeIds: new Set(["n"]) }));
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);
    expect(dispatcher.retainedHistoryAccounting()).toEqual(before);
    expect(dispatcher.redo()?.nodes.get("n")!.geometry.x).toBe(2);
});

test("a coalesced gesture that grows beyond the budget trims older steps and preserves the original", () => {
    const doc = namedDocument("small");
    const size = new HistoryManager(doc).retainedAccounting().budgetEstimateBytes;
    const history = new HistoryManager(doc, { maxBytes: size * 3, minEntries: 2, maxEntries: 10 });
    const payload = { actionId: "rename", payload: { nodeId: "n" }, timestamp: 1 };
    const clock = jest.spyOn(Date, "now").mockReturnValue(123);
    try {
        history.commitRevision(payload, doc);
        history.commitRevision(payload, doc);
        doc.metadata.project_name = "a".repeat(size / 4);
        history.commitRevision(payload, doc, true);
    } finally { clock.mockRestore(); }
    const totals = history.retainedAccounting();
    expect(totals.truncated).toBe(true);
    expect(totals.revisionCount).toBe(2);
    expect(totals.uniqueSnapshots).toBe(3);
    expect(totals.stackBudgetEstimateBytes).toBeLessThanOrEqual(size * 3);
    expect(history.getOriginal().metadata.project_name).toBe("small");
    expect(history.undo()?.metadata.project_name).toBe("small");
    expect(history.redo()?.metadata.project_name).toBe(doc.metadata.project_name);
});

test("equal snapshots are accounted separately and restored without aliases", () => {
    const doc = namedDocument("é🙂");
    const history = new HistoryManager(doc);
    const payload = { actionId: "noop", payload: { nodeId: "n" }, timestamp: 1 };
    history.commitRevision(payload, doc);
    const expected = Buffer.byteLength(JSON.stringify({ ...doc, nodes: Object.fromEntries(doc.nodes) }));
    expect(history.retainedAccounting()).toMatchObject({ uniqueSnapshots: 2, serializedUtf8Bytes: 2 * expected });
    const restored = history.current()!;
    restored.nodes.get("n")!.geometry.x = 50;
    restored.metadata.date.setFullYear(1901);
    expect(history.current()).toEqual(doc);
    expect(history.getOriginal()).toEqual(doc);
});

test("mutating a caller's payload cannot redirect coalescing to another node", () => {
    const doc = namedDocument("Signal");
    const history = new HistoryManager(doc);
    const payload = { actionId: "move", payload: { nodeId: "first" }, timestamp: 1 };
    history.commitRevision(payload, doc);
    payload.payload.nodeId = "second";
    history.commitRevision(payload, doc, true);
    expect(history.getRevisionCount()).toBe(3);
});

test("a failed rebind cannot throw out of dispatch or touch the current step", () => {
    const dispatcher = new ActionDispatcher(namedDocument("Signal"));
    const checkpoint = dispatcher.getHistoryCheckpoint();
    const bad = new MoveNodeAction(dispatcher.getDocument(), "n", 1, 0);
    bad.rebind = () => { throw new Error("stale target"); };
    const error = jest.spyOn(console, "error").mockImplementation(() => {});
    try {
        expect(dispatcher.dispatchAction(bad).success).toBe(false);
    } finally { error.mockRestore(); }
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);
    expect(dispatcher.getDocument().nodes.get("n")!.geometry.x).toBe(0);
});

test("a failed snapshot during load keeps the existing document paired with its history", () => {
    const dispatcher = new ActionDispatcher(namedDocument("original"));
    const checkpoint = dispatcher.getHistoryCheckpoint();
    const replacement = namedDocument("replacement");
    Object.assign(replacement, { extra: replacement });
    expect(() => dispatcher.loadDocument(replacement)).toThrow();
    expect(dispatcher.getHistoryCheckpoint()).toBe(checkpoint);
    expect(dispatcher.getDocument().metadata.project_name).toBe("original");
});

test("payload accounting drops the replaced gesture and discarded redo bytes", () => {
    const doc = namedDocument("Signal");
    const history = new HistoryManager(doc);
    const initial = history.retainedAccounting().payloadUtf8Bytes;
    const move = (name: string) => ({ actionId: "move", payload: { nodeId: "n", name }, timestamp: 1 });
    const first = move("initial"), replacement = move("🤖"), branch = move("é");
    history.commitRevision(first, doc);
    history.commitRevision(replacement, doc, true);
    expect(history.retainedAccounting().payloadUtf8Bytes).toBe(initial + Buffer.byteLength(JSON.stringify(replacement)));
    history.undo();
    history.commitRevision(branch, doc);
    expect(history.canRedo()).toBe(false);
    expect(history.retainedAccounting().payloadUtf8Bytes).toBe(initial + Buffer.byteLength(JSON.stringify(branch)));
});
