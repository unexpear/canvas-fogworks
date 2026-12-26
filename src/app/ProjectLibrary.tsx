/**
 * @module ProjectLibrary
 * @description Editor library for asset maintenance, scene exchange and linked instance authoring.
 */
import React, { useEffect, useRef, useState } from "react";
import { PrefabAction, PrefabCommand } from "../core/actions/PrefabAction";
import type { ConflictChoices, ConflictRow } from "../core/actions/ConflictReview";
import { ConflictPanel } from "./ConflictPanel";
import { findPrefabInstance, prefabInstancePath, prefabOverrides, PrefabOverride } from "../core/document/PrefabInstances";
import { PREFAB_NAME_LIMIT } from "../core/document/Prefabs";
import { ProjectAssets, ProjectAssetsProps } from "./ProjectAssets";
import { LocalTreeChanges, PrefabHierarchy } from "./PrefabHierarchy";
import { SceneTransferButtons } from "./SceneTransferButtons";
import type { ExternalSceneControls } from "./ExternalScenes";

interface LibraryProps extends ProjectAssetsProps {
    selectedId: string | null;
    initialScenes?: boolean;
    externalScenes?: ExternalSceneControls;
    onClose: () => void;
}
const styles = `
.cf-library{margin:auto;box-sizing:border-box;width:min(790px,96vw);max-height:92vh;padding:0;overflow:hidden;
 border:1px solid #40405c;border-radius:10px;color:#eeeefa;background:#141423;
 font:13px/1.5 system-ui,sans-serif;color-scheme:dark;box-shadow:0 20px 80px #0008}
.cf-library::backdrop{background:#05051099}
.cf-library .cl-row{display:flex;align-items:center;flex-wrap:wrap;gap:7px}
.cf-library .cl-header{display:flex;align-items:center;justify-content:space-between;padding:14px 18px;
 background:#1c1c30;border-bottom:1px solid #313149}
.cf-library h2,.cf-library h3{margin:0;line-height:1.4;font-size:16px;overflow-wrap:anywhere}
.cf-library h3{font-size:14px}
.cf-library p{color:#aaaac7;margin:5px 0 10px;font-size:12px}
.cf-library small{color:#aaaac7;font-size:11px;overflow-wrap:anywhere}
.cf-library input,.cf-library select,.cf-library button{box-sizing:border-box;min-width:0;max-width:100%;
 padding:6px 9px;font:inherit;font-size:12px;border:1px solid #393951;border-radius:5px;color:#e9e9fa;background:#25253d}
.cf-library input,.cf-library select{background:#10101f}
.cf-library input:focus-visible,.cf-library button:focus-visible,.cf-library select:focus-visible{outline:2px solid #61dcc3;outline-offset:1px}
.cf-library button{cursor:pointer}
.cf-library button:disabled{cursor:default;opacity:.45}
.cf-library button:hover:enabled{border-color:#9d94cd!important}
.cf-library button.cl-mint{background:#7ee1cb;border-color:#7ee1cb;color:#101e22;font-weight:650}
.cf-library button.cl-tabs{background:transparent;color:#b6b6d3;border:0;font-size:13px}
.cf-library button[aria-pressed=true]{color:#a2f1df;background:#213b3d;border-color:#457772}
.cf-library .cl-main{overflow-y:auto;max-height:calc(92vh - 66px);box-sizing:border-box;padding:16px 18px 18px}
.cf-library .cl-split{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:14px}
.cf-library .cl-card{border:1px solid #30304b;padding:14px;border-radius:7px;background:#1b1b2e;min-width:0;overflow-wrap:anywhere}
.cf-library .cl-list{display:grid;gap:5px;max-height:275px;overflow:auto;padding:3px;margin:6px -3px 0}
.cf-library .cl-list button{text-align:left;padding:8px 10px;overflow-wrap:anywhere}
.cf-library .cl-list small{display:block;margin-top:2px}
.cf-library .cl-label{display:block;color:#aaaac7;font-size:11px;letter-spacing:.06em;text-transform:uppercase;margin-bottom:6px}
.cf-library details{margin-top:10px}
.cf-library summary{cursor:pointer;color:#c9c4f9;font-size:12px}
@media(max-width:650px){.cf-library .cl-main{max-height:calc(92vh - 110px)}.cf-library .cl-split{grid-template-columns:1fr}.cf-library .cl-header{flex-wrap:wrap;gap:6px}}
`;

