/**
 * @module SaveCheckPanel
 * @description Check a previous game or player save against a preview of the selected export.
 */
import React, { useState } from "react";
import type { GameExportOptions } from "../core/export/ExportPresets";
import type { SaveCheckResult } from "../electron/SaveCompatibility";
import { registeredFontPayloads } from "../renderer/FontCache";
import type { ElectronAPI } from "./ElectronAPI";

export function SaveCheckPanel({ api, options, stream, disabled, setBusy, content, project, current }: {
    api: ElectronAPI;
    options: GameExportOptions;
    stream: boolean;
    disabled: boolean;
    setBusy: (busy: boolean) => void;
    content: () => string;
    project: () => string | null;
    current: () => boolean;
}) {
    const [mode, select] = useState("2d");
    const [report, show] = useState<SaveCheckResult | string | null>(null);
    const [checking, setChecking] = useState(false);
    const check = async () => {
        if (disabled) return;
        setBusy(true);
        setChecking(true);
        show(null);
        try {
            const spatial = mode !== "2d";
            const result = await api.checkGameSave(content(), project(), options, spatial ? "3d" : "2d",
                spatial ? registeredFontPayloads() : undefined, mode === "desktop" && stream);
            if (current()) show(result);
        } catch (error) {
            if (current()) show(error instanceof Error ? error.message : String(error));
        } finally { setChecking(false); setBusy(false); }
    };
    const ok = report && typeof report !== "string" && report.compatible;
    const control = { font: "inherit", padding: 5, border: "1px solid #42435c", borderRadius: 4, background: "#28293e", color: "#f1f3fa" };
    return <div style={{ margin: "9px 0", display: "grid", gap: 6, lineHeight: 1.45, overflowWrap: "anywhere" }}>
        <label>Check saves for
            <select aria-label="Save check target" disabled={disabled} style={{ ...control, width: "100%" }}
                value={mode} onChange={e => { select(e.target.value); show(null); }}>
                <option value="2d">2D HTML or desktop</option>
                <option value="html">3D HTML · inline</option>
                <option value="desktop">3D desktop · {stream ? "streamed" : "inline"}</option>
            </select>
        </label>
        <button style={control} disabled={disabled} onClick={check}>
            {checking ? "Checking…" : "Check save compatibility…"}
        </button>
        <small>Choose a player save, game HTML, update, manifest or provenance JSON. Uses the current preset. No saves are changed.</small>
        {report && <div role={ok ? "status" : "alert"} style={{ userSelect: "text", color: ok ? "#95e1bf" : "#ffbfab" }}>
            {typeof report === "string" ? report : <>
                <strong>{report.kind === "save" ? "Save" : "Build"} check {ok ? "passed" : "failed"}</strong>
                {report.messages.map((message, i) => <div key={i}>{message}</div>)}
                <div>Previous ID</div><code>{report.fromGameId}</code>
                <div>Current ID</div><code>{report.gameId}</code>
            </>}
        </div>}
    </div>;
}
