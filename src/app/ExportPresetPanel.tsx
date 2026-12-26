/**
 * @module ExportPresetPanel
 * @description Manage named game export presets in the editor profile and portable JSON files.
 */
import React, { useEffect, useRef, useState } from "react";
import { BUILTIN_PRESETS, ExportPreset, parseExportPreset, parseGameExportOptions,
    PRESET_FILE_LIMIT, PRESET_NAME_LIMIT, readExportPreset, TEXTURE_LIMITS } from "../core/export/ExportPresets";

export const PRESET_STORAGE = "canvas-fogworks.export-presets.v1";
const LIMIT = 32;
const builtins = Object.entries(BUILTIN_PRESETS);
type Library = { selected: string; custom: ExportPreset[] };
type Notice = { message: string; error?: boolean };

function choices(custom: ExportPreset[]): [string, ExportPreset][] {
    return [...builtins, ...custom.map((p): [string, ExportPreset] => ["user:" + p.name, p])];
}

function uniqueName(desired: string, all: [string, ExportPreset][]): string {
    const used = new Set(all.map(([, p]) => p.name.toLowerCase()));
    let name = desired;
    for (let i = 2; used.has(name.toLowerCase()); i++) {
        const suffix = " (" + i + ")";
        name = desired.slice(0, PRESET_NAME_LIMIT - suffix.length).trimEnd() + suffix;
    }
    return name;
}

function initial() {
    const fallback = { selected: "source", custom: [] };
    try {
        const saved = localStorage.getItem(PRESET_STORAGE);
        if (saved === null) return { library: fallback };
        if (saved.length > PRESET_FILE_LIMIT * LIMIT) throw new Error();
        const { selected, custom } = JSON.parse(saved);
        if (!Array.isArray(custom) || custom.length > LIMIT) throw new Error();
        const presets = custom.map(parseExportPreset);
        const records = choices(presets);
        if (!records.some(([key]) => key === selected)
            || new Set(records.map(([, p]) => p.name.toLowerCase())).size !== records.length) throw new Error();
        return { library: { selected, custom: presets } as Library };
    } catch {
        return { library: fallback, warning: "Could not load local presets. Using original assets." };
    }
}

/** The draft stays live when the user changes tabs in the Folders drawer. */
export function useExportPresets() {
    const [start] = useState(initial);
    const [library, setLibrary] = useState<Library>(start.library);
    const [notice, setNotice] = useState<Notice | null>(start.warning ? { message: start.warning, error: true } : null);
    const records = choices(library.custom);
    const active = records.find(([id]) => id === library.selected)![1];
    const [draft, setDraft] = useState(active);
    const options = parseGameExportOptions({ cache: draft.cache, cook: draft.cook });
    function update(next: Library, selected: ExportPreset, message?: string) {
        setLibrary(next);
        setDraft(selected);
        try {
            localStorage.setItem(PRESET_STORAGE, JSON.stringify(next));
            setNotice(message ? { message } : null);
        } catch {
            setNotice({ message: "Local storage failed. Export JSON to keep this preset before closing Folders.", error: true });
        }
    }
    return { library, records, active, draft, setDraft, notice, setNotice, options, update };
}

const panel: React.CSSProperties = {
    minWidth: 0, margin: "6px 0", padding: "9px 8px", borderRadius: 5, background: "#17172a",
    border: "1px solid #333450", display: "grid", gap: 7, lineHeight: 1.4, color: "#dadbe9"
};
const field: React.CSSProperties = {
    font: "inherit", width: "100%", minWidth: 0, padding: 5, boxSizing: "border-box", borderRadius: 4,
    border: "1px solid #42435c", background: "#10101d", color: "#f1f3fa"
};
const row: React.CSSProperties = { display: "flex", flexWrap: "wrap", gap: 4 };
const button: React.CSSProperties = { ...field, width: "auto", flex: "1 0 auto", background: "#28293e", cursor: "pointer" };
const hint: React.CSSProperties = { color: "#b0b4cc", fontSize: 10, overflowWrap: "anywhere" };

