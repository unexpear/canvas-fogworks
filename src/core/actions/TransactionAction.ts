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
        // Nodes created at ANY point in this transaction. `addedIds` is the live
        // set (the delete branch removes from it), so it cannot answer "did this
        // node exist before the transaction?" — and without that, a node added
        // then deleted emitted a __deleteNode for a node the real document never
        // had. This set makes the documented net-no-op skip actually fire.
        const everAdded = new Set<string>();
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
                    addedIds.add(nodeId);
                    everAdded.add(nodeId);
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
        for (const id of addedIds) {
            const node = working.nodes.get(id);
            if (node) finalDeltas.set(id, { kind: "add", node });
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
            if (everAdded.has(id)) continue; // created and destroyed within the transaction
            finalDeltas.set(id, { kind: "delete" });
        }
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
