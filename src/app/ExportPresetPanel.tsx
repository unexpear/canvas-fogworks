/**
 * @module ExportPresetPanel
 * @description Manage named game export presets in the editor profile and portable JSON files.
 */
import React, { useEffect, useRef, useState } from "react";
import { gameIcon } from "./GameIcon";
import { MeshLodFields } from "./MeshLodFields";
import { BUILTIN_PRESETS, CookOptions, DEFAULT_LOD_LEVELS, ExportPreset,
    MESH_RATIOS, parseExportPreset, parseGameExportOptions, PRESET_FILE_LIMIT, PRESET_NAME_LIMIT,
    readExportPreset, TEXTURE_LIMITS, UpdateFeed, updateFeedUrl } from "../core/export/ExportPresets";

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
    const [reading, setReading] = useState(false);
    const options = { cache: draft.cache, ...(draft.cook && { cook: draft.cook }),
        ...(draft.branding && { branding: draft.branding }) };
    let error: string | undefined;
    try { parseGameExportOptions(options); }
    catch (e) { error = e instanceof Error ? e.message : String(e); }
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
    return { library, records, active, draft, setDraft, notice, setNotice, options, update, error, reading, setReading };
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

function PresetLods({ cook, change }: { cook: CookOptions; change: (options: CookOptions) => void }) {
    const { lodLevels, ...defaults } = cook;
    return <>
        <label><input type="checkbox" aria-label="Automatic mesh LODs" checked={!!cook.autoLod}
            onChange={e => change({ ...defaults, autoLod: e.target.checked })} /> Automatic mesh LODs</label>
        <div style={hint}>Generate lighter levels for static, skinned and morphing meshes. The player selects detail by size on screen. Import settings can override this preset.</div>
        {cook.autoLod && <>
            <MeshLodFields levels={lodLevels ?? DEFAULT_LOD_LEVELS} onChange={levels => change({ ...cook, lodLevels: levels })} />
            <button type="button" style={button} disabled={!lodLevels} onClick={() => change(defaults)}>Reset LOD defaults</button>
        </>}
    </>;
}

function ChannelFields({ feed, change }: { feed: UpdateFeed; change: (next: UpdateFeed) => void }) {
    const names = feed.channels ?? (feed.channel ? [feed.channel] : []);
    let address;
    try { address = updateFeedUrl(feed); } catch { /* The preset reports incomplete fields. */ }
    return <>
        <label><input type="checkbox" aria-label="Named update channels" checked={feed.channel !== undefined}
            onChange={e => change({ url: feed.url, publicKey: feed.publicKey,
                ...(e.target.checked && { channel: "stable", channels: ["stable"] }) })} /> Named update channels</label>
        {feed.channel !== undefined && <>
            <label>Available channels
                <input style={field} aria-label="Available channels" value={names.join(",")} maxLength={263}
                    spellCheck={false} placeholder="stable,beta,nightly" onChange={e => {
                        const channels = e.target.value.split(",").map(name => name.trim());
                        const channel = feed.channel && channels.includes(feed.channel) ? feed.channel : channels[0];
                        change({ ...feed, channel, channels });
                    }} />
            </label>
            <div style={hint}>Separate names with commas. Players can switch between these channels on restart. Each has separate saves.</div>
            <label>Update channel
                <select style={field} value={feed.channel} aria-label="Update channel"
                    onChange={e => change({ ...feed, channel: e.target.value })}>
                    {names.map((name, i) => <option key={i} value={name}>{name}</option>)}
                </select>
            </label>
            <div style={hint}>New players start here. Updates publish to this channel.</div>
        </>}
        {address && <div style={hint}>Release folder · {address}</div>}
    </>;
}

