/**
 * @module GameUpdatePanel
 * @description Choose the predecessor and patch policy for a desktop game update without saving local paths.
 */
import React, { useState } from "react";
import { updateFeedUrl, type GameBranding } from "../core/export/ExportPresets";

type PublishTarget = "https" | "folder";

export function GameUpdatePanel({ branding, stream, disabled, onExport }: {
    branding?: GameBranding;
    stream: boolean;
    disabled: boolean;
    onExport: (mode: "2d" | "3d", fromId: string, incremental: boolean, publish?: PublishTarget) => void;
}) {
    const [from, setFrom] = useState("");
    const [mode, select] = useState<"2d" | "3d">("2d");
    const [incremental, setIncremental] = useState(true);
    const [publish, setPublish] = useState<PublishTarget | "">("");
    let address;
    try { if (branding?.updates) address = updateFeedUrl(branding.updates); } catch { /* Incomplete preset. */ }
    const destination = address && publish || undefined;
    const id = from.trim();
    const invalid = id !== "" && !/^[a-f0-9]{64}$/.test(id);
    const control: React.CSSProperties = { font: "inherit", padding: 5, width: "100%", boxSizing: "border-box",
        color: "#f1f3fa", background: "#22243b", border: "1px solid #42435c", borderRadius: 4 };
    return <details style={{ margin: "10px 0", color: "#dadbe9", lineHeight: 1.45 }}>
        <summary style={{ color: "#9dccff", cursor: "pointer" }}>Desktop game update</summary>
        <div style={{ marginTop: 6, display: "grid", gap: 6, overflowWrap: "anywhere" }}>
            {branding ? <>
                <strong>{branding.title} · v{branding.version}</strong>
                <small>Use the original title and a higher version. The update includes game content and assets.</small>
                <label>Player
                    <select style={control} aria-label="Game update target" disabled={disabled} value={mode}
                        onChange={e => { select(e.target.value as "2d" | "3d"); setFrom(""); }}>
                        <option value="2d">2D desktop</option>
                        <option value="3d">3D desktop · {stream ? "streamed" : "inline"}</option>
                    </select>
                </label>
                <label>Previous game ID (optional)
                    <input style={control} aria-label="Previous game ID" value={from} placeholder="Choose a file on export"
                        disabled={disabled} spellCheck={false} onChange={e => setFrom(e.target.value)} />
                </label>
                {invalid && <small role="alert" style={{ color: "#ffbfab" }}>Paste the full 64-character lowercase game ID or clear this field.</small>}
                <small>Leave blank to choose a previous game HTML, 3D manifest or update file after picking the export folder.</small>
                <label><input type="checkbox" aria-label="Include incremental patch" disabled={disabled || !!id}
                    checked={!id && incremental} onChange={e => setIncremental(e.target.checked)} /> Include incremental patch</label>
                <small>{id ? "A game ID produces a full update. Clear it to select the previous game files for a patch."
                    : incremental ? "Choose the old HTML with its streams folder or a .cfupdate. A smaller .cfpatch ships alongside the full update when possible."
                    : "Export the full .cfupdate only."}</small>
                {address && <>
                    <label>After signing
                        <select style={control} aria-label="Patch publishing" disabled={disabled} value={publish}
                            onChange={e => setPublish(e.target.value as PublishTarget | "")}>
                            <option value="">Export files only</option>
                            <option value="https">Publish over HTTPS</option>
                            <option value="folder">Publish to a site folder</option>
                        </select>
                    </label>
                    <small>Feed · {address}</small>
                    <small>{publish === "https" ? "Confirm the destination to upload and verify files. Requires a server supporting conditional PUT."
                        : publish === "folder" ? "Choose the site root separately. Named channels use a subfolder."
                        : "Sign with the matching .cfkey. Upload the game files first and the signed JSON last."}</small>
                </>}
                <button style={control} disabled={disabled || invalid || (!!branding.updates && !address)}
                    onClick={() => onExport(mode, id, !id && incremental, destination)}>
                    {destination ? "Export and publish…" : "Export game update…"}
                </button>
                <small>Check saves before sharing. Players can apply either file from Game → Install update.</small>
            </> : <small>Enable Custom game branding in Preset settings. Use the same title as the installed game and a higher version.</small>}
        </div>
    </details>;
}
