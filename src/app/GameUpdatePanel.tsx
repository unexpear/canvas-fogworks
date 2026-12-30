/**
 * @module GameUpdatePanel
 * @description Choose the predecessor and patch policy for a desktop game update without saving local paths.
 */
import React, { useState } from "react";
import type { ElectronAPI } from "./ElectronAPI";
import { updateFeedUrl, type GameBranding } from "../core/export/ExportPresets";
import { MAX_ROLLOUT_STAGES, parseRollout, rolloutSummary, utcMinute, type GameRollout, type RolloutStage } from "../core/export/GameRollout";

type PublishTarget = "https" | "folder";
const day = 24 * 60 * 60 * 1000;
const control: React.CSSProperties = { font: "inherit", padding: 5, width: "100%", boxSizing: "border-box",
    color: "#f1f3fa", background: "#22243b", border: "1px solid #42435c", borderRadius: 4, colorScheme: "dark" };

function RolloutFields({ plan, change, error, disabled }: {
    plan: GameRollout; change: (value: GameRollout) => void; error?: string; disabled: boolean;
}) {
    const update = (index: number, edits: Partial<RolloutStage>) =>
        change({ ...plan, stages: plan.stages.map((s, i) => i === index ? { ...s, ...edits } : s) });
    const last = plan.stages.length - 1;
    const add = () => {
        const stages = [...plan.stages];
        const before = stages[last - 1]?.percent ?? plan.initial;
        const end = stages[last];
        stages[last] = { ...end, percent: Math.floor((before + 100) / 2) };
        stages.push({ percent: 100, at: utcMinute(Date.parse(end.at) + day) });
        change({ ...plan, stages });
    };
    return <fieldset disabled={disabled} style={{ margin: 0, border: "1px solid #42435c", minWidth: 0, padding: 7 }}>
        <legend>Release schedule · UTC</legend>
        <small>Each stage adds players. Use 0% to delay the start. Requires a player with staged update support.</small>
        <label style={{ display: "block", marginTop: 5 }}>Initial players (%)
            <input style={control} aria-label="Initial rollout (%)" type="number" min={0} max={99}
                value={Number.isFinite(plan.initial) ? plan.initial : ""}
                onChange={e => change({ ...plan, initial: e.target.valueAsNumber })} />
        </label>
        {plan.stages.map((s, i) => <div key={i} style={{ margin: "8px 0", display: "grid", gap: 4, minWidth: 0 }}>
            <label>Stage {i + 1} · total (%)
                <input style={control} type="number" aria-label={`Stage ${i + 1} total (%)`}
                    min={1} max={100} readOnly={i === last} value={Number.isFinite(s.percent) ? s.percent : ""}
                    onChange={e => update(i, { percent: e.target.valueAsNumber })} />
            </label>
            <input type="datetime-local" aria-label={`Stage ${i + 1} time (UTC)`} style={{ ...control, minWidth: 0, fontSize: 11 }}
                value={s.at.slice(0, -1)} onChange={e => update(i, { at: e.target.value + "Z" })} />
            {i !== last && <button type="button" style={control}
                onClick={() => change({ ...plan, stages: plan.stages.filter((_, n) => n !== i) })}>Remove stage {i + 1}</button>}
        </div>)}
        {plan.stages.length < MAX_ROLLOUT_STAGES && <button type="button" style={control}
            disabled={!!error || (plan.stages[last - 1]?.percent ?? plan.initial) >= 99} onClick={add}>Add stage</button>}
        <label style={{ display: "block", marginTop: 8 }}><input type="checkbox" aria-label="Monitor and pause automatically" checked={!!plan.monitor}
            onChange={e => change({ ...plan, monitor: e.target.checked ? { sampleSize: 20, failurePercent: 10 } : undefined })} />
            Monitor and pause automatically</label>
        {plan.monitor && <>
            {(["sampleSize", "failurePercent"] as const).map(field => <label key={field}>
                {field === "sampleSize" ? "Recent startup reports" : "Pause at failure rate (%)"}
                <input style={control} type="number" aria-label={field === "sampleSize" ? "Recent startup reports" : "Pause at failure rate (%)"}
                    min={field === "sampleSize" ? 2 : 1} max={field === "sampleSize" ? 10000 : 100}
                    value={Number.isFinite(plan.monitor![field]) ? plan.monitor![field] : ""}
                    onChange={e => change({ ...plan, monitor: { ...plan.monitor!, [field]: e.target.valueAsNumber } })} />
            </label>)}
            <small>Requires a monitored player and the game:monitor service at the feed. Updates wait while it is offline.
                Players choose whether to report. The threshold applies after a full sample.</small>
            <label style={{ display: "block", marginTop: 8 }}>
                <input type="checkbox" aria-label="Resume automatically" checked={!!plan.monitor.resume}
                    onChange={e => change({ ...plan, monitor: { ...plan.monitor!,
                        resume: e.target.checked ? { minutes: 60, maxAttempts: 1 } : undefined } })} />
                Resume automatically
            </label>
            {plan.monitor.resume && <>
                {(["minutes", "maxAttempts"] as const).map(field => <label key={field}>
                    {field === "minutes" ? "Quiet period (minutes)" : "Maximum automatic resumes"}
                    <input style={control} type="number" min={1} max={field === "minutes" ? 10080 : 10}
                        aria-label={field === "minutes" ? "Quiet period (minutes)" : "Maximum automatic resumes"}
                        value={Number.isFinite(plan.monitor!.resume![field]) ? plan.monitor!.resume![field] : ""}
                        onChange={e => change({ ...plan, monitor: { ...plan.monitor!, resume: {
                            ...plan.monitor!.resume!, [field]: e.target.valueAsNumber } } })} />
                </label>)}
                <small>Each new failure restarts the timer. Even silence allows a retry at the current scheduled percentage.
                    Manual pauses stay in place.</small>
            </>}
        </>}
        <div style={{ marginTop: 6 }}>
            {error ? <small role="alert" style={{ color: "#ffbfab" }}>{error}</small> : <small>{rolloutSummary(plan)}</small>}
        </div>
        <small>Check UTC times before signing. Published schedules are fixed.</small>
    </fieldset>;
}

