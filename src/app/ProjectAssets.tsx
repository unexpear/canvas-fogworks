/**
 * @module ProjectAssets
 * @description Project-wide dependency browser, placement and reversible maintenance of 3D asset records.
 */

import React, { useEffect, useMemo, useRef, useState } from "react";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { SetAssets3DAction } from "../core/actions/SetAssets3DAction";
import type { MeshLibrary3D } from "../renderer/Scene3D";
import { ASSET_3D_ID_MAX, Asset3D, AssetImportSettings } from "../core/document/Spatial3D";
import "./ElectronAPI";
import { AssetImportPanel, importSummary } from "./AssetImportPanel";
import type { AssetReimportControls } from "./AssetReimport";
import { AssetReload, prepareAssetReload, ProjectAsset, projectAssetIndex, sourceAssetIds, unusedAssetIds } from "./ProjectAssetIndex";

export type { AssetReload } from "./ProjectAssetIndex";

export interface ProjectAssetsProps {
    dispatcher: ActionDispatcher;
    getProjectPath: () => string | null;
    isProjectCurrent: () => boolean;
    onSelect: (nodeId: string) => void;
    onChanged: () => void;
    onReloaded: (payload: AssetReload) => void;
    onReloadFailed?: (ids: string[], message: string) => void;
    failures: ReadonlyMap<string, string>;
    loaded?: ReadonlySet<string>;
    meshes?: MeshLibrary3D;
    reimport?: AssetReimportControls;
    onBrowse?: () => void;
    onPlaceMesh?: (meshAssetId: string) => void;
    onPlaceImage?: (src: string, name: string) => void;
}

const box: React.CSSProperties = { display: "grid", gap: 6, marginTop: 6, padding: "9px 11px" };
const dim = "#aaaac7", warn = "#ff9966";
const PAGE_SIZE = 40;
const kinds = { mesh: "Model", material: "Material", texture: "Texture", image: "Image" };

function sourceLabel(asset: ProjectAsset) {
    if (!/^data:/i.test(asset.source)) return asset.source;
    const mime = asset.source.slice(5, 64).split(/[;,]/)[0];
    return `Embedded ${mime}`;
}

function matchesAsset(asset: ProjectAsset, kind: string, usage: string, query: string): boolean {
    if (kind && kind !== asset.kind) return false;
    if (usage === "used" && !asset.owners.length || usage === "unused" && asset.owners.length
        || usage === "missing" && !asset.error) return false;
    if (!query) return true;
    const includes = (value: string) => value.toLowerCase().includes(query);
    return includes(asset.name) || includes(sourceLabel(asset)) || includes(asset.id)
        || asset.owners.some(owner => includes(owner.label) || !!owner.nodeId && includes(owner.nodeId));
}

interface RelinkPicker {
    id: string;
    project: string;
    revision: string;
    files: { path: string; relative: string }[];
    path: string;
}