export function ExportPresetPanel({ controls, busy }: { controls: ReturnType<typeof useExportPresets>; busy: boolean }) {
    const { library, records, active, draft, setDraft, notice, setNotice, update } = controls;
    const [confirm, ask] = useState(false);
    const file = useRef<HTMLInputElement>(null);
    const [reading, setReading] = useState(false);
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    const custom = library.selected.startsWith("user:");
    const edited = draft.name !== active.name || draft.cache !== active.cache || draft.stream !== active.stream
        || JSON.stringify(draft.cook) !== JSON.stringify(active.cook);
    const patch = (change: Partial<ExportPreset>) => {
        setDraft({ ...draft, ...change });
        setNotice(null);
        ask(false);
    };
    const fail = (error: unknown) => setNotice({ message: error instanceof Error ? error.message : String(error), error: true });
    const select = (id: string) => {
        update({ ...library, selected: id }, records.find(([key]) => key === id)![1]);
        ask(false);
    };
    const save = (value: ExportPreset, replace: boolean) => {
        try {
            const preset = parseExportPreset(value);
            if (replace) {
                if (!custom || records.some(([id, p]) => id !== library.selected && p.name.toLowerCase() === preset.name.toLowerCase())) {
                    throw new Error("Choose a different preset name.");
                }
            } else {
                if (library.custom.length >= LIMIT) throw new Error("Remove a preset before adding another. The limit is 32.");
                preset.name = uniqueName(preset.name, records);
            }
            const next = replace ? library.custom.map(p => p === active ? preset : p) : [...library.custom, preset];
            update({ selected: "user:" + preset.name, custom: next }, preset, "Saved " + preset.name + ".");
            ask(false);
        } catch (error) { fail(error); }
    };
    const remove = () => {
        update({ selected: "source", custom: library.custom.filter(p => p !== active) }, BUILTIN_PRESETS.source,
            "Removed " + active.name + ".");
        ask(false);
    };
    const load = async (input: HTMLInputElement) => {
        const selected = input.files?.[0];
        input.value = "";
        if (!selected) return;
        setReading(true);
        try {
            if (selected.size > PRESET_FILE_LIMIT) throw new Error("Export preset exceeds 8 KiB.");
            const text = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
            if (mounted.current) save(readExportPreset(text), false);
        } catch (error) { if (mounted.current) fail(error); }
        finally { if (mounted.current) setReading(false); }
    };
    const download = () => {
        try {
            const preset = parseExportPreset(draft);
            const href = URL.createObjectURL(new Blob([JSON.stringify(preset, null, 2) + "\n"], { type: "application/json" }));
            try {
                const link = document.createElement("a");
                link.download = "Fogworks-" + preset.name.replace(/[<>:"/\\|?*]/g, "_") + ".json";
                link.href = href;
                link.click();
                setNotice({ message: "Preset download requested." });
            } finally { setTimeout(() => URL.revokeObjectURL(href), 1000); }
        } catch (error) { fail(error); }
    };
    const target = draft.cook?.target ?? "source";
    const cap = draft.cook?.maxTextureSize;
    return <fieldset style={panel} disabled={busy || reading}>
        <label>Game export preset
            <select style={field} aria-label="Game export preset" value={library.selected} onChange={e => select(e.target.value)}>
                {records.map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}
            </select>
        </label>
        <div style={hint}>{BUILTIN_PRESETS[target].name}
            {draft.cook && <> · {draft.cook.optimize ? "Optimized" : "No compression changes"} · {cap ? cap + " px" : "Full size"}</>}
            {edited && <span style={{ color: "#ffd48c" }}> · Unsaved changes</span>}
        </div>
        <label title="Reuse unchanged work between exports. Uncheck for a clean build.">
            <input type="checkbox" checked={draft.cache} onChange={e => patch({ cache: e.target.checked })} /> Use game build cache
        </label>
        <details data-export-preset-settings="">
            <summary style={{ color: "#9dccff", cursor: "pointer" }}>Preset settings</summary>
            <div style={{ display: "grid", gap: 7, marginTop: 8 }}>
                <label>Cooking target
                    <select style={field} aria-label="Cooking target" value={target} onChange={e => {
                        const key = e.target.value as keyof typeof BUILTIN_PRESETS;
                        patch({ cook: BUILTIN_PRESETS[key].cook });
                    }}>
                        {builtins.map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}
                    </select>
                </label>
                <div style={hint}>Target settings prepare assets for HTML export. Source files stay unchanged.</div>
                {draft.cook && <>
                    <label><input type="checkbox" aria-label="Optimize assets" checked={draft.cook.optimize}
                        onChange={e => patch({ cook: { ...draft.cook!, optimize: e.target.checked } })} /> Optimize assets</label>
                    <div style={hint}>Compact models and use {target === "web" ? "maximum" : target === "windows" ? "balanced" : "fast"} PNG compression.</div>
                    <label>3D texture limit
                        <select style={field} aria-label="3D texture limit" value={cap}
                            onChange={e => patch({ cook: { ...draft.cook!, maxTextureSize: Number(e.target.value) as typeof TEXTURE_LIMITS[number] } })}>
                            {TEXTURE_LIMITS.map(size => <option key={size} value={size}>{size ? size + " px" : "Full size"}</option>)}
                        </select>
                    </label>
                    <div style={hint}>Applies to 8-bit PNG model textures and HDR environments. 2D artwork keeps its dimensions.</div>
                </>}
                <label><input type="checkbox" aria-label="Stream 3D assets in CLI" checked={draft.stream}
                    onChange={e => patch({ stream: e.target.checked })} /> Stream 3D assets in CLI</label>
                <div style={hint}>The command-line packager reads exported JSON with --preset. Editor games stay in one HTML file.</div>
                <label>Preset name
                    <input style={field} aria-label="Preset name" value={draft.name} maxLength={PRESET_NAME_LIMIT}
                        onChange={e => patch({ name: e.target.value })} />
                </label>
                <div style={row}>
                    {custom && <button type="button" style={button} disabled={!edited} onClick={() => save(draft, true)}>Save changes</button>}
                    <button type="button" style={button} onClick={() => save(draft, false)}>Save as new</button>
                    {edited && <button type="button" style={button} onClick={() => select(library.selected)}>Reset</button>}
                </div>
                <div style={row}>
                    <button type="button" style={button} onClick={() => file.current?.click()}>Import JSON…</button>
                    <input hidden type="file" ref={file} aria-label="Import export preset" accept=".json,application/json"
                        onChange={e => void load(e.target)} />
                    <button type="button" style={button} onClick={download}>Export JSON</button>
                </div>
                <div style={hint}>Saved presets are available to all projects on this device. Export JSON to share one.</div>
                {custom && (confirm ? <div style={row}>
                    <span style={{ overflowWrap: "anywhere" }}>Remove {active.name} from this device?</span>
                    <button type="button" style={button} onClick={remove}>Remove preset</button>
                    <button type="button" style={button} onClick={() => ask(false)}>Cancel</button>
                </div> : <button type="button" style={{ ...button, color: "#ffc1b7" }} onClick={() => ask(true)}>Remove preset…</button>)}
            </div>
        </details>
        {notice && <div role={notice.error ? "alert" : "note"} style={{ ...hint, color: notice.error ? "#ffb3a7" : "#95e1bf" }}>{notice.message}</div>}
    </fieldset>;
}