function RolloutHealth({ branding, disabled, check, signRollback }: {
    branding: GameBranding; disabled: boolean; check: ElectronAPI["checkRollout"];
    signRollback?: ElectronAPI["signRolloutRollback"];
}) {
    const [result, setResult] = useState<Awaited<ReturnType<typeof check>>>();
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState("");
    const [time, setTime] = useState("");
    const [signed, setSigned] = useState(false);
    async function inspect() {
        setBusy(true);
        setFailure("");
        try {
            const data = await check(branding);
            if (data) { setResult(data); setTime(new Date().toLocaleString()); setSigned(false); }
        } catch (error) { setResult(null); setFailure((error as Error).message); }
        finally { setBusy(false); }
    }
    async function sign() {
        if (!result || !signRollback || result.state === "rollback") return;
        setBusy(true);
        setFailure("");
        try { setSigned(await signRollback(branding, result.id)); }
        catch (error) { setFailure((error as Error).message); }
        finally { setBusy(false); }
    }
    const policy = result?.rollout.monitor;
    return <>
        <button type="button" style={control} disabled={busy || disabled} onClick={inspect}>
            Check rollout health…</button>
        {failure && <small role="alert">{failure}</small>}
        {result && policy && <section role="status" style={{ padding: 8, background: "#19192a", borderRadius: 5 }}>
            <strong style={{ color: result.state === "active" ? "#9de8ca" : "#ffbfab" }}>
                {{ active: "Active", automatic: "Paused automatically", manual: "Paused by operator",
                    rollback: "Withdrawn · fleet rollback" }[result.state]}
            </strong>
            <div>v{result.version} · {result.mode.toUpperCase()} · {result.channel ?? "Default channel"}</div>
            <div>{result.healthy} healthy · {result.failed} failed</div>
            <div>Recent failures · {result.recentFailed} of {result.recent}
                {result.recent > 0 && ` (${(100 * result.recentFailed / result.recent).toFixed(1)}%)`}</div>
            <progress aria-label="Startup reports collected" style={{ width: "100%" }} max={policy.sampleSize} value={result.recent} />
            {result.state === "automatic" && <div>Paused after {result.triggerFailures} failures in {policy.sampleSize} reports.</div>}
            {policy.resume && <div>Automatic resumes · {result.resumes ?? 0} of {policy.resume.maxAttempts}</div>}
            {result.resumeAt && <div>Next retry · {new Date(result.resumeAt).toLocaleString()}</div>}
            {result.state === "automatic" && !result.resumeAt && <div>Requires operator review</div>}
            <small>{rolloutSummary(result.rollout)}</small>
            <div><small>Checked {time} · Window {result.epoch}</small></div>
            <details><summary>Rollout ID</summary><code style={{ userSelect: "all" }}>{result.id}</code></details>
            {result.state === "rollback" ? <small>Delivery stopped permanently. Supported players restore a prior version on their next online launch with automatic updates enabled.</small>
                : signRollback && <>
                    <button type="button" style={control} disabled={busy || disabled} onClick={sign}>Sign fleet rollback…</button>
                    <small>{signed ? "Order saved. Apply it on your monitor host with game:monitor rollback."
                        : "Create an offline order for this release. Apply it separately on the monitor host."}</small>
                </>}
        </section>}
    </>;
}

