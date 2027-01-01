/**
 * @module ThreeDInspector
 * @description Focused inspector controls for authored 3D materials, lights,
 * environments, 2D surfaces, fog, particles and light strings. Document mutation remains owned by App.
 */

import React from "react";
import { Node } from "../core/document/Node";
import { Asset3D, Collider3D, Light3D, Spatial3D, SPATIAL_3D_VALUE_MAX, Vec3 } from "../core/document/Spatial3D";
import {
    BoneBox3D, BoneCollider3D, boneColliderError, DEFAULT_RAGDOLL, DEFAULT_RAGDOLL_DRIVE, DEFAULT_RAGDOLL_GET_UP, RAGDOLL_DRIVE_MAX,
    jointSettingsError, nearestEnabledJoint, ragdollSettingsError, RagdollJointLimit, RagdollSettings
} from "../core/geometry/BoneCollision3D";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import { DEFAULT_CONVEX_PARTS, MAX_CONVEX_PARTS } from "../core/geometry/ConvexDecomposition3D";
import { copySpatial3D } from "../renderer/Gizmo3D";
import { MeshAsset3D } from "../renderer/Scene3D";
import {BlockoutPanel} from "./BlockoutPanel";
import {SolidTreePanel} from "./SolidTreePanel";
import {solidLeaf3D} from "../core/geometry/SolidTree3D";
import { Effects3DInspector } from "./Effects3DInspector";

const colors = {
    bg: "#0e0e18",
    raised: "#1c1c33",
    line: "#262642",
    text: "#dcdce8",
    textFaint: "#5f5f7a"
};
const labelStyle: React.CSSProperties = { color: "#aaa", display: "block", marginTop: 4 };
const gridStyle: React.CSSProperties = { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 };
const selectStyle: React.CSSProperties = { width: "100%", fontSize: 11, marginBottom: 6,
    background: colors.raised, color: colors.text, border: `1px solid ${colors.line}`, borderRadius: 3 };

function Section({ title, children }: { title: string; children: React.ReactNode }) {
    return <div style={{ borderTop: `1px solid ${colors.line}`, paddingTop: 7, marginTop: 7 }}>
        <div style={{ color: "#bbb", fontSize: 10, fontWeight: 700, textTransform: "uppercase",
            letterSpacing: 0.4, marginBottom: 4 }}>{title}</div>
        {children}
    </div>;
}

function NumberInput({ value, onChange }: { value: number; onChange: (value: number) => void }) {
    return <input type="number" value={value} onChange={event => {
        const next = Number.parseFloat(event.target.value);
        if (Number.isFinite(next)) onChange(next);
    }} style={{ width: "100%", boxSizing: "border-box", fontSize: 11, padding: "2px 4px",
        background: colors.bg, color: colors.text, border: "1px solid #2a2a4a",
        borderRadius: 2, marginBottom: 4 }} />;
}

export interface ThreeDInspectorProps {
    node: Node;
    assets: readonly Asset3D[];
    meshes: ReadonlyMap<string, MeshAsset3D>;
    assetFailures?: ReadonlyMap<string, string>;
    onChange: (spatial: Spatial3D, coalesce?: boolean) => void;
}

const ragdollInputs = [
    ["delay", "Delay (s)", 3600],
    ["gravity", "Gravity (units/s²)", 200],
    ["damping", "Damping (1/s)", 20],
    ["limitDegrees", "Joint limit (°)", 180]
] as const;

const ragdollContacts = [
    ["selfCollision", "Self-collision", "Directly connected boxes can overlap. Other boxes push apart."],
    ["dynamicContacts", "Dynamic body contacts", "Exchange impulses with dynamic bodies. To collide two ragdolls, enable this on both."]
] as const;

const driveInputs = [
    ["stiffness", "Stiffness (1/s²)"],
    ["damping", "Drive damping (1/s)"],
    ["maxAcceleration", "Max acceleration (rad/s²)"]
] as const;

function RagdollNumber({ label, value, min = 0, max, wide, change }: {
    label: string; value: number; min?: number; max: number; wide?: boolean; change(n: number): void;
}) {
    return <label style={{ ...labelStyle, minWidth: 0, alignSelf: "end", gridColumn: wide ? "1 / -1" : undefined }}>{label}
        <input type="number" min={min} max={max} step="any" aria-label={"Ragdoll " + label}
            value={Number.isFinite(value) ? value : ""} onChange={e => change(e.target.valueAsNumber)}
            style={{ ...selectStyle, boxSizing: "border-box", padding: "2px 3px" }} />
    </label>;
}

