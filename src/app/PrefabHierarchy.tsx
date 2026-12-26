/**
 * @module PrefabHierarchy
 * @description Inspect and change template ownership, sibling order and linked branches in the Library.
 */
import React, { useEffect, useState } from "react";
import type { PrefabCommand } from "../core/actions/PrefabAction";
import { actorHierarchyIds } from "../core/document/ActorHierarchy";
import type { DeepReadonly, ReadonlyDocument } from "../core/document/Document";
import type { Node } from "../core/document/Node";
import type { ProjectPrefab } from "../core/document/Prefabs";
import type { PrefabLink } from "../core/document/PrefabInstances";

type Tree = DeepReadonly<ProjectPrefab>;
type Run = (command: PrefabCommand, success: string) => void;

/** A nested definition owns its entire subtree and appears as one movable row in the containing tree. */
export function PrefabHierarchy({ prefab, library, openChild, run }: {
    prefab: Tree; library: readonly Tree[]; openChild: (id: string) => void; run: Run;
}) {
    const [active, select] = useState(prefab.rootId);
    const [parent, choose] = useState("");
    const [child, add] = useState("");
    const [confirm, ask] = useState<"remove" | "unlink" | null>(null);
    useEffect(() => { ask(null); choose(""); }, [prefab, active]);
    const nodes = new Map(prefab.nodes.map(n => [n.id, n]));
    const slots = new Map(prefab.nested?.map(s => [s.rootId, s.prefabId]));
    const names = new Map(library.map(p => [p.id, p.name]));
    const rows: { node: DeepReadonly<Node>; depth: number }[] = [];
    const visit = (id: string, depth: number) => {
        const node = nodes.get(id)!;
        rows.push({ node, depth });
        if (!slots.has(id)) node.children.forEach(child => visit(child, depth + 1));
    };
    visit(prefab.rootId, 0);
    const name = (id: string) => names.get(slots.get(id)!) || nodes.get(id)?.name || nodes.get(id)!.type.replace(/^core\./, "");
    const selected = rows.find(r => r.node.id === active)?.node ?? nodes.get(prefab.rootId)!;
    const nodeId = selected.id, id = prefab.id, slot = slots.get(nodeId);
    const siblings = selected.parent ? nodes.get(selected.parent)!.children : [];
    const index = siblings.indexOf(nodeId);
    const branch = new Set(actorHierarchyIds({ nodes }, nodeId));
    const destinations = rows.filter(({node}) => !slots.has(node.id) && !branch.has(node.id) && selected.parent !== node.id);
    const move = (parentId: string, index: number) => {
        run({ kind: "moveBranch", id, nodeId, parentId, index }, "Moved the branch in every copy. Local coordinates were kept.");
        choose("");
    };
    const candidates = library.filter(p => p.id !== id);
    return <details className="cl-hierarchy">
        <summary>Edit hierarchy · {prefab.nodes.length} {prefab.nodes.length === 1 ? "node" : "nodes"}</summary>
        <p>Changes affect every copy of {prefab.name}. Select a branch to move or remove it.</p>
        <div className="cl-list" role="group" aria-label="Prefab hierarchy" style={{ maxHeight: 174, gap: 2 }}>
            {rows.map(({node, depth}) => <button key={node.id} aria-pressed={node.id === nodeId} type="button"
                style={{ padding: "5px 8px", paddingLeft: 8 + Math.min(10, depth) * 13, display: "flex", gap: 6 }}
                onClick={() => { select(node.id); choose(""); ask(null); add(""); }}>
                <span aria-hidden="true">{depth ? "↳" : "◆"}</span>
                <span style={{ flex: 1 }}>{name(node.id)}</span>
                {slots.has(node.id) && <small style={{ color: "#8ce4d3" }}>Linked</small>}
                <small>{node.id.slice(0, 8)}</small>
            </button>)}
        </div>
        {selected.parent && <>
            <div className="cl-row" style={{ marginTop: 8 }}>
                <button disabled={index <= 0} onClick={() => move(selected.parent!, index - 1)}>Move up</button>
                <button disabled={index >= siblings.length - 1} onClick={() => move(selected.parent!, index + 1)}>Move down</button>
                <button style={{ color: "#ffb19e" }} onClick={() => ask("remove")}>Remove branch…</button>
            </div>
            {confirm === "remove" && <div role="group" aria-label="Confirm branch removal">
                <p>Remove {name(nodeId)} and its descendants ({branch.size} total per copy) from every {prefab.name}?
                    {slot && " Its linked definition stays in the library."}</p>
                <div className="cl-row">
                    <button onClick={() => {
                        ask(null);
                        run({ kind: "removeBranch", id, nodeId }, "Removed the branch from all copies. Undo restores it.");
                    }}>Remove branch</button>
                    <button onClick={() => ask(null)}>Cancel</button>
                </div>
            </div>}
            {!!destinations.length && <div className="cl-row" style={{ marginTop: 8 }}>
                <select aria-label="New branch parent" value={parent} onChange={e => choose(e.target.value)} style={{ flex: 1 }}>
                    <option value="">Move under…</option>
                    {destinations.map(({node}) => <option key={node.id} value={node.id}>{name(node.id)} · {node.id.slice(0, 8)}</option>)}
                </select>
                <button disabled={!destinations.some(d => d.node.id === parent)}
                    onClick={() => move(parent, nodes.get(parent)!.children.length)}>Move branch</button>
            </div>}
        </>}
        {slot ? <div className="cl-row" style={{ marginTop: 8 }}>
            <button onClick={() => openChild(slot)}>Edit {name(nodeId)} definition</button>
            {confirm === "unlink" ? <>
                <p>Unlink this branch across every {prefab.name} instance? Its nodes and deeper links stay in place.</p>
                <button onClick={() => {
                    ask(null);
                    run({ kind: "unlinkNested", id, rootId: nodeId }, "Child unlinked across this prefab. Undo restores the link.");
                }}>Unlink child</button>
                <button onClick={() => ask(null)}>Cancel</button>
            </> : <button onClick={() => ask("unlink")}>Unlink…</button>}
        </div>
            : candidates.length > 0 && <div className="cl-row" style={{ marginTop: 8 }}>
                <select aria-label="Nested child prefab" style={{ flex: 1 }} value={child} onChange={e => add(e.target.value)}>
                    <option value="">Add prefab under {name(nodeId)}…</option>
                    {candidates.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
                <button disabled={!names.has(child)} onClick={() => {
                    run({ kind: "nestBranch", id, childId: child, parentId: nodeId }, "Added the linked branch to all copies.");
                    add("");
                }}>Add branch</button>
            </div>}
    </details>;
}

/** Surface structural differences separately from property overrides. */
export function LocalTreeChanges({ doc, link, run }: { doc: ReadonlyDocument; link: PrefabLink; run: Run }) {
    const { prefab, binding } = link;
    const current = { id: prefab.id, rootId: binding.rootId };
    let ids: string[];
    try { ids = actorHierarchyIds(doc, binding.rootId); }
    catch (error) { return <p role="alert">{String(error)}</p>; }
    const mapped = new Set(binding.nodeIds.map(p => p.nodeId));
    const additions = ids.filter(id => !mapped.has(id));
    if (binding.nodeIds.some(p => !ids.includes(p.nodeId))) {
        return <p role="alert">A child left the linked hierarchy. Move it back or detach the containing instance.</p>;
    }
    return <div style={{ borderLeft: "2px solid #e7bf80", paddingLeft: 10, marginTop: 10 }}>
        <strong>{additions.length ? `${additions.length} new ${additions.length === 1 ? "node" : "nodes"}` : "Local hierarchy changed"}</strong>
        {prefab.source ? <p>Restore the linked hierarchy before syncing or unlink the file to keep these changes.</p>
            : <p>Applying updates the hierarchy and properties of {prefab.name} across all its copies.</p>}
        <div className="cl-row">
            {!prefab.source && <button className="cl-mint" onClick={() => run({ kind: "apply", ...current },
                "Applied the hierarchy and properties to all copies.")}>Apply hierarchy</button>}
            {!additions.length && <button onClick={() => run({ kind: "restoreHierarchy", ...current },
                "Restored parents and sibling order. Local property edits were kept.")}>Restore hierarchy</button>}
        </div>
    </div>;
}