export function ExportPresetPanel({ controls, busy }: { controls: ReturnType<typeof useExportPresets>; busy: boolean }) {
    const { library, records, active, draft, setDraft, notice, setNotice, update } = controls;
    const [confirm, ask] = useState(false);
    const file = useRef<HTMLInputElement>(null);
    const iconFile = useRef<HTMLInputElement>(null);
    const { error, reading, setReading } = controls;
    const mounted = useRef(false);
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; setReading(false); }; }, [setReading]);
    const custom = library.selected.startsWith("user:");
    const edited = !!draft.installer !== !!active.installer || draft.name !== active.name || draft.cache !== active.cache || draft.stream !== active.stream
        || JSON.stringify(draft.branding) !== JSON.stringify(active.branding)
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
            if (selected.size > PRESET_FILE_LIMIT) throw new Error("Export preset exceeds 8 KiB plus the optional game icon.");
            const text = new TextDecoder("utf-8", { fatal: true }).decode(await selected.arrayBuffer());
            if (mounted.current) save(readExportPreset(text), false);
        } catch (error) { if (mounted.current) fail(error); }
        finally { if (mounted.current) setReading(false); }
    };
    const loadIcon = async (input: HTMLInputElement) => {
        const selected = input.files?.[0];
        input.value = "";
        if (!selected || !draft.branding) return;
        setReading(true);
        try {
            const icon = await gameIcon(selected);
            if (mounted.current) patch({ branding: { ...draft.branding, icon } });
        } catch (e) { if (mounted.current) fail(e); }
        finally { if (mounted.current) setReading(false); }
    };
    const signingKey = async (action: "create" | "select") => {
        const branding = draft.branding;
        if (!branding?.updates || !window.electronAPI?.gameUpdateKey) return;
        setReading(true);
        try {
            const publicKey = await window.electronAPI.gameUpdateKey(action);
            if (mounted.current && publicKey) patch({ branding: { ...branding, updates: { ...branding.updates, publicKey } } });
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
            {draft.cook && <> · {draft.cook.optimize ? "Optimized" : "Standard packing"} · {cap ? cap + " px" : "Full size"}</>}
            {draft.cook?.textureCompression && draft.cook.textureCompression !== "none" && " · " + draft.cook.textureCompression.toUpperCase()}
            {draft.cook?.autoLod && " · Auto LOD"}
            {draft.installer && " · Installer"}
            {(draft.cook?.meshRatio ?? 100) < 100 && " · " + draft.cook?.meshRatio + "% triangles"}
            {draft.branding && <div>{draft.branding.title} · v{draft.branding.version}</div>}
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
                <div style={hint}>HTML accepts any target. Desktop builds use the current platform or Original assets.</div>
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
                    <label>GPU texture compression
                        <select style={field} aria-label="GPU texture compression" value={draft.cook.textureCompression ?? "none"}
                            onChange={e => patch({ cook: { ...draft.cook!, textureCompression: e.target.value as CookOptions["textureCompression"] } })}>
                            <option value="none">Off</option>
                            <option value="bc1">BC1 · opaque (DXT1)</option>
                            <option value="bc3">BC3 · alpha (DXT5)</option>
                            <option value="etc1">ETC1 · opaque (ETC2 RGB)</option>
                        </select>
                    </label>
                    <div style={hint}>Power-of-two 3D color maps keep a PNG fallback. Use BC3 for transparency. Extra mipmaps increase download size.</div>
                    <label>Mesh simplification
                        <select style={field} aria-label="Mesh simplification" value={draft.cook.meshRatio ?? 100}
                            onChange={e => patch({ cook: { ...draft.cook!, meshRatio: Number(e.target.value) as typeof MESH_RATIOS[number] } })}>
                            {MESH_RATIOS.map(r => <option key={r} value={r}>{r === 100 ? "Off" : "Keep about " + r + "% of triangles"}</option>)}
                        </select>
                    </label>
                    <div style={hint}>Near mesh reduction applies to static indexed meshes. Skins and morph targets keep their original near detail.</div>
                    <PresetLods cook={draft.cook} change={cook => patch({ cook })} />
                </>}
                {!draft.cook && <div style={hint}>Select a cooking target to enable GPU compression, mesh simplification and automatic LODs.</div>}
                <label><input type="checkbox" aria-label="Stream 3D assets in desktop and CLI" checked={draft.stream}
                    onChange={e => patch({ stream: e.target.checked })} /> Stream 3D assets in desktop and CLI</label>
                <div style={hint}>Write buffers, images and environments separately. HTML exports always stay in one file.</div>
                <label><input type="checkbox" aria-label="Build desktop installer" checked={!!draft.installer}
                    onChange={e => patch({ installer: e.target.checked })} /> Build desktop installer</label>
                <div style={hint}>Create an unsigned setup file for the current computer’s platform. Use a distinct title and version for each release.</div>
                <label><input type="checkbox" aria-label="Custom game branding" checked={!!draft.branding}
                    onChange={e => patch({ branding: e.target.checked ? { title: "", version: "1.0.0" } : undefined })} /> Custom game branding</label>
                {draft.branding && <>
                    <label>Game title
                        <input style={field} aria-label="Game title" placeholder="My game" value={draft.branding.title} maxLength={64}
                            onChange={e => patch({ branding: { ...draft.branding!, title: e.target.value } })} />
                    </label>
                    <label>Game version
                        <input style={field} aria-label="Game version" value={draft.branding.version} maxLength={17}
                            onChange={e => patch({ branding: { ...draft.branding!, version: e.target.value } })} />
                    </label>
                    <div style={{ ...row, alignItems: "center" }}>
                        {draft.branding.icon && <img alt="Game icon" width={36} height={36} src={"data:image/png;base64," + draft.branding.icon} />}
                        <input hidden type="file" ref={iconFile} aria-label="Game icon PNG" accept=".png,image/png" onChange={e => void loadIcon(e.target)} />
                        <button type="button" style={button} onClick={() => iconFile.current?.click()}>Choose icon…</button>
                        {draft.branding.icon && <button type="button" style={button}
                            onClick={() => patch({ branding: { ...draft.branding!, icon: undefined } })}>Clear icon</button>}
                    </div>
                    <div style={hint}>Square PNG up to 2048 px and 4 MiB. The preset includes a 256 px copy.</div>
                    <label><input type="checkbox" aria-label="Automatic game updates" checked={!!draft.branding.updates}
                        onChange={e => patch({ branding: { ...draft.branding!, updates: e.target.checked
                            ? { url: "", publicKey: "", channel: "stable", channels: ["stable"] } : undefined } })} /> Automatic game updates</label>
                    {draft.branding.updates && <>
                        <div style={hint}>Desktop players check this folder at launch and install signed updates on the next start.
                            Keep this address and key for later versions.</div>
                        <label>HTTPS update folder
                            <input type="url" style={field} aria-label="HTTPS update folder" placeholder="https://example.org/game/"
                                maxLength={1024} value={draft.branding.updates.url}
                                onChange={e => patch({ branding: { ...draft.branding!, updates: { ...draft.branding!.updates!, url: e.target.value } } })} />
                        </label>
                        <label>Public verification key
                            <textarea style={{ ...field, resize: "vertical", overflowWrap: "anywhere" }} rows={3} spellCheck={false}
                                aria-label="Public verification key" autoComplete="off"
                                value={draft.branding.updates.publicKey} maxLength={60} placeholder="Create a key or paste here"
                                onChange={e => patch({ branding: { ...draft.branding!, updates: { ...draft.branding!.updates!, publicKey: e.target.value.trim() } } })} />
                        </label>
                        {window.electronAPI?.gameUpdateKey && <div style={row}>
                            <button type="button" style={button} onClick={() => void signingKey("create")}>Create key…</button>
                            <button type="button" style={button} onClick={() => void signingKey("select")}>Use existing key…</button>
                        </div>}
                        <div style={hint}>Back up your private .cfkey outside the project. Never upload it.
                            The preset stores only the public key.</div>
                        <ChannelFields feed={draft.branding.updates} change={updates => patch({ branding: { ...draft.branding!, updates } })} />
                    </>}
                </>}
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
        {error && <div role="alert" style={{ ...hint, color: "#ffb3a7" }}>{error}</div>}
        {notice && <div role={notice.error ? "alert" : "note"} style={{ ...hint, color: notice.error ? "#ffb3a7" : "#95e1bf" }}>{notice.message}</div>}
    </fieldset>;
}