export function GameUpdatePanel({ branding, stream, disabled, onExport, checkRollout, signRollback }: {
    branding?: GameBranding;
    stream: boolean;
    disabled: boolean;
    checkRollout?: ElectronAPI["checkRollout"];
    signRollback?: ElectronAPI["signRolloutRollback"];
    onExport: (mode: "2d" | "3d", fromId: string, incremental: boolean, publish?: PublishTarget, rollout?: GameRollout) => void;
}) {
    const [from, setFrom] = useState("");
    const [mode, select] = useState<"2d" | "3d">("2d");
    const [incremental, setIncremental] = useState(true);
    const [publish, setPublish] = useState<PublishTarget | "">("");
    const [schedule, setSchedule] = useState<GameRollout>();
    let address;
    try { if (branding?.updates) address = updateFeedUrl(branding.updates); } catch { /* Incomplete preset. */ }
    const destination = address && publish || undefined;
    const id = from.trim();
    const invalid = id !== "" && !/^[a-f0-9]{64}$/.test(id);
    let rollout: GameRollout | undefined, error: string | undefined;
    if (address && schedule) {
        try { rollout = parseRollout(schedule); }
        catch (e) { error = (e as Error).message; }
    }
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
                    <label><input type="checkbox" checked={!!schedule} disabled={disabled} aria-label="Staged rollout"
                        onChange={e => setSchedule(e.target.checked ? {
                            initial: 10, stages: [{ percent: 100, at: utcMinute(Date.now() + day) }]
                        } : undefined)} /> Staged rollout</label>
                    {schedule && <RolloutFields plan={schedule} change={setSchedule} error={error} disabled={disabled} />}
                    <label>After signing
                        <select style={control} aria-label="Patch publishing" disabled={disabled} value={publish}
                            onChange={e => setPublish(e.target.value as PublishTarget | "")}>
                            <option value="">Export files only</option>
                            <option value="https">Publish over HTTPS</option>
                            <option value="folder">Publish to a site folder</option>
                        </select>
                    </label>
                    <small>Feed · {address}</small>
                    {checkRollout && <RolloutHealth key={JSON.stringify([address, branding.title, branding.version, branding.updates?.publicKey])}
                        branding={branding} check={checkRollout} signRollback={signRollback} disabled={disabled} />}
                    <small>{publish === "https" ? "Confirm the destination to upload and verify files. Requires a server supporting conditional PUT."
                        : publish === "folder" ? "Choose the site root separately. Named channels use a subfolder."
                        : "Sign with the matching .cfkey. Upload the game files first and the signed JSON last."}</small>
                </>}
                <button style={control} disabled={disabled || invalid || !!error || (!!branding.updates && !address)}
                    onClick={() => onExport(mode, id, !id && incremental, destination, rollout)}>
                    {destination ? "Export and publish…" : "Export game update…"}
                </button>
                <small>Check saves before sharing. Players can apply either file from Game → Install update.</small>
            </> : <small>Enable Custom game branding in Preset settings. Use the same title as the installed game and a higher version.</small>}
        </div>
    </details>;
}