function RagdollBlendFields({ draft, motion, change }: {
    draft: RagdollSettings; motion?: MeshAsset3D["motion"]; change(settings: RagdollSettings): void;
}) {
    const { blendIn = 0, blendWeight = 1, getUp } = draft;
    const lastGetUp = React.useRef(getUp ?? DEFAULT_RAGDOLL_GET_UP);
    const setBlend = (key: "blendIn" | "blendWeight", value: number) => {
        const next = { ...draft };
        if (value === (key === "blendIn" ? 0 : 1)) delete next[key];
        else next[key] = value;
        change(next);
    };
    const clipPicker = (key: "clip" | "faceDownClip", label: string, fallback: string) => {
        if (!getUp) return null;
        const selected = getUp[key], clips = motion?.clips ?? [];
        const missing = selected !== undefined && !clips[selected];
        return <label style={labelStyle}>{label}
            <select style={selectStyle} aria-label={label} value={selected ?? ""} onChange={e => {
                const recovery = { ...getUp };
                if (e.target.value === "") {
                    delete recovery[key];
                    if (key === "clip") delete recovery.faceDownClip;
                } else recovery[key] = Number(e.target.value);
                change({ ...draft, getUp: recovery });
            }}>
                <option value="">{fallback}</option>
                {missing && <option disabled value={selected}>Missing clip · {selected}</option>}
                {clips.map((clip, index) => <option key={index} value={index}>{clip.name} · {index}</option>)}
            </select>
            {missing && <small role="alert" style={{ color: "#ffc298" }}>
                {!motion ? "Reload the model to check this clip."
                    : key === "faceDownClip" && getUp.clip !== undefined && clips[getUp.clip]
                        ? "Clip unavailable. Play uses the get-up clip."
                        : "Clip unavailable. Play returns directly to animation for this pose."}
            </small>}
        </label>;
    };
    return <Section title="Ragdoll blending">
        <div style={gridStyle}>
            <RagdollNumber label="Blend in (s)" value={blendIn} max={60} change={v => setBlend("blendIn", v)} />
            <RagdollNumber label="Physics weight" value={blendWeight} max={1} change={v => setBlend("blendWeight", v)} />
        </div>
        <small>0 shows animation, 1 shows physics. Collisions follow the simulated boxes.</small>
        <label style={labelStyle}>
            <input type="checkbox" aria-label="Automatic get-up" checked={!!getUp} onChange={e => {
                const next = { ...draft };
                if (e.target.checked) next.getUp = { ...lastGetUp.current };
                else if (getUp) {
                    lastGetUp.current = getUp;
                    delete next.getUp;
                }
                change(next);
            }} /> Automatic get-up
        </label>
        {getUp && <>
            <div style={gridStyle}>
                <RagdollNumber label="Get up after (s)" value={getUp.after} max={3600}
                    change={after => change({ ...draft, getUp: { ...getUp, after } })} />
                <RagdollNumber label="Blend (s)" value={getUp.blend} max={60}
                    change={blend => change({ ...draft, getUp: { ...getUp, blend } })} />
            </div>
            {clipPicker("clip", "Get-up clip", "Return to animation")}
            {getUp.clip !== undefined && <>
                {clipPicker("faceDownClip", "Face-down clip", "Use get-up clip")}
                <small>The clip plays once with a blend at each end. The alternate plays when the root bone’s +Z axis points down. </small>
            </>}
            <small>Timing starts when physics takes over. After recovery, a velocity command triggers another fall.</small>
        </>}
    </Section>;
}

