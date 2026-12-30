/**
 * @module AssetImportPanel
 * @description Edit and validate source-wide glTF and HDR settings before proposing an undoable reimport.
 */
import React, { useMemo, useState } from "react";
import { AssetImportSettings, compactImportSettings, DEFAULT_SKELETAL_LODS, importSettingsError, importSettingsKey,
    type BoneLodOverride, MAX_BONE_LOD_OVERRIDES, type SkeletalLodLevel } from "../core/document/Spatial3D";
import { analyzeSkeletalLods } from "../core/import/SkeletalLod";
import { GPU_SKIN_JOINTS, type GltfMotion } from "../core/import/GltfMotion";
import { DEFAULT_LOD_LEVELS, MAX_LOD_PIXELS, MESH_RATIOS, type MeshLodLevel } from "../core/export/ExportPresets";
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
    if (options.skeletalLods) {
        labels.push(options.skeletalLods.map(level => `${level.joints} joints at ${level.pixels}px`).join(", "));
        const count = options.skeletalLods.reduce((sum, level) => sum + (level.bones?.length ?? 0), 0);
        if (count) labels.push(`${count} bone override${count === 1 ? "" : "s"}`);
    }
    if (options.exposureEV) labels.push(`${options.exposureEV > 0 ? "+" : ""}${options.exposureEV} EV`);
    if (options.flipHorizontal) labels.push("Mirrored");
    return labels.join(" · ");
}

function boneLabel(bone: { joint: number; name?: string }) {
    return (bone.name ?? "Joint") + " · #" + bone.joint;
}

function BoneLodFields({ level, index, rig, busy, change }: {
    level: SkeletalLodLevel; index: number; rig?: ReturnType<typeof analyzeSkeletalLods>;
    busy: boolean; change: (next: SkeletalLodLevel) => void;
}) {
    const { bones = [], ...base } = level;
    const choices = useMemo(() => Array.from(rig?.bones.values() ?? []).sort((a, b) => a.joint - b.joint), [rig]);
    const [selected, setSelected] = useState(bones[0]?.joint);
    const bone = rig?.bones.get(selected) ?? choices[0];
    const plan = useMemo(() => Number.isInteger(level.joints) && level.joints > 0 ? rig?.plan(level) : undefined, [rig, level]);
    const mode = bones.find(b => b.joint === bone?.joint && b.name === bone.name)?.mode ?? "auto";
    const limit = bones.length >= MAX_BONE_LOD_OVERRIDES && !bones.some(b => b.joint === bone?.joint);
    const prefix = `Skeletal LOD ${index + 1}`;
    const update = (joint: number, next?: BoneLodOverride) => {
        const entries = bones.filter(b => b.joint !== joint);
        if (next) entries.push(next);
        change(entries.length ? { ...base, bones: entries } : base);
    };
    if (!bone && !bones.length) return null;
    return <>
        {bone && <div className="cl-row">
            <label className="cl-row">Bone
                <select aria-label={prefix + " bone"} value={bone.joint} disabled={busy}
                    style={{ maxWidth: 220 }} onChange={e => setSelected(Number(e.target.value))}>
                    {choices.map(b => <option key={b.joint} value={b.joint}>{boneLabel(b)}</option>)}
                </select>
            </label>
            <label className="cl-row">Motion
                <select aria-label={prefix + " bone mode"} value={mode} disabled={busy || limit}
                    onChange={e => {
                        const mode = e.target.value;
                        if (mode === "auto") update(bone.joint);
                        if (mode === "keep" || mode === "collapse") update(bone.joint,
                            { joint: bone.joint, ...(bone.name && { name: bone.name }), mode });
                    }}>
                    <option value="auto">Automatic</option>
                    <option value="keep">Keep joint</option>
                    <option value="collapse" disabled={!bone.canCollapse}>Collapse to ancestor</option>
                </select>
            </label>
            {!bone.canCollapse && <small>Root or incompatible bind pose. This joint cannot collapse.</small>}
            {limit && <small>Remove an override to change another bone.</small>}
        </div>}
        {!!bones.length && <div className="cl-row" style={{ maxHeight: 120, overflowY: "auto" }}>
            {bones.map(b => <button type="button" key={b.joint} disabled={busy}
                aria-label={prefix + " remove " + boneLabel(b)} title="Remove override"
                style={{ overflowWrap: "anywhere" }} onClick={() => update(b.joint)}>
                {b.mode === "keep" ? "Keep" : "Collapse"} {boneLabel(b)}
                {plan?.missing.has(b.joint) ? " · missing" : plan?.blocked.has(b.joint) ? " · protected" : ""} ×
            </button>)}
        </div>}
        {plan && !!plan.skins.length && <small aria-live="polite" style={{ maxHeight: 58, overflowY: "auto" }}>
            {plan.skins.map(s => {
                const assigned = bone && s.assignment(bone.joint);
                const detail = !assigned ? "No slot" : assigned.joint === bone.joint ? "Kept" : "Weights → " + boneLabel(assigned);
                return <span key={s.index} style={{ display: "block" }}>Skin {s.index + 1} · {s.original} → {s.count} joints
                    {" · "}{s.count <= GPU_SKIN_JOINTS ? "GPU" : "CPU"} · {detail}</span>;
            })}
        </small>}
        {!bone && <small>Load the skinned model to review the saved overrides.</small>}
        {plan?.warnings.map(w => <small key={w} style={{ color: "#ffbfab" }}>{w}</small>)}
    </>;
}

