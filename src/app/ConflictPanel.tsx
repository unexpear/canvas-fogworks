/**
 * @module ConflictPanel
 * @description Compare both versions of each conflicting change and submit a complete, explicit resolution.
 */
import React, { useEffect, useRef, useState } from "react";
import type { ConflictChoices, ConflictRow } from "../core/actions/ConflictReview";

interface Props {
    title: string;
    rows: readonly ConflictRow[];
    initialChoices?: ConflictChoices;
    onApply: (choices: ConflictChoices) => void;
    onCancel: () => void;
    busy?: boolean;
    applyLabel?: string;
}
const pageSize = 5;

export function ConflictPanel({ title, rows, initialChoices, onApply, onCancel, busy, applyLabel = "Apply decisions" }: Props) {
    const [choices, setChoices] = useState<ConflictChoices>(initialChoices ?? {});
    const [page, go] = useState(0);
    const panel = useRef<HTMLDivElement>(null);
    useEffect(() => { panel.current?.scrollIntoView?.({ block: "nearest" }); }, [page]);
    const selected = (row: ConflictRow) => row.options.some(o => o.value === choices[row.key]) ? choices[row.key] : "";
    const pending = rows.filter(row => !selected(row));
    const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1);
    const start = Math.min(last, page) * pageSize;
    // Only ordinary, two-sided choices participate. Never detach a branch or approve a deletion in bulk.
    const ordinary = rows.filter(row => row.field);
    const all = (value: string) => setChoices({ ...choices, ...Object.fromEntries(ordinary.map(row => [row.key, value])) });
    return <div ref={panel} role="group" data-conflict-review="true" aria-label={title} aria-busy={!!busy} className="cl-card"
        style={{ width: "100%", boxSizing: "border-box", margin: "8px 0", borderColor: "#926f45", overflowWrap: "anywhere" }}>
        <div className="cl-row">
            <strong style={{ flex: 1, color: "#ffdc9d" }}>{title}</strong>
            <span role="status">{rows.length - pending.length} of {rows.length} decided</span>
        </div>
        {ordinary.length > 1 && <div className="cl-row" style={{ marginTop: 8 }}>
            <button disabled={busy} onClick={() => all("local")}>Keep all local</button>
            <button disabled={busy} onClick={() => all("incoming")}>Use all incoming</button>
            {ordinary.length < rows.length && <small>Other decisions need individual review.</small>}
        </div>}
        <div style={{ maxHeight: "42vh", overflowY: "auto", margin: "8px 0" }} key={start}>
            {rows.slice(start, start + pageSize).map((row, index) =>
                <div key={row.key} style={{ padding: "10px 4px", borderTop: "1px solid #37374f" }}>
                    <strong>{start + index + 1}. {row.title}</strong>
                    <div style={{ margin: "4px 0 8px", color: "#c3c4da" }}>{row.detail}</div>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                        {([["Previous", row.base], ["Local", row.local], ["Incoming", row.incoming]] as const)
                            .map(([label, text]) => text === undefined ? null : <div key={label}
                                style={{ flex: "1 1 135px", minWidth: 0, background: "#141425", padding: 8, borderRadius: 4 }}>
                                <small className="cl-label">{label}</small>
                                <div style={{ maxHeight: 88, overflow: "auto", whiteSpace: "pre-wrap" }}>{text}</div>
                            </div>)}
                    </div>
                    <select aria-label={`Decision ${start + index + 1}`} style={{ width: "100%", marginTop: 8 }} disabled={busy}
                        value={selected(row)} onChange={e => setChoices({ ...choices, [row.key]: e.target.value })}>
                        <option value="">Choose how to resolve…</option>
                        {row.options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                    </select>
                </div>)}
        </div>
        <div className="cl-row">
            {last > 0 && <>
                <button disabled={!start || busy} onClick={() => go(page - 1)}>Previous</button>
                <small>{page + 1} / {last + 1}</small>
                <button disabled={page >= last || busy} onClick={() => go(page + 1)}>Next</button>
                {!!pending.length && <button disabled={busy} onClick={() => go(Math.floor(rows.indexOf(pending[0]) / pageSize))}>First undecided</button>}
            </>}
            <span style={{ flex: 1 }} />
            <button disabled={busy} onClick={onCancel}>Cancel review</button>
            <button disabled={busy || !!pending.length || !rows.length} className="cl-mint"
                onClick={() => onApply(Object.fromEntries(rows.map(row => [row.key, selected(row)])))}>{applyLabel}</button>
        </div>
    </div>;
}
