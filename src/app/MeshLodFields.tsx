/**
 * @module MeshLodFields
 * @description The same level count, triangle, diameter and error controls for export presets and mesh overrides.
 */
import React from "react";
import { MAX_LOD_PIXELS, type MeshLodLevel } from "../core/export/ExportPresets";

const field: React.CSSProperties = {
    font: "inherit", width: "100%", minWidth: 0, padding: 5, boxSizing: "border-box", borderRadius: 4,
    border: "1px solid #42435c", background: "#10101d", color: "#f1f3fa"
};

export function MeshLodFields({ levels, onChange, disabled, prefix = "" }: {
    levels: readonly MeshLodLevel[];
    onChange: (levels: readonly MeshLodLevel[]) => void;
    disabled?: boolean;
    prefix?: string;
}) {
    const set = (index: number, key: keyof MeshLodLevel, value: number) => {
        onChange(levels.map((level, i) => i === index ? { ...level, [key]: value } : level));
    };
    const count = (size: number) => {
        const first = levels[0];
        const next = { ratio: Math.max(1, Math.floor(first.ratio / 2)), error: Math.min(1, first.error * 2),
            pixels: Math.max(1, Math.round(first.pixels * 0.4)) };
        onChange(size === 1 ? [first] : [first, next]);
    };
    return <>
        <label>Mesh LOD levels
            <select aria-label={(prefix || "Mesh ") + "LOD levels"} disabled={disabled} style={field}
                value={levels.length} onChange={e => count(Number(e.target.value))}>
                <option value={1}>1 lower detail level</option>
                <option value={2}>2 lower detail levels</option>
            </select>
        </label>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))", gap: 6 }}>
            {levels.map((level, i) => {
                const label = "LOD " + (i + 1);
                const input = (key: keyof MeshLodLevel, title: string, min: number, max: number) =>
                    <label style={{ minWidth: 0, gridColumn: key === "error" ? "1 / -1" : undefined }}>{title}
                        <input type="number" style={field} aria-label={prefix + label + " " + title.toLowerCase()}
                            disabled={disabled} step={key === "error" ? "any" : 1} min={min} max={max}
                            value={Number.isFinite(level[key]) ? level[key] : ""}
                            onChange={e => set(i, key, e.target.valueAsNumber)} />
                    </label>;
                return <fieldset key={i} style={{ minWidth: 0, margin: 0, padding: "9px 8px", borderRadius: 5,
                    background: "#17172a", border: "1px solid #333450", lineHeight: 1.4, color: "#dadbe9" }}>
                    <legend>{label}</legend>
                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4 }}>
                        {input("ratio", "Triangles (%)", 1, 99)}
                        {input("pixels", "Pixels", 1, MAX_LOD_PIXELS)}
                        {input("error", "Error", 0, 1)}
                    </div>
                </fieldset>;
            })}
        </div>
        <small style={{ color: "#b0b4cc", overflowWrap: "anywhere" }}>Each percentage uses the near mesh as its base.
            Lower error preserves more detail (0–1). Pixels set the largest on-screen diameter for each level.</small>
    </>;
}