function Scenes({ dispatcher, selectedId, externalScenes, isProjectCurrent, onSelect, onChanged, onClose }: LibraryProps) {
    const doc = dispatcher.getDocument();
    const selected = selectedId ? doc.nodes.get(selectedId) : null;
    const path = selected ? prefabInstancePath(doc, selected.id) : [];
    const link = path.length ? path[path.length - 1] : null;
    let enclosing = null;
    for (let parent = link ? null : selected?.parent; parent && !enclosing; parent = doc.nodes.get(parent)?.parent) {
        enclosing = findPrefabInstance(doc, parent);
    }
    const [chosen, choose] = useState(link?.prefab.id ?? "");
    const [query, search] = useState("");
    const [name, setName] = useState("");
    const [rename, setRename] = useState<string | null>(null);
    const [removing, setRemoving] = useState(false);
    const [notice, setNotice] = useState({ text: "", error: false });
    const [parent, setParent] = useState("");
    const [offset, setOffset] = useState<string[] | null>(null);
    const prefabs = doc.prefabs ?? [];
    const matches = prefabs.filter(p => p.name.toLowerCase().includes(query.trim().toLowerCase()));
    const prefab = matches.find(p => p.id === chosen) ?? matches[0];
    const revision = dispatcher.getHistoryCheckpoint();
    const [review, setReview] = useState<{ revision: string; command: PrefabCommand; success: string;
        rows: readonly ConflictRow[]; choices: ConflictChoices; pass: number }>();
    useEffect(() => { setRename(null); setRemoving(false); setOffset(null); }, [prefab?.id, revision]);
    const root = prefab?.nodes.find(n => n.id === prefab.rootId);
    const spatial = !!root?.spatial3d;
    const count = prefab?.instances.length ?? 0;
    const bound = new Set(prefabs.flatMap(p => p.instances.flatMap(i => i.nodeIds.map(pair => pair.nodeId))));
    const destination = parent && doc.nodes.has(parent) ? parent : "";
    const host = destination ? findPrefabInstance(doc, destination)?.prefab : null;
    const parents = prefabs.filter(p => p.nested?.some(n => n.prefabId === prefab?.id));
    // Reuse the first free default position, even after a source or an earlier copy is deleted.
    const origin = root?.spatial3d?.transform.position ?? root?.geometry;
    const occupied = new Set<number>();
    for (const instance of prefab?.instances ?? []) {
        const node = doc.nodes.get(instance.rootId);
        const point = node?.spatial3d?.transform.position ?? node?.geometry;
        if (origin && point && (node?.parent ?? "") === destination) occupied.add(point.x - origin.x);
    }
    const step = spatial ? 2 : 32;
    let free = 0;
    while (occupied.has(free) && free + step <= 10000) free += step;
    const distance = offset ?? [String(free), spatial ? "0" : String(free), "0"];
    const label = (id: string) => {
        const node = doc.nodes.get(id);
        return node ? (node.name || node.type.replace(/^core\./, "")) + " · " + id.slice(0, 8) : id;
    };
    const feedback = useRef<HTMLDivElement>(null);
    const message = (text: string, error = false) => setNotice({ text, error });
    useEffect(() => {
        if (notice.error) feedback.current?.scrollIntoView?.({ block: "nearest" });
    }, [notice]);
    const focusPrefab = (id: string) => {
        choose(id); setParent(""); setOffset(null); setRename(null); setRemoving(false); message("");
    };
    const select = (id: string) => {
        const owner = findPrefabInstance(dispatcher.getDocument(), id);
        if (owner) { focusPrefab(owner.prefab.id); search(""); }
        setName("");
        onSelect(id);
    };
    const run = (command: PrefabCommand, success: string, choices: ConflictChoices = {}) => {
        if (!isProjectCurrent() || review && dispatcher.getHistoryCheckpoint() !== review.revision) {
            setReview(undefined);
            return message("The project changed. Review the prefab again.", true);
        }
        const action = new PrefabAction(dispatcher.getDocument(), command, choices);
        if (!dispatcher.dispatchAction(action).success) {
            if (action.conflicts.length) {
                setReview({ revision, command, success, rows: action.conflicts, choices, pass: (review?.pass ?? 0) + 1 });
                const unresolved = action.conflicts.some(row => !row.options.some(o => o.value === choices[row.key]));
                return message(unresolved ? "" : action.getError() ?? "Check your decisions.", true);
            }
            return message(action.getError() ?? "Prefab edit failed.", true);
        }
        setReview(undefined);
        if (command.kind === "capture") { search(""); setName(""); }
        if (command.kind === "rename") search("");
        focusPrefab(action.getPrefabId());
        if (action.getCreatedRootId()) select(action.getCreatedRootId()!);
        message(review ? "Prefab conflicts resolved. Undo restores the previous version." : success);
        onChanged();
    };
    if (review) return <>
        {notice.text && <p role="alert" style={{ color: "#ffb19e" }}>{notice.text}</p>}
        <ConflictPanel key={review.pass} title="Prefab conflicts" rows={review.rows} initialChoices={review.choices}
            onCancel={() => { setReview(undefined); message(""); }}
            onApply={choices => run(review.command, review.success, choices)} />
    </>;
    let changes: PrefabOverride[] = [], conflict = "";
    if (link) {
        try { changes = prefabOverrides(doc, link.prefab, link.binding); }
        catch (error) { conflict = error instanceof Error ? error.message : "The instance hierarchy changed."; }
    }
    const current = link && { id: link.prefab.id, rootId: link.binding.rootId };
    const defaultName = selected?.name || selected?.type.replace(/^core\./, "") || "New prefab";
    return <>
        <div className="cl-row" style={{ justifyContent: "space-between", marginBottom: 12 }}>
            <div><h3>Reusable scenes</h3><small>Capture a hierarchy or import a single-root project.</small></div>
            <SceneTransferButtons dispatcher={dispatcher} externalScenes={externalScenes} prefabId={prefab?.id ?? null} isProjectCurrent={isProjectCurrent}
                onImported={id => { search(""); focusPrefab(id); onChanged(); }} onMessage={message} />
        </div>
        {notice.text && <div ref={feedback} role={notice.error ? "alert" : "status"} style={{ color: notice.error ? "#ffb19e" : "#8ce4d3",
            marginBottom: 10, overflowWrap: "anywhere" }}>{notice.text}</div>}
        <div className="cl-card" style={{ marginBottom: 14 }}>
            <div className="cl-row">
                <label htmlFor="cf-scene-node">Scene node</label>
                <select id="cf-scene-node" value={selected?.id ?? ""} style={{ flex: 1 }} onChange={e => select(e.target.value)}>
                    <option value="" disabled>{doc.nodes.size ? "Choose a node…" : "Add a node to the scene first"}</option>
                    {[...doc.nodes.keys()].map(id => <option key={id} value={id}>{label(id)}</option>)}
                </select>
                {selected && <button onClick={onClose}>Edit in scene</button>}
            </div>
            {link && current ? <>
                <div className="cl-row" style={{ marginTop: 12 }}>
                    {path.slice(0, -1).map(p => <React.Fragment key={p.prefab.id}>
                        <button title="Select the containing instance" onClick={() => select(p.binding.rootId)}>{p.prefab.name}</button> ›
                    </React.Fragment>)}
                    <strong style={{ color: "#9ee6d6" }}>{link.prefab.name}</strong>
                    <small>{link.binding.spawnTemplate ? "Spawn template" : path.length > 1 ? "Nested" : "Linked"}</small>
                    <span style={{ flex: 1 }} />
                    <button disabled={!changes.length || !!conflict || !!link.prefab.source} onClick={() => run({ kind: "apply", ...current },
                        "Updated the prefab and linked instances. Local overrides were preserved.")}>Apply to all</button>
                    <button disabled={!changes.length || !!conflict} onClick={() => run({ kind: "revert", ...current },
                        "Instance reverted. Placement and player control were kept.")}>Revert all</button>
                    {path.length === 1 && <button onClick={() => run({ kind: "detach", ...current }, "Detached this instance. Its nodes remain editable.")}>Detach</button>}
                </div>
                {link.prefab.source && <p>Sync from the linked file or unlink it to apply your edits to the definition.</p>}
                {path.length > 1 && <p>Choose a parent above to edit its overrides or unlink a nested prefab.</p>}
                {conflict ? <LocalTreeChanges doc={doc} link={link} run={run} /> : changes.length ? <details open>
                    <summary>{changes.length} local override{changes.length === 1 ? "" : "s"}</summary>
                    <div style={{ maxHeight: 140, overflow: "auto" }}>{changes.map(field =>
                        <div key={JSON.stringify(field)} className="cl-row" style={{ marginTop: 5 }}>
                            <small style={{ flex: 1 }}>{label(field.nodeId)} / {field.path.join(".")}</small>
                            <button aria-label={`Revert ${field.path.join(".")} on ${label(field.nodeId)}`}
                                onClick={() => run({ kind: "revert", ...current, field }, "Property reverted.")}>Revert</button>
                        </div>)}</div>
                </details> : <small>Up to date · Root position and player control stay local.</small>}
            </> : enclosing ? <div className="cl-row" style={{ marginTop: 10 }}>
                <small>New child of {enclosing.prefab.name}</small>
                <button onClick={() => select(enclosing.binding.rootId)}>Review hierarchy</button>
            </div> : <div className="cl-row" style={{ marginTop: 10 }}>
                <input aria-label="Prefab name" maxLength={PREFAB_NAME_LIMIT} placeholder={selected ? defaultName : "Prefab name"}
                    value={name} onChange={e => setName(e.target.value)} style={{ flex: 1 }} />
                <button className="cl-mint" disabled={!selected} onClick={() => selected && run({
                    kind: "capture", name: (name.trim() || defaultName).slice(0, PREFAB_NAME_LIMIT), rootId: selected.id
                }, "Prefab saved. This hierarchy is its first linked instance.")}>Create prefab</button>
            </div>}
        </div>
        <div className="cl-split">
            <div>
                <label className="cl-label" htmlFor="cf-find-prefab">Prefabs · {prefabs.length}</label>
                <input id="cf-find-prefab" aria-label="Search prefabs" type="search" style={{ width: "100%" }}
                    value={query} onChange={e => { search(e.target.value); focusPrefab(""); }} placeholder="Filter by name…" />
                <div className="cl-list">{matches.map(p => <button key={p.id} aria-pressed={p === prefab}
                    onClick={() => focusPrefab(p.id)}><strong>{p.name}</strong>
                    <small>{p.nodes.find(n => n.id === p.rootId)?.spatial3d ? "3D" : "2D"} · {p.nodes.length} {p.nodes.length === 1 ? "node" : "nodes"} · {p.instances.length} direct{p.nested?.length ? ` · ${p.nested.length} nested` : ""}</small>
                    {p.source && <small style={{ color: externalScenes?.status(p.id)?.error ? "#ffb19e" : "#8ce4d3" }}>
                        {externalScenes?.status(p.id)?.error ? "Check link" : "Linked file"} · {p.source.path}</small>}
                </button>)}</div>
            </div>
            {prefab ? <div className="cl-card">
                {rename !== null ? <div className="cl-row">
                    <input aria-label="New prefab name" style={{ flex: 1 }} value={rename} maxLength={PREFAB_NAME_LIMIT}
                        onChange={e => setRename(e.target.value)} />
                    <button disabled={!rename.trim()} onClick={() => run({ kind: "rename", id: prefab.id, name: rename }, "Prefab renamed.")}>Save name</button>
                    <button onClick={() => setRename(null)}>Cancel</button>
                </div> : <div className="cl-row">
                    <h3 style={{ flex: 1 }}>{prefab.name}</h3>
                    <button onClick={() => { setRename(prefab.name); setRemoving(false); }}>Rename</button>
                    <button onClick={() => setRemoving(true)}>Remove</button>
                </div>}
                {removing && <div style={{ marginTop: 10 }}>
                    <p>Remove this prefab and unlink its instances? All placed nodes stay in the scene.</p>
                    <div className="cl-row"><button onClick={() => run({ kind: "remove", id: prefab.id }, "Prefab removed. Undo restores its links.")}>Remove prefab</button>
                    <button onClick={() => setRemoving(false)}>Cancel</button></div>
                </div>}
                <div className="cl-row" style={{ marginTop: 12 }}>
                    {parents.length > 0 && <><small>Used in</small>{parents.map(p =>
                        <button key={p.id} onClick={() => { search(""); focusPrefab(p.id); }}>{p.name}</button>)}</>}
                </div>
                {!prefab.source && <PrefabHierarchy key={prefab.id} prefab={prefab} library={prefabs} run={run}
                    openChild={id => { search(""); focusPrefab(id); }} />}
                <div className="cl-row" style={{ marginTop: 12 }}>
                    <label htmlFor="cf-place-parent">Place under</label>
                    <select id="cf-place-parent" style={{ flex: 1 }} value={destination}
                        onChange={e => { setParent(e.target.value); setOffset(null); }}>
                        <option value="">Scene root</option>
                        {[...doc.nodes.keys()].map(id => <option key={id} value={id}>{label(id)}{bound.has(id) ? " · linked" : ""}</option>)}
                    </select>
                </div>
                {host && <p style={{ color: "#ffd18e" }}>This adds {prefab.name} to every instance of {host.name}, including nested copies.</p>}
                <p>Local offset from the saved position in {spatial ? "3D units" : "canvas pixels"}.</p>
                <div className="cl-row">
                    {(spatial ? ["X", "Y", "Z"] : ["X", "Y"]).map((axis, i) => <label key={axis} style={{ flex: 1 }}>{axis}
                        <input style={{ width: "100%" }} aria-label={`Prefab offset ${axis}`} type="number" step="any" value={distance[i]}
                            onChange={e => setOffset(distance.map((d, index) => i === index ? e.target.value : d))} />
                    </label>)}
                    <button className="cl-mint" style={{ alignSelf: "end" }} disabled={distance.some(d => !d.trim())}
                        onClick={() => run({ kind: "place", id: prefab.id, parentId: destination || null, offset: { x: Number(distance[0]), y: Number(distance[1]), z: Number(distance[2]) } },
                            host ? `Nested in ${host.name} and updated all instances.` : "Linked instance placed and selected.")}>
                        {host ? `Nest in ${host.name}` : "Place instance"}</button>
                </div>
                <div className="cl-row" style={{ margin: "12px 0" }}>
                    <button onClick={() => run({ kind: "place", id: prefab.id, spawnTemplate: true, offset: { x: 0, y: 0, z: 0 } },
                        "Hidden hierarchy placed. In Logic, add Spawn actor and select this template.")}>Place spawn template</button>
                    <small style={{ flex: 1, minWidth: 140 }}>Creates a hidden scene root for Spawn actor in Logic.</small>
                </div>
                <details open={count > 0 && count <= 4}><summary>Direct instances ({count})</summary>
                    <div className="cl-list">{prefab.instances.map(i => <button key={i.rootId} aria-pressed={current?.rootId === i.rootId}
                        disabled={!doc.nodes.has(i.rootId)} onClick={() => select(i.rootId)}>{i.spawnTemplate ? "Spawn · " : ""}{label(i.rootId)}</button>)}</div>
                    {!count && <small>Place an instance to edit this prefab.</small>}
                </details>
            </div> : <div className="cl-card"><h3>{query ? "No matching prefabs" : "Build once, place again"}</h3>
                <p>{query ? "Try a different name." : "Save a node and its children together. Each linked instance keeps its own edits when you update the others."}</p>
            </div>}
        </div>
    </>;
}

