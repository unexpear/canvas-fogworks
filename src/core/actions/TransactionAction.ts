/**
 * @module TransactionAction
 * @description Groups multiple actions into a single atomic unit: all succeed or
 * all fail, and they compose — each component action runs against a working copy
 * that already reflects the ones before it, so a transaction can create a node
 * and then move/style it in the same atomic step.
 */

import { Action } from "./Action";
import { ProjectDocument, ReadonlyDocument } from "../document/Document";
import { Node } from "../document/Node";
import { MutationResult, ActionPayload, NodeDelta,
    documentDeltaKey, isDocumentDeltaKey } from "./types";
import { applyMutationsToDocument } from "./applyMutations";

/** Deep, independent copy of a document for in-transaction simulation. */
function cloneWorkingDocument(doc: ReadonlyDocument): ProjectDocument {
    // Carry all project-level fields (including template dependencies) into simulation.
    // JSON handles the plain values, with special treatment for the node map and date.
    const { nodes, ...fields } = doc;
    const copy: ProjectDocument = JSON.parse(JSON.stringify(fields));
    copy.metadata.date = new Date(doc.metadata.date.getTime());
    copy.nodes = new Map(Array.from(nodes, ([id, node]) => [id, JSON.parse(JSON.stringify(node)) as Node]));
    return copy;
}

type PatchDelta = Extract<NodeDelta, { kind: "patch" }>;

/**
 * Merge two patches for the same node; the later one wins field by field.
 *
 * The spread comes FIRST and is what makes this total. Listing the fields by hand — which is
 * what this did — is an allow-list, and every field added to `PatchDelta` afterwards was
 * silently dropped by any transaction that merged two patches on one node: `path`, `hidden`,
 * `locked`, `variant`, `variants`, `slot`, `slotContent`, `states`. A vertex drag (a geometry
 * action + a path action, one node, one transaction) is how that surfaced — the box moved and
 * the ink did not. A spread also preserves KEY PRESENCE, which is the `in`-read contract those
 * fields depend on: a source that carries `slot: undefined` still clears it.
 *
 * The four object-valued fields are then merged field-by-field on purpose: their actions emit
 * PARTIALs, so a whole-value last-wins would drop the earlier action's fields. `layout`'s
 * grid ⊕ container exclusivity rides along inside the patch as an explicit `undefined`, and a
 * field-by-field merge is what lets it resolve last-wins instead of dropping both.
 */
function mergePatch(target: PatchDelta, source: PatchDelta): PatchDelta {
    return {
        ...target,
        ...source,
        kind: "patch",
        geometry: (source.geometry || target.geometry)
            ? { ...target.geometry, ...source.geometry } : undefined,
        transform: (source.transform || target.transform)
            ? { ...target.transform, ...source.transform } : undefined,
        style: (source.style || target.style)
            ? { ...target.style, ...source.style } : undefined,
        layout: (source.layout || target.layout)
            ? { ...target.layout, ...source.layout } : undefined
    };
}

/** Place each node relative to siblings already in their final order. A component's
 * index describes a different list once adds, replacements and moves are grouped.
 * Shadow only touched lists, leaving both the original and the simulation intact. */
function orderPlacements(before: ReadonlyDocument, after: ReadonlyDocument,
    deltas: Map<string, NodeDelta>, added: Set<string>, pending: Set<string>): void {
    const groups = new Map<string | null, { ids: string[]; rank: Map<string, number> }>();
    function siblings(parent: string | null) {
        let group = groups.get(parent);
        if (!group) {
            const original = parent ? before.nodes.get(parent)?.children ?? [] : before.rootNodeUuids;
            const target = parent ? after.nodes.get(parent)?.children ?? [] : after.rootNodeUuids;
            group = { ids: [...original], rank: new Map(target.map((id, index) => [id, index])) };
            groups.set(parent, group);
        }
        return group;
    }

    for (const [id, delta] of deltas) {
        if (delta.kind !== "add" && !((delta.kind === "patch" || delta.kind === "replaceNode") && delta.reparent)) continue;
        if (delta.kind !== "add") {
            const old = siblings(before.nodes.get(id)!.parent ?? null).ids;
            old.splice(old.indexOf(id), 1);
        }
        pending.delete(id);
        const parent = after.nodes.get(id)!.parent ?? null;
        const { ids, rank } = siblings(parent);
        let index = rank.get(id)!;
        // A new parent carries its final children already. Elsewhere a sibling
        // still awaiting a move or deletion must count toward the current index
        // but cannot determine which two siblings we settle between.
        if (!parent || !added.has(parent)) {
            const next = ids.findIndex(other => !pending.has(other) && (rank.get(other) ?? -1) > index);
            index = next === -1 ? ids.length : next;
            ids.splice(index, 0, id);
        }
        deltas.set(id, delta.kind === "add" ? { ...delta, index } : { ...delta, reparent: { parent, index } });
    }
}

export class TransactionAction extends Action {
    private componentActions: Array<Action>;
    private transactionName: string;

    constructor(document: ReadonlyDocument, transactionName: string, actions: Array<Action>) {
        super(document);
        this.transactionName = transactionName;
        this.componentActions = actions;
    }

    /**
     * A transaction is valid if it has at least one component action. Per-action
     * validity depends on intermediate state and is enforced during execute()
     * (which the dispatcher runs inside a try/catch), so we don't pre-validate
     * against the original document — that would wrongly reject create-then-edit.
     */
    public validate(): boolean {
        return this.componentActions.length > 0;
    }