export function AssetImportPanel({ asset, count, busy, motion, onApply, onCancel }: {
    asset: ProjectAsset;
    motion?: GltfMotion;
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
    const [skeleton, setSkeleton] = useState<readonly SkeletalLodLevel[]>(initial?.skeletalLods ?? []);
    const rig = useMemo(() => skeleton.length && motion?.influences.size ? analyzeSkeletalLods(motion) : undefined,
        [motion, skeleton.length]);
    const [flip, setFlip] = useState(initial?.flipHorizontal ?? false);
    const number = value.trim() ? Number(value) : NaN;
    const lodLevels = mode === "custom" ? custom : mode === "off" ? false : undefined;
    const settings: AssetImportSettings = model ? { unitScale: number, upAxis: axis, animations, meshRatio, lodLevels,
        ...(skeleton.length > 0 && { skeletalLods: skeleton }) } :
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
        setSkeleton([]);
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
            <label className="cl-row">Skeletal LODs
                <select aria-label="Skeletal LODs" disabled={busy} value={skeleton.length} onChange={e => {
                    const count = Number(e.target.value);
                    setSkeleton(DEFAULT_SKELETAL_LODS.slice(0, count).map((fallback, i) => skeleton[i] ?? fallback));
                }}>
                    <option value="0">Full skeleton</option>
                    <option value="1">1 lower detail level</option>
                    <option value="2">2 lower detail levels</option>
                </select>
            </label>
            {skeleton.map((level, i) => <div key={i} className="cl-card" style={{ display: "grid", gap: 7, padding: 9 }}>
                <div className="cl-row">
                    <strong>Level {i + 1}</strong>
                    {(["joints", "pixels"] as const).map(key => <label key={key} className="cl-row">
                        {key === "joints" ? "Target joints" : "Pixels"}
                        <input style={{ width: 82 }} type="number" aria-label={`Skeletal LOD ${i + 1} ${key}`} disabled={busy}
                            min={1} max={key === "joints" ? 128 : MAX_LOD_PIXELS} step={1}
                            value={Number.isFinite(level[key]) ? level[key] : ""} onChange={e =>
                                setSkeleton(skeleton.map((row, j) => i === j ? { ...row, [key]: e.target.valueAsNumber } : row))} />
                    </label>)}
                </div>
                <BoneLodFields level={level} index={i} rig={rig} busy={busy}
                    change={next => setSkeleton(skeleton.map((row, j) => i === j ? next : row))} />
            </div>)}
            {!!skeleton.length && rig && <small>Keep important joints or merge their weights into an ancestor.
                Overrides apply to this level only. Choose Automatic to restore ranking.</small>}
            {!!skeleton.length && !rig && <small>Bone overrides require a loaded skinned model.</small>}
            {skeleton.length > 0 && <small>At or below each screen diameter, distant skins share joint motion
                with their ancestors. Roots and incompatible bind poses can exceed the target. Preview in the
                viewport and test at a distance. Collision uses the full skeleton.</small>}
        </>}
        {error && <span role="alert" style={{ color: "#ffb19e" }}>{error}</span>}
        <div className="cl-row">
            <button className="cl-mint" disabled={busy || !!error || !dirty}>Apply &amp; reimport</button>
            <button type="button" disabled={busy} onClick={reset}>Reset to defaults</button>
            <button type="button" disabled={busy} onClick={onCancel}>Cancel</button>
        </div>
    </form>;
}