export function ProjectLibrary(props: LibraryProps) {
    const { dispatcher, selectedId, onClose, failures } = props;
    const [scenes, setScenes] = useState(() => !!props.initialScenes || (!!selectedId && !!findPrefabInstance(dispatcher.getDocument(), selectedId)));
    const dialog = useRef<HTMLDialogElement>(null);
    useEffect(() => {
        const element = dialog.current!;
        element.showModal();
        return () => element.close();
    }, []);
    return <dialog className="cf-library" aria-labelledby="cf-library-title" ref={dialog}
        onCancel={e => { e.preventDefault(); onClose(); }} onKeyDown={e => e.stopPropagation()}>
        <style>{styles}</style>
        <div className="cl-header">
            <h2 id="cf-library-title">Project library</h2>
            <div className="cl-row">
                <button className="cl-tabs" aria-pressed={!scenes} onClick={() => setScenes(false)}>Assets{failures.size ? ` · ${failures.size} failed` : ""}</button>
                <button className="cl-tabs" aria-pressed={scenes} onClick={() => setScenes(true)}>Scenes &amp; prefabs{props.externalScenes?.problems ? ` · ${props.externalScenes.problems} failed` : ""}</button>
            </div>
            <button aria-label="Close library" onClick={onClose}>✕</button>
        </div>
        <div className="cl-main">{scenes ? <Scenes {...props} /> : <ProjectAssets {...props}
            onSelect={id => { props.onSelect(id); onClose(); }} />}</div>
    </dialog>;
}