    public execute(): MutationResult {
        if (!this.validate()) {
            throw new Error(`Transaction "${this.transactionName}" has no actions.`);
        }

        // Simulate on a throwaway copy so each action observes prior effects and
        // the real document is never touched if any step fails.
        const working = cloneWorkingDocument(this.document);

        const addedIds = new Set<string>();
        const deletedIds = new Set<string>();
        let indexedAdd = false;
        const propertyEdits = new Map<string, PatchDelta>();
        const replacements = new Set<string>();
        const initialPrefabs = working.prefabs;
        // Document deltas are whole values. Keep the last one of each kind, so a
        // transaction can import shared assets and place a prefab in the same edit.
        const documentDeltas = new Map<string, NodeDelta>();

        for (const action of this.componentActions) {
            action.rebind(working);
            if (!action.validate()) {
                throw new Error(
                    `Transaction "${this.transactionName}" failed validation at step: ${action.constructor.name}`
                );
            }
            const result = action.execute();
            if (!result.success) {
                throw new Error(
                    `Transaction "${this.transactionName}" failed at step: ${action.constructor.name}`
                );
            }

            for (const [nodeId, delta] of result.propertyDeltas) {
                if (delta.kind === "add") {
                    if (this.document.nodes.has(nodeId)) {
                        // Deleted and recreated. The original still occupies a slot in the live tree.
                        replacements.add(nodeId);
                        propertyEdits.set(nodeId, { kind: "patch", reparent: { parent: delta.node.parent ?? null } });
                    } else {
                        addedIds.add(nodeId);
                        if (delta.index !== undefined) indexedAdd = true;
                    }
                    deletedIds.delete(nodeId);
                } else if (delta.kind === "delete") {
                    deletedIds.add(nodeId);
                    addedIds.delete(nodeId);
                    propertyEdits.delete(nodeId);
                    replacements.delete(nodeId);
                } else if (delta.kind === "replaceNode") {
                    replacements.add(nodeId);
                    if (delta.reparent) propertyEdits.set(nodeId, { kind: "patch", reparent: delta.reparent });
                } else if (delta.kind === "patch") {
                    const prev = propertyEdits.get(nodeId) ?? { kind: "patch" as const };
                    propertyEdits.set(nodeId, mergePatch(prev, delta));
                } else {
                    documentDeltas.set(delta.kind, delta);
                }
            }

            applyMutationsToDocument(working, result.propertyDeltas);
        }

        // Collapse the simulated result into one net delta per node.
        const finalDeltas = new Map<string, NodeDelta>();

        // Nodes created (and not later deleted) in this transaction: emit a
        // single __addNode carrying their final simulated state, so any edits
        // applied afterward are already baked in.
        // A later action may move a new child into a parent created after it.
        // Emit that parent first so the add resolves its destination.
        const chain: Node[] = [];
        for (const id of addedIds) {
            let node = working.nodes.get(id);
            while (node && addedIds.has(node.id) && !finalDeltas.has(node.id)) {
                chain.push(node);
                if (chain.length > addedIds.size) throw new Error("Cycle among newly created nodes.");
                node = node.parent ? working.nodes.get(node.parent) : undefined;
            }
            while (chain.length) {
                const next = chain.pop()!;
                finalDeltas.set(next.id, { kind: "add", node: next });
            }
        }
        // A replacement carries the final simulated state, including patches that ran
        // before or after it. Forward any explicit move separately from the node's links.
        for (const id of replacements) {
            if (addedIds.has(id)) continue;
            const reparent = propertyEdits.get(id)?.reparent;
            finalDeltas.set(id, { kind: "replaceNode", node: working.nodes.get(id)!, ...(reparent && { reparent }) });
        }
        // Pre-existing nodes that were only edited.
        for (const [id, deltas] of propertyEdits) {
            if (addedIds.has(id) || deletedIds.has(id) || replacements.has(id)) continue;
            finalDeltas.set(id, deltas);
        }
        // Pre-existing nodes that were deleted (a node added then deleted in the
        // same transaction is a net no-op and is skipped).
        for (const id of deletedIds) {
            if (!this.document.nodes.has(id)) continue;
            finalDeltas.set(id, { kind: "delete" });
        }
        const moves = new Set<string>();
        for (const [id, patch] of propertyEdits) if (patch.reparent) moves.add(id);
        if (indexedAdd || moves.size) orderPlacements(this.document, working, finalDeltas, addedIds, moves);

        // A delete may have detached one instance since the last explicit library edit.
        if (working.prefabs !== initialPrefabs) {
            documentDeltas.set("prefabs", { kind: "prefabs", prefabs: working.prefabs });
        }
        for (const [kind, delta] of documentDeltas) finalDeltas.set(documentDeltaKey(kind), delta);

        return {
            // The document-delta keys are NOT node ids — leaking one would seed the geometry
            // dirty-tracker with a ghost and break the variables-delta contract ("updatedNodeIds
            // stays empty for doc-level changes"). Matched by PREFIX now that there are several.
            updatedNodeIds: new Set([...finalDeltas.keys()].filter(k => !isDocumentDeltaKey(k))),
            propertyDeltas: finalDeltas,
            success: true
        };
    }

    public serialize(): ActionPayload {
        return {
            actionId: "TransactionAction",
            payload: {
                name: this.transactionName,
                actions: this.componentActions.map(action => action.serialize())
            },
            timestamp: Date.now()
        };
    }

    public getActions(): Array<Action> {
        return [...this.componentActions];
    }

    public getTransactionName(): string {
        return this.transactionName;
    }
}
