/** @module LogicLibrary @description Searchable, draggable node library shared by the sidebar and wire menu. */
import React, { useState } from "react";
import type { BehaviorNode } from "../core/document/BehaviorGraph";
import type { LogicItem } from "./LogicModel";

const paths = {
    logic: "M5 9v6m4-9h5a4 4 0 014 4v5M2 3h6v6H2zM2 15h6v6H2zM15 15h6v6h-6z",
    search: "M17 10a7 7 0 11-14 0 7 7 0 0114 0ZM15 15l6 6",
    event: "M13 2 4 14h7l-1 8 10-13h-8z",
    branch: "M3 12h5m0 0c5 0 2-7 7-7h6m-3-3 3 3-3 3M8 12c5 0 2 7 7 7h6m-3-3 3 3-3 3",
    delay: "M21 12a9 9 0 11-18 0 9 9 0 0118 0ZM12 6v6l4 2",
    repeat: "M17 2l4 4-4 4M3 11v-1a4 4 0 014-4h14M7 22l-4-4 4-4m14-1v1a4 4 0 01-4 4H3",
    emit: "M3 10 21 3l-7 18-3-8zM11 13 21 3",
    action: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10",
    score: "M5 9h14M5 15h14M11 4 8 20M16 4l-3 16",
    checkpoint: "M5 21V4c6-5 8 4 15 0v10c-7 4-9-5-15 0",
    win: "M7 3h10v6a5 5 0 01-10 0ZM7 5H3v2q0 5 5 5m9-7h4v2q0 5-5 5m-4 2v6m-5 1h10",
    lose: "M21 12a9 9 0 11-18 0 9 9 0 0118 0ZM9 9l6 6m0-6-6 6",
    velocity: "M3 6h11m-7 6h14m-6-6 6 6-6 6M3 18h7",
    assign: "M8 4H4v16h4M16 4h4v16h-4M9 9l6 6m-6 0 6-6",
    compare: "M8 7 3 12l5 5M16 7l5 5-5 5M14 4l-4 16",
    call: "M17 5c-3-3-6-1-7 3L8 17c-.7 3-3 5-6 2M5 10h9m0 4 7 7m0-7-7 7",
    fit: "M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M9 9h6v6H9z",
    arrange: "M2 9h6v6H2zM16 3h6v6h-6zM16 15h6v6h-6zM8 12h4M16 6h-4v12h4",
    play: "m6 4 13 8-13 8z",
    reset: "M4 10a8 8 0 118 10 8 8 0 01-7-4M4 4v6h6",
    undo: "m9 5-6 6 6 6M3 11h11a7 7 0 017 7",
    redo: "m15 5 6 6-6 6m6-6H10a7 7 0 00-7 7",
    close: "M6 6l12 12M18 6 6 18",
    plus: "M5 12h14M12 5v14",
    minus: "M5 12h14",
    arrow: "M5 12h14m-6-6 6 6-6 6",
    trash: "M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7",
    check: "m4 12 5 5L20 6",
    save: "M4 3h13l4 4v14H4ZM8 3v6h8V3M8 21v-7h9v7",
    nodes: "M3 3h7v7H3ZM14 3h7v7h-7zM3 14h7v7H3ZM14 14h7v7h-7z",
    panel: "M3 4h18v16H3ZM10 4v16",
    duplicate: "M8 8h12v12H8zM15 5V3H3v12h2M11 14h6m-3-3v6",
    copy: "M9 8h11v13H9zM15 5V3H4v13h2",
    paste: "M8 5H5v16h14V5h-3M8 3h8v4H8zM9 12h6m-6 4h4"
};
export function LogicIcon({ name, size = 16 }: {name: keyof typeof paths; size?: number}) {
    return <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" fill={name === "play" ? "currentColor" : "none"}
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        <path d={paths[name]}/>
    </svg>;
}
export function nodeIcon(node: BehaviorNode): keyof typeof paths {
    if (node.kind !== "action") return node.kind;
    const {kind} = node.action;
    return kind === "spawn" || kind === "despawn" ? "action" : kind;
}
export function logicColor(kind: BehaviorNode["kind"]) {
    switch (kind) {
        case "event": return "#ff879c";
        case "branch": case "compare": return "#f4b966";
        case "action": return "#73b5ff";
        case "assign": case "call": return "#b79aff";
        default: return "#58dbc5";
    }
}
export const LOGIC_MIME = "application/x-fogworks-logic";
export function LogicLibrary({items, onPick, popup = false}: {
    items: LogicItem[]; onPick: (item: LogicItem) => void; popup?: boolean;
}) {
    const [search, setSearch] = useState("");
    const results = items.filter(item => (item.title + " " + item.group + " " + item.description)
        .toLowerCase().includes(search.trim().toLowerCase()));
    return <>
        <div className="lg-search">
            <LogicIcon name="search"/>
            <input aria-label={popup ? "Search compatible nodes" : "Search nodes"} autoFocus={popup}
                placeholder="Search nodes…" value={search} onChange={e => setSearch(e.target.value)}
                onKeyDown={e => {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        const first = results.find(i => !i.disabled);
                        if (first) onPick(first);
                    }
                }}/>
            {search && <button title="Clear search" onClick={() => setSearch("")}><LogicIcon name="close" size={14}/></button>}
        </div>
        <div className="lg-list">
            {!results.length && <p>No matching nodes.</p>}
            {Array.from(new Set(results.map(item => item.group))).map(group => (
                <details key={group + (search ? "-search" : "")} open>
                    <summary>{group}</summary>
                    {results.filter(i => i.group === group).map(item => (
                        <button key={item.id} type="button" disabled={!!item.disabled} data-logic-item={item.id}
                            title={item.disabled ?? item.description} draggable={!popup && !item.disabled}
                            onDragStart={e => {e.dataTransfer.setData(LOGIC_MIME, item.id); e.dataTransfer.effectAllowed = "copy";}}
                            onClick={() => onPick(item)}>
                            <span style={{color: logicColor(item.kind)}}><LogicIcon name={item.disabled ? item.kind : nodeIcon(item.create("icon"))}/></span>
                            {item.title}
                            <LogicIcon name="plus" size={13}/>
                        </button>
                    ))}
                </details>
            ))}
        </div>
    </>;
}
