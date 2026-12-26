/**
 * @module SpawnTemplateField
 * @description Select a scene hierarchy from rules, graphs or functions using stable node IDs.
 */
import React from "react";
import { spawnTemplateError } from "../core/runtime/SpawnHierarchy";
import type { ReadonlyDocument } from "../core/document/Document";

/** Keep ordinary scene-node targets available to existing projects. Put prepared roots first. */
function spawnTemplateOptions(doc: ReadonlyDocument): Map<string, string> {
    const options = new Map<string, string>();
    for (const prefab of doc.prefabs ?? []) {
        for (const instance of prefab.instances) {
            if (instance.spawnTemplate && doc.nodes.has(instance.rootId)) {
                const size = instance.nodeIds.length;
                options.set(instance.rootId, `Spawn · ${prefab.name} · ${size} ${size === 1 ? "node" : "nodes"} · ${instance.rootId.slice(0, 8)}`);
            }
        }
    }
    for (const node of doc.nodes.values()) {
        const name = node.name || node.type.replace(/^core\./, "");
        if (!options.has(node.id)) options.set(node.id,
            `${name}${node.children.length ? " · hierarchy" : ""} · ${node.id.slice(0, 8)}`);
    }
    return options;
}

export interface SpawnOptions {
    objects?: ReadonlyMap<string, string> | ReadonlyDocument;
}

export function SpawnTemplateField({ label, objects, value, onChange }: SpawnOptions & {
    label: string; value: string; onChange: (id: string) => void;
}) {
    if (!objects) return <input aria-label={label} value={value} onChange={e => onChange(e.target.value)} />;
    // Avoid walking large scenes on Inspector renders with no spawn fields.
    const options = "nodes" in objects ? spawnTemplateOptions(objects) : objects;
    const error = "nodes" in objects && options.has(value)
        ? spawnTemplateError(objects, value, objects.nodes.get(value)?.spatial3d ? "3d" : "2d")
        : null;
    return <><select aria-label={label} value={value} style={{ maxWidth: "100%" }}
        title="Copies this node and its children. Prepare a hidden root in Library → Scenes & prefabs."
        onChange={e => onChange(e.target.value)}>
        {!options.has(value) && <option value={value}>Choose a template…</option>}
        {[...options].map(([id, text]) => <option key={id} value={id}>{text}</option>)}
    </select>
        {error && <small role="alert" style={{ color: "#ffb19e" }}>{error}</small>}
    </>;
}
