/**
 * @module TransactionAction.test
 * @description Tree integrity and sibling order when a compound action collapses multiple moves.
 */
import { createEmptyDocument } from "../document/Document";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { ActionDispatcher } from "./ActionDispatcher";
import { AddNodeAction } from "./AddNodeAction";
import { DeleteNodeAction } from "./DeleteNodeAction";
import { ReparentNodeAction } from "./ReparentNodeAction";
import { TransactionAction } from "./TransactionAction";

function setup() {
    const dispatcher = new ActionDispatcher(createEmptyDocument());
    const live = () => dispatcher.getDocument();
    const add = (id: string, parent?: string) =>
        new AddNodeAction(live(), "core.rectangle", 0, 0, 10, 10, "#fff", id, parent);
    const move = (id: string, parent: string | null, index: number) =>
        new ReparentNodeAction(live(), id, parent, index);
    const remove = (id: string) => new DeleteNodeAction(live(), id);
    for (const id of ["a", "b", "c", "d"]) expect(dispatcher.dispatchAction(add(id)).success).toBe(true);
    return { dispatcher, live, add, move, remove };
}

test("one transaction moves earlier additions under a later parent and preserves repeated root moves", () => {
    const { dispatcher, live, add, move, remove } = setup();
    const before = serializeDocument(live());
    const result = dispatcher.dispatchAction(new TransactionAction(live(), "group and reorder", [
        add("first"), add("group"), move("first", "group", 0), move("b", "group", 0),
        move("c", null, 0), move("group", null, 1), remove("a"), move("c", null, 2)
    ]));
    expect(result.success).toBe(true);
    const restored = deserializeDocument(serializeDocument(live()));
    expect(restored.rootNodeUuids).toEqual(["group", "d", "c"]);
    expect(restored.nodes.get("group")!.children).toEqual(["b", "first"]);
    expect(restored.nodes.get("first")!.parent).toBe("group");
    dispatcher.undo();
    expect(serializeDocument(live())).toBe(before);
});

test("recreated IDs leave their original slot and a final delete still removes the original", () => {
    const { dispatcher, live, add, move, remove } = setup();
    const result = dispatcher.dispatchAction(new TransactionAction(live(), "replace", [
        remove("b"), add("b", "c"), move("d", "c", 0), remove("a"), add("a"), remove("a")
    ]));
    expect(result.success).toBe(true);
    const restored = deserializeDocument(serializeDocument(live()));
    expect(restored.rootNodeUuids).toEqual(["c"]);
    expect(restored.nodes.get("c")!.children).toEqual(["d", "b"]);
    expect(restored.nodes.has("a")).toBe(false);
});