export function ProjectAssets({ dispatcher, getProjectPath, isProjectCurrent, onSelect, onChanged, onReloaded, onReloadFailed,
                                failures, loaded, meshes, reimport, onBrowse, onPlaceMesh, onPlaceImage }: ProjectAssetsProps) {
    const doc = dispatcher.getDocument(), revision = dispatcher.getHistoryCheckpoint();
    const [search, setSearch] = useState("");
    const [kind, setKind] = useState("");
    const [usage, setUsage] = useState("");
    const [page, setPage] = useState(0);
    const [expanded, setExpanded] = useState("");
    const [rename, setRename] = useState<string | null>(null);
    const [review, setReview] = useState<string | null>(null);
    const [picker, setPicker] = useState<RelinkPicker | null>(null);
    const [settings, setSettings] = useState<{ id: string; project: string; revision: string }>();
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState(false);
    const mounted = useRef(false);
    useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    // Actions mutate the document in place. Include the revision when caching the index.
    const rows = useMemo(() => projectAssetIndex(doc, failures, loaded), [doc, revision, failures, loaded]);
    const unused = unusedAssetIds(rows);
    const query = search.trim().toLowerCase();
    const matches = rows.filter(asset => matchesAsset(asset, kind, usage, query));
    const lastPage = Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1);
    const start = Math.min(page, lastPage) * PAGE_SIZE;
    const project = getProjectPath(), api = window.electronAPI;
    const current = () => mounted.current && isProjectCurrent() && project === getProjectPath()
        && revision === dispatcher.getHistoryCheckpoint();

    function closeEditor() {
        setRename(null);
        setPicker(null);
        setReview(null);
        setSettings(undefined);
    }

    function commit(assets: Asset3D[]) {
        if (!current() || !dispatcher.dispatchAction(new SetAssets3DAction(doc, assets.length ? assets : undefined)).success) {
            setNotice("Could not update this asset table. Review the current project and try again.");
            return false;
        }
        closeEditor();
        return true;
    }

    async function chooseFolder(asset: ProjectAsset) {
        if (!api || !project || busy) return;
        closeEditor();
        setBusy(true);
        setNotice("");
        try {
            const folder = await api.pickFolder();
            if (!current() || !folder) return;
            const files = asset.kind === "mesh" ? await api.read3DFolder(folder) : await api.readEnvironmentFolder(folder);
            if (!current()) return;
            if (!files.length) setNotice(`No ${asset.kind === "mesh" ? "glTF or GLB" : "HDR"} files found in that folder.`);
            else setPicker({ id: asset.id, revision, project, files, path: "" });
        } catch (error) {
            if (current()) setNotice(error instanceof Error ? error.message : String(error));
        } finally { setBusy(false); }
    }

    async function reload(asset: ProjectAsset, file?: string, recipe?: AssetImportSettings) {
        if (!api || !project || busy) return;
        const resume = reimport?.beginManual();
        setBusy(true);
        setNotice(`Reading ${asset.name}…`);
        let plan;
        try {
            plan = await prepareAssetReload(doc, asset.id, api, project, file, recipe);
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            // Rejecting candidate settings or a replacement must preserve the previous cache.
            if (!file && !recipe && current()) onReloadFailed?.(sourceAssetIds(doc, asset), message);
            setNotice(current() ? `Could not load ${asset.name}. ${message}` : "Project changed during the read.");
            return;
        } finally { resume?.(); setBusy(false); }
        if (!current()) {
            setNotice("Project changed during the read. Choose the source again.");
            return;
        }
        if (plan.assets && !commit(plan.assets)) return;
        closeEditor();
        onReloaded(plan.reload);
        onChanged();
        setNotice(recipe ? `Applied import settings to ${plan.reload.source}. Undo restores the previous settings.`
            : `${plan.assets ? "Relinked" : "Reloaded"} ${plan.reload.source}.`);
    }

    return <section aria-label="Project assets" style={{ fontSize: 12 }}>
        {reimport && <div className="cl-row" style={{ marginBottom: 6 }}>
            <label title="Watch project models, external buffers, textures and HDR environments while editing">
                <input type="checkbox" checked={reimport.enabled}
                    onChange={event => reimport.setEnabled(event.target.checked)} /> Auto reimport
            </label>
            <button disabled={busy} onClick={reimport.check}>Check now</button>
            {reimport.status && <span role="status" style={{ color: dim }}>{reimport.status}</span>}
        </div>}
        <div className="cl-row" style={{ marginBottom: 6 }}>
            <input type="search" aria-label="Search project assets" placeholder="Search name, path, ID or owner…"
                style={{ flex: 1, minWidth: 155 }} value={search}
                onChange={event => { setSearch(event.target.value); setPage(0); }} />
            <select aria-label="Asset type" value={kind}
                onChange={event => { setKind(event.target.value); setPage(0); }}>
                <option value="">All types</option>
                {Object.entries(kinds).map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
            <select aria-label="Asset status" value={usage}
                onChange={event => { setUsage(event.target.value); setPage(0); }}>
                <option value="">All statuses</option>
                <option value="used">Used</option>
                <option value="unused">Unused</option>
                <option value="missing">Missing / failed</option>
            </select>
        </div>
        <div className="cl-row">
            <span aria-live="polite" style={{ flex: 1, color: dim }}>{matches.length} of {rows.length} assets</span>
            {onBrowse && <button className="cl-mint" onClick={onBrowse}>Browse folders</button>}
            {!!unused.size && <button disabled={busy}
                onClick={() => { closeEditor(); setReview(revision); }}>Review all unused ({unused.size})</button>}
        </div>
        {review === revision && <div className="cl-card" style={box}>
            Remove these unused records from the project? Files on disk stay in place.
            <div style={{ maxHeight: 92, overflowY: "auto", color: dim }}>
                {rows.filter(asset => asset.kind !== "image" && unused.has(asset.id))
                    .map(asset => <div key={asset.id}>{asset.name} · {asset.source}</div>)}
            </div>
            <div className="cl-row">
                <button style={{ color: warn }} disabled={busy} onClick={() => {
                    if (commit((doc.assets3d ?? []).filter(asset => !unused.has(asset.id)))) {
                        setNotice(`Removed ${unused.size} unused asset records. Undo restores them.`);
                        onChanged();
                    }
                }}>Remove unused</button>
                <button onClick={closeEditor}>Cancel</button>
            </div>
        </div>}
        {notice && <div role="status" style={{ marginTop: 6, overflowWrap: "anywhere" }}>{notice}</div>}
        {lastPage > 0 && <div className="cl-row" style={{ marginTop: 6 }}>
            <button disabled={!start} onClick={() => setPage(start / PAGE_SIZE - 1)}>Previous</button>
            Page {start / PAGE_SIZE + 1} of {lastPage + 1}
            <button disabled={page >= lastPage} onClick={() => setPage(page + 1)}>Next</button>
        </div>}
        {!matches.length && <p style={{ color: dim }}>{rows.length ? "No assets match these filters."
            : "Import a model, HDR environment or image from Folders to start a library."}</p>}
        <div key={`${kind}/${usage}/${start}/${query}`} style={{ maxHeight: "55vh", overflowY: "auto" }}>
        {matches.slice(start, start + PAGE_SIZE).map(asset => {
            const key = `${asset.kind}/${asset.id}`;
            const image = asset.kind === "image", open = key === expanded;
            const reloadable = !asset.brokenReference &&
                (asset.kind === "mesh" || asset.kind === "texture" && /\.hdr$/i.test(asset.source));
            const summary = importSummary(asset.importSettings);
            const status = asset.error ? (asset.cached ? "Failed · cached" : "Missing / failed")
                : image ? "" : asset.cached ? "Loaded" : "Unchecked";
            return <div key={key} className="cl-card" style={open ? { ...box, borderColor: "#457772" } : box}>
                <button aria-expanded={open} disabled={busy} className="cl-row" style={{ padding: 0, background: "none", border: 0, textAlign: "left" }}
                    onClick={() => { closeEditor(); setExpanded(open ? "" : key); }}>
                    <span aria-hidden style={{ color: "#a2f1df" }}>{open ? "▾" : "▸"}</span>
                    {image && /^data:image\/(png|jpeg|gif|webp);/i.test(asset.source) &&
                        <img loading="lazy" alt="" src={asset.source} width={32} height={32} style={{ objectFit: "contain" }} />}
                    <span style={{ flex: 1, minWidth: 100, overflowWrap: "anywhere" }}>
                        <strong style={{ fontSize: 13 }}>{asset.name}</strong>
                        {!!asset.source && <small style={{ display: "block" }}>{sourceLabel(asset)}</small>}
                        {summary && <small style={{ display: "block", color: "#a2f1df" }}>{summary}</small>}
                    </span>
                    <span style={{ color: dim }}>{kinds[asset.kind]} · {asset.owners.length ? `Used by ${asset.owners.length}` : "Unused"}</span>
                    {status && <span style={{ color: asset.error ? warn : asset.cached ? "#a2f1df" : dim }}>{status}</span>}
                </button>
                {open && <>
                    {!image && <span style={{ color: dim, fontSize: 11 }}>ID {asset.id}</span>}
                    {asset.error && <span style={{ color: warn }}>{asset.error}</span>}
                    {!asset.brokenReference && <div className="cl-row">
                        {image && onPlaceImage && <button className="cl-mint" disabled={busy}
                            onClick={() => onPlaceImage(asset.source, asset.name)}>Place image</button>}
                        {asset.kind === "mesh" && onPlaceMesh && <button className="cl-mint" disabled={busy || !!loaded && !asset.cached}
                            onClick={() => onPlaceMesh(asset.id)}>Place model</button>}
                        {!image && <button disabled={busy} onClick={() => { closeEditor(); setRename(asset.name); }}>Rename</button>}
                        {reloadable && api && project && <>
                            {(asset.kind === "texture" || /\.gl(tf|b)$/i.test(asset.source)) && <button disabled={busy}
                                aria-expanded={settings?.id === asset.id && settings.revision === revision && settings.project === project}
                                onClick={() => {
                                    closeEditor();
                                    setNotice("");
                                    setSettings({ id: asset.id, revision, project });
                                }}>Import settings</button>}
                            <button disabled={busy} onClick={() => reload(asset)}>Reload</button>
                            <button disabled={busy} onClick={() => chooseFolder(asset)}>Relink…</button>
                        </>}
                    </div>}
                    {settings?.id === asset.id && settings.revision === revision && settings.project === project &&
                        <AssetImportPanel asset={asset} count={sourceAssetIds(doc, asset).length} busy={busy}
                            motion={asset.error ? undefined : meshes?.get(asset.id)?.motion}
                            onApply={recipe => reload(asset, undefined, recipe)} onCancel={closeEditor} />}
                    {reloadable && (!api || !project) && <span>Save the project in the desktop app to reload or relink, or change import settings.</span>}
                    {asset.donorId && <button onClick={() => {
                        closeEditor();
                        setSearch(asset.donorId!);
                        setExpanded(`mesh/${asset.donorId}`);
                        setKind("mesh");
                        setUsage("");
                        setPage(0);
                    }}>Show source model</button>}
                    {rename !== null && <form className="cl-row" onSubmit={event => {
                        event.preventDefault();
                        const name = rename.trim();
                        if (!name || busy) return;
                        if (commit((doc.assets3d ?? []).map(record => record.id === asset.id ? { ...record, name } : record))) {
                            setNotice(`Renamed ${asset.name} to ${name}.`);
                            onChanged();
                        }
                    }}>
                        <input aria-label="Asset name" autoFocus style={{ flex: 1 }} maxLength={ASSET_3D_ID_MAX}
                            value={rename} onChange={event => setRename(event.target.value)} />
                        <button disabled={busy || !rename.trim() || rename.trim() === asset.name}>Save name</button>
                        <button type="button" onClick={closeEditor}>Cancel</button>
                    </form>}
                    {picker?.id === asset.id && picker.revision === revision && picker.project === project && <>
                        <span>All records sharing this source will move together. Pick a file inside the project folder.</span>
                        <select aria-label="Replacement source" style={{ width: "100%" }} value={picker.path}
                            disabled={busy} onChange={event => setPicker({ ...picker, path: event.target.value })}>
                            <option value="">Choose a replacement…</option>
                            {picker.files.map(file => <option value={file.path} key={file.path}>{file.relative}</option>)}
                        </select>
                        <div className="cl-row">
                            <button disabled={busy || !picker.path} onClick={() => reload(asset, picker.path)}>Use file</button>
                            <button disabled={busy} onClick={closeEditor}>Cancel</button>
                        </div>
                    </>}
                    {!!asset.owners.length && <div className="cl-row" style={{ maxHeight: 128, overflowY: "auto" }}>
                        <span style={{ color: dim }}>Used by</span>
                        {asset.owners.map((owner, index) => owner.nodeId
                            ? <button key={index} style={{ color: "#a2f1df" }} title={`Select ${owner.nodeId}`}
                                onClick={() => onSelect(owner.nodeId!)}>{owner.label}</button>
                            : <span key={index} style={{ color: dim }}>{owner.label}</span>)}
                    </div>}
                </>}
            </div>;
        })}
        </div>
    </section>;
}