function RagdollFields({ settings, motion, apply }: {
    settings: RagdollSettings; motion?: MeshAsset3D["motion"]; apply(next: RagdollSettings): void;
}) {
    const [draft, setDraft] = React.useState(settings);
    const lastDrive = React.useRef(settings.drive ?? DEFAULT_RAGDOLL_DRIVE);
    const drive = draft.drive;
    const error = ragdollSettingsError(draft);
    const dirty = ragdollInputs.some(([key]) => settings[key] !== draft[key]) || !!settings.onVelocity !== !!draft.onVelocity ||
        (settings.blendIn ?? 0) !== (draft.blendIn ?? 0) || (settings.blendWeight ?? 1) !== (draft.blendWeight ?? 1) ||
        (["after", "blend", "clip", "faceDownClip"] as const).some(key => settings.getUp?.[key] !== draft.getUp?.[key]) ||
        driveInputs.some(([key]) => settings.drive?.[key] !== drive?.[key]) ||
        ragdollContacts.some(([key]) => !!settings[key] !== !!draft[key]);
    return <>
        <label style={labelStyle}>
            <input type="checkbox" aria-label="Wait for velocity command" checked={!!draft.onVelocity}
                onChange={e => setDraft({ ...draft, onVelocity: e.target.checked })} /> Wait for velocity command
        </label>
        <small>{draft.onVelocity ? "A velocity action starts the delay and supplies the impulse."
            : "The delay starts when this actor enters Play."}</small>
        <div style={gridStyle}>
            {ragdollInputs.map(([key, label, max]) => <RagdollNumber key={key} label={label} value={draft[key]}
                max={max} change={v => setDraft({ ...draft, [key]: v })} />)}
        </div>
        <label style={labelStyle}>
            <input type="checkbox" aria-label="Active ragdoll" checked={!!drive} onChange={e => {
                const next = { ...draft };
                if (e.target.checked) next.drive = { ...lastDrive.current };
                else if (drive) {
                    lastDrive.current = drive;
                    delete next.drive;
                }
                setDraft(next);
            }} /> Active ragdoll
        </label>
        {drive && <>
            <small>Joint motors follow the playing animation or bind pose within the limits. The root moves freely.</small>
            <div style={gridStyle}>
                {driveInputs.map(([key, label]) => <RagdollNumber key={key} label={label} value={drive[key]} wide={key === "maxAcceleration"}
                    max={RAGDOLL_DRIVE_MAX[key]} change={v => setDraft({ ...draft, drive: { ...drive, [key]: v } })} />)}
            </div>
        </>}
        {ragdollContacts.map(([key, label, hint]) => <div key={key}>
            <label style={labelStyle}>
                <input type="checkbox" aria-label={label} checked={!!draft[key]} onChange={e => {
                    const next = { ...draft };
                    if (e.target.checked) next[key] = true;
                    else delete next[key];
                    setDraft(next);
                }} /> {label}
            </label>
            {draft[key] && <small>{hint}</small>}
        </div>)}
        <RagdollBlendFields draft={draft} motion={motion} change={setDraft} />
        {error && <small role="alert" style={{ color: "#ffc298" }}>{error}</small>}
        <button type="button" style={selectStyle} disabled={!dirty || !!error} onClick={() => apply(draft)}>Apply ragdoll settings</button>
        <small>Play simulates enabled boxes with the full skeleton at all distances.</small>
    </>;
}

type JointMode = "actor" | "swing" | "hinge" | "locked";

function JointFields({ bone, parent, apply }: {
    bone: BoneBox3D; parent: BoneBox3D | null | undefined; apply(next: BoneBox3D): void;
}) {
    const saved = bone.jointLimit;
    const [mode, setMode] = React.useState<JointMode>(!saved ? "actor" : saved.swingDegrees ? "swing"
        : saved.twistMinDegrees || saved.twistMaxDegrees ? "hinge" : "locked");
    const [limits, setLimits] = React.useState<RagdollJointLimit>({
        axis: saved?.axis ?? "x", swingDegrees: saved?.swingDegrees || 45,
        twistMinDegrees: saved && mode !== "locked" ? saved.twistMinDegrees : -90,
        twistMaxDegrees: saved && mode !== "locked" ? saved.twistMaxDegrees : 90
    });
    const [weight, setWeight] = React.useState(bone.driveWeight ?? 1);
    const next = { ...bone };
    if (mode === "actor") delete next.jointLimit;
    else next.jointLimit = {
        axis: limits.axis,
        swingDegrees: mode === "swing" ? limits.swingDegrees : 0,
        twistMinDegrees: mode === "locked" ? 0 : limits.twistMinDegrees,
        twistMaxDegrees: mode === "locked" ? 0 : limits.twistMaxDegrees
    };
    if (weight === 1) delete next.driveWeight;
    else next.driveWeight = weight;
    const error = jointSettingsError(next);
    const dirty = weight !== (bone.driveWeight ?? 1) ||
        (["axis","swingDegrees","twistMinDegrees","twistMaxDegrees"] as const).some(k => saved?.[k] !== next.jointLimit?.[k]);
    return <Section title={`Joint · ${bone.name ?? bone.joint}`}>
        <small>{bone.disabled ? "Enable this box to use its joint settings."
            : parent === null ? "Root bone. Limits and motors only affect bones with an enabled ancestor."
            : parent ? `Linked to ${parent.name ?? parent.joint}. Angles start at zero when physics takes over.`
            : "Play links this joint to its nearest enabled ancestor."}</small>
        <label style={labelStyle}>Joint limits
            <select aria-label="Joint limits" style={selectStyle} value={mode} onChange={e => setMode(e.target.value as JointMode)}>
                <option value="actor">Use actor limit</option>
                <option value="swing">Swing and twist</option>
                <option value="hinge">Hinge</option>
                <option value="locked">Locked</option>
            </select>
        </label>
        {(mode === "swing" || mode === "hinge") && <>
            <small>Twist around a local axis of this bone. A hinge allows no swing.</small>
            <div style={gridStyle}>
                <label style={labelStyle}>Twist axis
                    <select aria-label="Twist axis" style={selectStyle} value={limits.axis}
                        onChange={e => setLimits({ ...limits, axis: e.target.value as RagdollJointLimit["axis"] })}>
                        <option value="x">X</option><option value="y">Y</option><option value="z">Z</option>
                    </select>
                </label>
                {mode === "swing" && <RagdollNumber label="Swing (°)" value={limits.swingDegrees} max={180}
                    change={v => setLimits({ ...limits, swingDegrees: v })} />}
            </div>
            <div style={gridStyle}>
                <RagdollNumber label="Min twist (°)" value={limits.twistMinDegrees} min={-180} max={0}
                    change={v => setLimits({ ...limits, twistMinDegrees: v })} />
                <RagdollNumber label="Max twist (°)" value={limits.twistMaxDegrees} max={180}
                    change={v => setLimits({ ...limits, twistMaxDegrees: v })} />
            </div>
        </>}
        <RagdollNumber label="Drive weight" value={weight} max={1} change={setWeight} />
        <small>For active ragdolls, 0 leaves this joint passive and 1 uses full motor strength.</small>
        {error && <div role="alert" style={{ color: "#ffc298" }}>{error}</div>}
        <button type="button" style={selectStyle} disabled={!dirty || !!error} onClick={() => apply(next)}>Apply joint settings</button>
        <button type="button" style={selectStyle} disabled={mode === "actor" && weight === 1}
            onClick={() => { setMode("actor"); setWeight(1); }}>Reset joint</button>
    </Section>;
}

