/**
 * @module AssetImportPanel
 * @description Edit and validate source-wide glTF and HDR settings before proposing an undoable reimport.
 */
import React, { useState } from "react";
import { AssetImportSettings, compactImportSettings, importSettingsError, importSettingsKey } from "../core/document/Spatial3D";
import { DEFAULT_LOD_LEVELS, MESH_RATIOS, type MeshLodLevel } from "../core/export/ExportPresets";
import { MeshLodFields } from "./MeshLodFields";
import type { ProjectAsset } from "./ProjectAssetIndex";

export function importSummary(settings?: AssetImportSettings): string {
    const options = compactImportSettings(settings);
    if (!options) return "";
    const labels: string[] = [];
    if (options.unitScale) labels.push(`${options.unitScale}× scale`);
    if (options.upAxis) labels.push(`${options.upAxis} up`);
    if (options.animations === false) labels.push("No animation clips");
    if (options.meshRatio) labels.push(`Near ${options.meshRatio}%`);
    if (options.lodLevels === false) labels.push("LOD generation off");
    if (options.lodLevels) labels.push("LOD " + options.lodLevels.map(level => `${level.ratio}% at ${level.pixels}px`).join(", "));
    if (options.exposureEV) labels.push(`${options.exposureEV > 0 ? "+" : ""}${options.exposureEV} EV`);
    if (options.flipHorizontal) labels.push("Mirrored");
    return labels.join(" · ");
}

export function AssetImportPanel({ asset, count, busy, onApply, onCancel }: {
    asset: ProjectAsset;
    count: number;
    busy: boolean;
    onApply: (settings: AssetImportSettings) => void;
    onCancel: () => void;
}) {
    const model = asset.kind === "mesh";
    const initial = asset.importSettings;
    const [value, setValue] = useState(String(model ? initial?.unitScale ?? 1 : initial?.exposureEV ?? 0));
    const [axis, setAxis] = useState(initial?.upAxis ?? "Y");
    const [animations, setAnimations] = useState(initial?.animations !== false);
    const [meshRatio, setMeshRatio] = useState(initial?.meshRatio);
    const [mode, setMode] = useState(initial?.lodLevels === false ? "off" : initial?.lodLevels ? "custom" : "inherit");
    const [custom, setCustom] = useState<readonly MeshLodLevel[]>(initial?.lodLevels || DEFAULT_LOD_LEVELS);
    const [flip, setFlip] = useState(initial?.flipHorizontal ?? false);
    const number = value.trim() ? Number(value) : NaN;
    const lodLevels = mode === "custom" ? custom : mode === "off" ? false : undefined;
    const settings: AssetImportSettings = model ? { unitScale: number, upAxis: axis, animations, meshRatio, lodLevels } :
        { exposureEV: number, flipHorizontal: flip };
    const error = importSettingsError(model ? "mesh" : "texture", asset.source, settings);
    const dirty = importSettingsKey(settings) !== importSettingsKey(initial);
    const reset = () => {
        setValue(model ? "1" : "0");
        setAxis("Y");
        setAnimations(true);
        setMeshRatio(undefined);
        setMode("inherit");
        setCustom(DEFAULT_LOD_LEVELS);
        setFlip(false);
    };
    const label = model ? "Model unit scale" : "HDR exposure (EV)";
    return <form aria-label="Import settings" style={{ display: "grid", gap: 10, borderRadius: 5, padding: 12, background: "#141423" }}
        onSubmit={event => {
            event.preventDefault();
            if (!error && dirty && !busy) onApply(settings);
        }}>
        <div className="cl-row"><strong>Import settings</strong>
            <small>{count > 1 ? `Applies to all ${count} records sharing this source.` : "Applies to every placement of this asset."}</small>
        </div>
        <div className="cl-row">
            <label className="cl-row">{label}
                <input type="number" style={{ width: 96 }} aria-label={label} disabled={busy}
                    value={value} onChange={event => setValue(event.target.value)}
                    min={model ? 0.0001 : -16} max={model ? 10000 : 16} step="any" aria-invalid={!!error} />
            </label>
            {model ? <>
                <label className="cl-row">Source up axis
                    <select aria-label="Source up axis" disabled={busy} value={axis}
                        onChange={event => setAxis(event.target.value === "Z" ? "Z" : "Y")}>
                        <option value="Y">Y up</option>
                        <option value="Z">Z up</option>
                    </select>
                </label>
                <label className="cl-row">
                    <input type="checkbox" aria-label="Import animations" checked={animations} disabled={busy}
                        onChange={event => setAnimations(event.target.checked)} /> Import animations
                </label>
            </> : <label className="cl-row">
                <input type="checkbox" aria-label="Flip HDR horizontally" checked={flip} disabled={busy}
                    onChange={event => setFlip(event.target.checked)} /> Flip HDR horizontally
            </label>}
        </div>
        <small>{model
            ? "Use 0.01 for centimeters to meters. Scale and axis affect the model and its animation. Scene transforms and colliders keep their authored values."
            : "Each +1 EV doubles the environment brightness before lighting is calculated. The source file stays unchanged."}</small>
        {model && <>
            <div className="cl-row">
                <label className="cl-row">Near mesh
                    <select aria-label="Near mesh" disabled={busy} value={meshRatio ?? ""}
                        onChange={e => setMeshRatio(MESH_RATIOS.find(value => value === Number(e.target.value)))}>
                        <option value="">Use export preset</option>
                        {MESH_RATIOS.map(r => <option key={r} value={r}>{r === 100 ? "Full detail" : "Keep about " + r + "%"}</option>)}
                    </select>
                </label>
                <label className="cl-row">Mesh LODs
                    <select aria-label="Mesh LODs" disabled={busy} value={mode} onChange={e => setMode(e.target.value)}>
                        <option value="inherit">Use export preset</option>
                        <option value="off">Do not generate</option>
                        <option value="custom">Custom</option>
                    </select>
                </label>
            </div>
            {mode === "custom" && <MeshLodFields levels={custom} onChange={setCustom} disabled={busy} prefix="Model " />}
            <small>Web, Windows and Linux exports can generate LODs for static, skinned and morphing meshes.
                Skins and morph targets retain full near detail. Original assets and editor previews keep the source geometry.</small>
        </>}
        {error && <span role="alert" style={{ color: "#ffb19e" }}>{error}</span>}
        <div className="cl-row">
            <button className="cl-mint" disabled={busy || !!error || !dirty}>Apply &amp; reimport</button>
            <button type="button" disabled={busy} onClick={reset}>Reset to defaults</button>
            <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        </div>
    </form>;
}