function BoneBoxFields({ collider, motion, write }: {
    collider: BoneCollider3D; motion?: MeshAsset3D["motion"]; write(next: BoneCollider3D): void;
}) {
    const [selected, select] = React.useState(0);
    const index = Math.min(selected, collider.bones.length - 1), bone = collider.bones[index];
    const [draft, setDraft] = React.useState<Record<string, string>>({});
    // Each draft resets only when the corresponding saved fields change.
    const signature = JSON.stringify([bone.joint, bone.name, bone.center, bone.halfExtents]);
    React.useEffect(() => setDraft({}), [signature]);
    const ancestor = motion && nearestEnabledJoint(bone.joint, motion, new Set(collider.bones.filter(b => !b.disabled).map(b => b.joint)));
    const parent = ancestor === null ? null : collider.bones.find(b => b.joint === ancestor);
    const update = (key: "center" | "halfExtents") => {
        const vector = { ...bone[key] };
        for (const axis of ["x","y","z"] as const) {
            const value = draft[key + axis];
            if (value !== undefined) vector[axis] = value === "" ? NaN : Number(value);
        }
        return vector;
    };
    const replace = (box: BoneBox3D): BoneCollider3D => ({ ...collider, bones: collider.bones.map((b,i) => i === index ? box : b) });
    const next = replace({ ...bone, center: update("center"), halfExtents: update("halfExtents") });
    const error = boneColliderError(next, SPATIAL_3D_VALUE_MAX);
    return <>
        <label style={labelStyle}>Bone
            <select aria-label="Collision bone" value={index} style={selectStyle} onChange={e => select(Number(e.target.value))}>
                {collider.bones.map((b,i) => <option key={b.joint} value={i}>
                    {b.name ?? "Joint"} · {b.joint}{b.disabled ? " (off)" : ""}</option>)}
            </select>
        </label>
        <label style={labelStyle}><input type="checkbox" aria-label="Enable bone box" checked={!bone.disabled}
            disabled={!bone.disabled && collider.bones.every(b => b === bone || b.disabled)}
            onChange={e => write(replace({ ...bone, disabled: !e.target.checked }))} /> Enable box</label>
        {(["center", "halfExtents"] as const).map(key => <div key={key} style={labelStyle}>
            {key === "center" ? "Local center" : "Half size"} · X Y Z
            <div style={{ ...gridStyle, gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
                {(["x","y","z"] as const).map(axis => <input key={axis} type="number" step="any"
                    aria-label={`Bone ${key === "center" ? "center" : "half size"} ${axis}`}
                    value={draft[key+axis] ?? bone[key][axis]} style={{ ...selectStyle, boxSizing: "border-box" }}
                    onChange={e => setDraft({ ...draft, [key+axis]: e.target.value })} />)}
            </div>
        </div>)}
        {error && <small role="alert" style={{ color: "#ffc298" }}>{error}</small>}
        <button type="button" disabled={!!error || !Object.keys(draft).length} style={selectStyle}
            onClick={() => write(next)}>Apply bone box</button>
        <small>Refitting replaces box edits. Joint settings carry over when the index and name match.</small>
        <label style={labelStyle}><input type="checkbox" aria-label="Ragdoll physics" checked={!!collider.ragdoll}
            onChange={e => write(e.target.checked ? { ...collider, ragdoll: { ...DEFAULT_RAGDOLL } }
                : { kind: "bones", bones: collider.bones })} /> Ragdoll physics</label>
        {collider.ragdoll && <RagdollFields key={JSON.stringify(collider.ragdoll)} settings={collider.ragdoll} motion={motion}
            apply={ragdoll => write({ ...collider, ragdoll })} />}
        {collider.ragdoll && <div style={{ overflowWrap: "anywhere" }}>
            <JointFields key={JSON.stringify([bone.joint, bone.name, bone.jointLimit, bone.driveWeight])}
                bone={bone} parent={parent} apply={box => write(replace(box))} />
        </div>}
    </>;
}

function MeshCollision({ spatial, mesh, failure, onChange }: {
    spatial: Spatial3D;
    mesh?: MeshAsset3D;
    failure?: string;
    onChange: ThreeDInspectorProps["onChange"];
}) {
    const current = spatial.collider;
    const [kind, setKind] = React.useState<Collider3D["kind"]>(current?.kind ?? "box");
    const [padding, setPadding] = React.useState("0");
    const savedLimit = current?.kind === "compound" ? current.maxParts ?? Math.max(DEFAULT_CONVEX_PARTS,current.parts.length) : undefined;
    const [limit, setLimit] = React.useState(String(savedLimit ?? DEFAULT_CONVEX_PARTS));
    React.useEffect(() => setLimit(String(savedLimit ?? DEFAULT_CONVEX_PARTS)), [savedLimit]);
    const [error, setError] = React.useState("");
    React.useEffect(() => { if (current) setKind(current.kind); }, [current?.kind]);
    React.useEffect(() => setError(""), [mesh, current?.kind]);
    const distance = Number(padding);
    const maxParts = Number(limit);
    const validLimit = kind !== "compound" || (Number.isInteger(maxParts) && maxParts >= 1 && maxParts <= MAX_CONVEX_PARTS);
    const valid = padding !== "" && Number.isFinite(distance) && distance >= 0 && validLimit;
    const format = (n: number) => String(Number(n.toPrecision(5)));
    const vector = (v: Vec3, factor = 1) => [v.x, v.y, v.z].map(n => format(n * factor)).join(factor === 1 ? ", " : " × ");
    const write = (collider?: Collider3D) => {
        setError("");
        onChange(copySpatial3D({ ...spatial, collider }));
    };
    const fit = () => {
        if (!valid || failure || !mesh) return;
        try {
            const shape = fitMeshCollider3D(mesh.instances, kind, distance, undefined, maxParts, mesh.motion);
            if (shape.kind === "bones" && current?.kind === "bones") {
                const old = new Map(current.bones.map(b => [b.joint,b]));
                if (current.ragdoll) shape.ragdoll = current.ragdoll;
                for (const box of shape.bones) {
                    const saved = old.get(box.joint);
                    if (!saved || saved.name !== box.name) continue;
                    if (saved.jointLimit) box.jointLimit = { ...saved.jointLimit };
                    if (saved.driveWeight !== undefined) box.driveWeight = saved.driveWeight;
                }
            }
            write(shape);
        }
        catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    };
    const button = { ...selectStyle, padding: "4px 2px", marginBottom: 0 };
    return <Section title="Mesh collision">
        {current && <div role="status" style={{ color: colors.text, overflowWrap: "anywhere" }}>
            {current.kind === "box" ? "Box size " + vector(current.halfExtents, 2)
                : current.kind === "sphere" ? "Sphere radius " + format(current.radius)
                : current.kind === "bones" ? <>Per-bone boxes · {current.bones.filter(b => !b.disabled).length} of {current.bones.length} active</>
                : current.kind === "compound" ? <>Convex decomposition · {current.parts.length} {current.parts.length === 1 ? "hull" : "hulls"}
                    {current.parts.some(p => p.simplified) && " · Simplified"}
                    {current.parts.length === current.maxParts && " · At hull limit"}</>
                : <>{current.simplified ? "Simplified convex hull" : "Convex hull"} · {current.vertices.length} vertices · {current.faces.length} faces</>}
            {current.kind !== "bones" && <div>{current.center ? "Local center " + vector(current.center) : "Centered on pivot"}</div>}
        </div>}
        {current?.kind === "bones" && kind === "bones" && <BoneBoxFields collider={current} motion={mesh?.motion} write={write} />}
        <div style={{ ...gridStyle, gridTemplateColumns: "minmax(0, 2fr) minmax(0, 1fr)" }}>
            <label style={labelStyle}>Shape
                <select aria-label="Mesh collider shape" style={selectStyle} value={kind}
                    onChange={e => { setKind(e.target.value as Collider3D["kind"]); setError(""); }}>
                    <option value="box">Box</option>
                    <option value="sphere">Sphere</option>
                    <option value="convex">Convex hull</option>
                    <option value="compound">Convex decomposition</option>
                    <option value="bones">Per-bone boxes</option>
                </select>
            </label>
            <label style={labelStyle}>Padding
                <input aria-label="Mesh collider padding" type="number" min="0" step="0.01" value={padding}
                    onChange={e => { setPadding(e.target.value); setError(""); }} style={{ ...selectStyle, boxSizing: "border-box" }} />
            </label>
        </div>
        {kind === "compound" && <label style={labelStyle}>Maximum hulls
            <input aria-label="Maximum hulls" type="number" min="1" max={MAX_CONVEX_PARTS} step="1" value={limit}
                onChange={e => { setLimit(e.target.value); setError(""); }} style={{ ...selectStyle, boxSizing: "border-box" }} />
        </label>}
        <div style={{ ...gridStyle, gridTemplateColumns: current ? "2fr 1fr" : "1fr" }}>
            <button type="button" style={button} disabled={!mesh || !!failure || !valid} onClick={fit}>
                {!current ? "Generate collider" : current.kind === kind ? "Refit collider"
                    : kind === "convex" ? "Replace with hull" : kind === "bones" ? "Replace with bone boxes" : "Replace with " + kind}
            </button>
            {current && <button type="button" style={button} aria-label="Remove mesh collider" onClick={() => write()}>Remove</button>}
        </div>
        <div style={{ marginTop: 4, color: "#aaa", lineHeight: 1.4 }}>
            {failure ? "Reload the model before fitting. " + failure : !mesh ? "Load the model to generate collision."
                : kind === "bones" ? "Fits a box per dominant joint on a skinned model. Boxes follow animation until ragdoll physics takes over. Refit after rig changes."
                : "Fits the imported pose. Refit after model or unit changes. Animation and LOD switches leave the shape fixed."}
            {kind === "convex" && <div>One hull encloses the model, including gaps. Complex shapes use up to 26 supporting planes.</div>}
            {kind === "compound" && <div>Splits separate pieces and recesses into up to {MAX_CONVEX_PARTS} hulls.
                More hulls cost more in Play. Check openings in the preview. Limit of 65,536 triangles.</div>}
        </div>
        {(!valid || error) && <div role="alert" style={{ color: "#ffc298" }}>
            {!validLimit ? `Use a whole number from 1 to ${MAX_CONVEX_PARTS} for maximum hulls.` : !valid ? "Enter nonnegative padding." : error}
        </div>}
    </Section>;
}

export function ThreeDInspector({ node, assets, meshes, assetFailures, onChange }: ThreeDInspectorProps) {
    const spatial = node.spatial3d;
    if (!spatial) return null;

    const updateLight = (patch: Partial<Light3D>) => {
        if (!spatial.light) return;
        const next = copySpatial3D(spatial);
        next.light = { ...next.light!, ...patch } as Light3D;
        onChange(next, true);
    };
    const materialAssets = assets.filter(asset => asset.kind === "material");

    return <>
        {spatial.blockout&&<button type="button" onClick={()=>{
            const next=copySpatial3D(spatial);next.solidTree=solidLeaf3D("base",next.blockout!);delete next.blockout;onChange(next);
        }}>Edit solid operations</button>}
        {spatial.solidTree&&<>
            <label><input aria-label="Blockout solid collision" type="checkbox" checked={spatial.blockoutCollision===true}
                onChange={e=>{const next=copySpatial3D(spatial);next.blockoutCollision=e.target.checked;onChange(next);}}/>Solid collision</label>
            <SolidTreePanel tree={spatial.solidTree} onChange={solidTree=>{const next=copySpatial3D(spatial);next.solidTree=solidTree;onChange(next);}}/>
        </>}
        {spatial.blockout&&<BlockoutPanel shape={spatial.blockout} solid={spatial.blockoutCollision===true}
            onSolidChange={solid=>{const next=copySpatial3D(spatial);next.blockoutCollision=solid;onChange(next);}} onChange={blockout=>{
            const next=copySpatial3D(spatial);next.blockout=blockout;onChange(next);
        }}/>}
        {spatial.renderable && <MeshCollision key={JSON.stringify([node.id, spatial.renderable.meshAssetId])}
            spatial={spatial} mesh={meshes.get(spatial.renderable.meshAssetId)}
            failure={assetFailures?.get(spatial.renderable.meshAssetId)} onChange={onChange} />}
        {spatial.renderable && (() => {
            const clips = meshes.get(spatial.renderable!.meshAssetId)?.motion?.clips ?? [];
            if (!clips.length) return null;
            const change = (animation: Spatial3D["animation"]) => {
                const next = copySpatial3D(spatial); next.animation = animation; onChange(next);
            };
            return <Section title="3D animation">
                <label style={labelStyle}>Clip (Run to play; timeline to preview)</label>
                <select aria-label="3D animation clip" value={spatial.animation?.clip ?? ""} onChange={e => change(e.target.value === "" ? undefined : { clip: Number(e.target.value), speed: 1, loop: true })}>
                    <option value="">Bind pose</option>{clips.map((clip, i) => <option key={i} value={i}>{clip.name}</option>)}
                </select>
                {spatial.animation && <>
                    <label style={labelStyle}>Blend with</label>
                    <select aria-label="3D secondary animation" value={spatial.animation.secondaryClip ?? ""} onChange={e => change({ ...spatial.animation!, secondaryClip: e.target.value === "" ? undefined : Number(e.target.value) })}>
                        <option value="">None</option>{clips.map((clip, i) => <option key={i} value={i}>{clip.name}</option>)}
                    </select>
                    <label style={labelStyle}>Blend weight</label>
                    <NumberInput value={spatial.animation.blend ?? 0} onChange={blend => change({ ...spatial.animation!, blend: Math.max(0, Math.min(1, blend)) })} />
                    <label style={labelStyle}>Playback speed</label>
                    <NumberInput value={spatial.animation.speed ?? 1} onChange={speed => change({ ...spatial.animation!, speed: Math.max(.01, Math.min(10, speed)) })} />
                    <label><input type="checkbox" checked={spatial.animation.loop !== false} onChange={e => change({ ...spatial.animation!, loop: e.target.checked })} /> Loop</label>
                    <label style={labelStyle}>Crossfade seconds (0 = off)</label>
                    <NumberInput value={spatial.animation.fade ?? 0} onChange={fade => {
                        const next = { ...spatial.animation! };
                        if (fade > 0) next.fade = Math.max(0.05, Math.min(1, fade)); else delete next.fade;
                        change(next);
                    }} />
                </>}
            </Section>;
        })()}
        {spatial.renderable && (() => {
            const renderable = spatial.renderable!;
            const mesh = meshes.get(renderable.meshAssetId);
            const primitiveSlots = mesh?.instances.reduce((max, instance) => {
                const material = instance.primitive.material;
                return typeof material === "number" ? Math.max(max, material + 1) : max;
            }, 0) ?? 0;
            const slotCount = Math.max(primitiveSlots, mesh?.materialColors?.length ?? 0,
                renderable.materialAssetIds?.length ?? 0);
            if (slotCount === 0 || materialAssets.length === 0) return null;
            return <Section title="3D materials">
                {Array.from({ length: slotCount }, (_, slot) => {
                    const assignedId = renderable.materialAssetIds?.[slot];
                    const assigned = materialAssets.find(asset => asset.id === assignedId);
                    const match = assigned?.source.match(/^(.*)#material-(\d+)$/);
                    const sourceMesh = match && assets.find(asset =>
                        asset.kind === "mesh" && asset.source === match[1]);
                    const material = sourceMesh && match
                        ? meshes.get(sourceMesh.id)?.materials?.[Number(match[2])]
                        : null;
                    return <div key={slot}>
                        <label style={labelStyle}>Slot {slot + 1}</label>
                        <select data-material-slot={slot} value={assignedId ?? ""} onChange={event => {
                            const materialId = event.target.value;
                            if (!materialId) return;
                            const next = copySpatial3D(spatial);
                            const ids = [...(next.renderable!.materialAssetIds ?? [])];
                            const meshAsset = assets.find(asset =>
                                asset.id === next.renderable!.meshAssetId && asset.kind === "mesh");
                            while (ids.length < slot) {
                                const source = meshAsset ? `${meshAsset.source}#material-${ids.length}` : "";
                                const imported = assets.find(asset => asset.kind === "material" && asset.source === source);
                                if (!imported) return;
                                ids.push(imported.id);
                            }
                            if (ids.length === slot) ids.push(materialId);
                            ids[slot] = materialId;
                            next.renderable!.materialAssetIds = ids;
                            onChange(next);
                        }} style={selectStyle}>
                            <option value="" disabled>Choose material…</option>
                            {materialAssets.map(asset => <option key={asset.id} value={asset.id}>
                                {asset.name ?? asset.id}
                            </option>)}
                        </select>
                        {material && <div style={{ color: colors.textFaint, fontSize: 9, margin: "-3px 0 6px" }}>
                            Metal {material.metallic.toFixed(2)} · Rough {material.roughness.toFixed(2)}
                            {material.baseColorTexture ? " · Base texture" : ""}
                            {material.metallicRoughnessTexture ? " · M/R texture" : ""}
                            {material.normalTexture ? " · Normal texture" : ""}
                            {material.emissiveTexture ? " · Emissive texture" : ""}
                            {material.alphaMode && material.alphaMode !== "OPAQUE" ? ` · ${material.alphaMode}` : ""}
                            {material.unlit ? " · Unlit" : ""}
                        </div>}
                    </div>;
                })}
            </Section>;
        })()}

        {spatial.light && <Section title="3D light">
            <label style={labelStyle}>Kind</label>
            <select data-light-kind-3d value={spatial.light.kind} onChange={event => {
                const kind = event.target.value as "directional" | "point";
                const light = spatial.light!;
                updateLight(kind === "directional"
                    ? { kind, color: light.color, intensity: light.intensity }
                    : { kind, color: light.color, intensity: light.intensity, range: 10 });
            }} style={selectStyle}>
                <option value="directional">Directional</option>
                <option value="point">Point</option>
            </select>
            <div style={gridStyle}>
                {(["x", "y", "z"] as const).map((channel, index) => <div key={channel}>
                    <label style={labelStyle}>{["Red", "Green", "Blue"][index]}</label>
                    <NumberInput value={spatial.light!.color[channel]} onChange={value => updateLight({
                        color: { ...spatial.light!.color, [channel]: Math.max(0, value) }
                    })} />
                </div>)}
            </div>
            <label style={labelStyle}>Intensity</label>
            <NumberInput value={spatial.light.intensity}
                onChange={value => updateLight({ intensity: Math.max(0, value) })} />
            {spatial.light.kind === "point" && <>
                <label style={labelStyle}>Range</label>
                <NumberInput value={spatial.light.range}
                    onChange={value => updateLight({ range: Math.max(0.001, value) })} />
            </>}
        </Section>}

        {spatial.environment && <Section title="HDR environment">
            <div style={{ color: colors.textFaint, marginBottom: 6 }}>
                {assets.find(asset => asset.id === spatial.environment!.textureAssetId)?.name
                    ?? assets.find(asset => asset.id === spatial.environment!.textureAssetId)?.source}
            </div>
            <label style={labelStyle}>Intensity</label>
            <NumberInput value={spatial.environment.intensity} onChange={value => {
                const next = copySpatial3D(spatial);
                next.environment = { ...next.environment!, intensity: Math.max(0, value) };
                onChange(next, true);
            }} />
            <label style={labelStyle}>Rotation°</label>
            <NumberInput value={spatial.environment.rotationDegrees} onChange={rotationDegrees => {
                const next = copySpatial3D(spatial);
                next.environment = { ...next.environment!, rotationDegrees };
                onChange(next, true);
            }} />
        </Section>}

        {spatial.composition2d && <Section title="2D in 3D">
            <label style={labelStyle}>Facing</label>
            <select data-composition-2d-mode value={spatial.composition2d.mode} onChange={event => {
                const next = copySpatial3D(spatial);
                next.composition2d = { ...next.composition2d!,
                    mode: event.target.value as "plane" | "billboard" };
                onChange(next, true);
            }} style={selectStyle}>
                <option value="plane">Plane — follows rotation</option>
                <option value="billboard">Billboard — faces camera</option>
            </select>
            <label style={labelStyle}>Pixels per unit</label>
            <NumberInput value={spatial.composition2d.pixelsPerUnit} onChange={pixelsPerUnit => {
                const next = copySpatial3D(spatial);
                next.composition2d = { ...next.composition2d!, pixelsPerUnit: Math.max(0.001, pixelsPerUnit) };
                onChange(next, true);
            }} />
            <label style={{ ...labelStyle, display: "flex", gap: 6, alignItems: "center" }}>
                <input type="checkbox" checked={spatial.composition2d.lit} onChange={event => {
                    const next = copySpatial3D(spatial);
                    next.composition2d = { ...next.composition2d!, lit: event.target.checked };
                    onChange(next, true);
                }} /> Lit surface
            </label>
        </Section>}

        <Effects3DInspector spatial={spatial} onChange={onChange} />
    </>;
}
