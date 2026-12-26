/** @module LogicModel @description Catalog, examples and immutable edits for the visual behavior editor. */
import { BehaviorGraph, BehaviorNode, starterBehaviorGraph } from "../core/document/BehaviorGraph";
import { BehaviorEventKind, isLifecycleEvent } from "../core/document/BehaviorEvents";
import type { BehaviorFunction } from "../core/document/BehaviorFunctions";
import type { GameplaySource, GameplayVariable } from "../core/document/GameplayData";
import { defaultFunctionCall } from "./FunctionCallEditor";

export type LogicPort = "next" | "onTrue" | "onFalse" | "body";
export interface LogicItem {
    id: string;
    title: string;
    description: string;
    group: string;
    kind: BehaviorNode["kind"];
    disabled?: string;
    create: (id: string) => BehaviorNode;
}

export function logicPorts(node: BehaviorNode): { key: LogicPort; label: string; target: string | null }[] {
    if (node.kind === "branch" || node.kind === "compare") return [
        { key: "onTrue", label: "True", target: node.onTrue },
        { key: "onFalse", label: "False", target: node.onFalse }
    ];
    if (node.kind === "repeat") return [
        { key: "body", label: "Body", target: node.body },
        { key: "next", label: "Done", target: node.next }
    ];
    return [{ key: "next", label: "Next", target: node.next }];
}

/** Contact and interaction events involve two distinct actors during Play. */
export function playerEventIssue(node: BehaviorNode): string | undefined {
    if (node.kind !== "event") return;
    if (node.event === "interact") return "The player cannot interact with itself. Choose a nearby object such as a lever for On interact.";
    if (node.other === "player" && ["enter", "leave", "contact", "separate"].includes(node.event)) {
        return "The player cannot touch itself. Choose a different object or set Other to Any.";
    }
}

const events: Record<BehaviorEventKind, [string, string]> = {
    start: ["On start", "When the level starts."],
    interact: ["On interact", "When the player interacts nearby."],
    enter: ["On enter", "When an actor enters this area."],
    leave: ["On leave", "When an actor leaves this area."],
    contact: ["On contact", "When a collision begins."],
    separate: ["On separate", "When a collision ends."],
    spawn: ["On spawn", "When a new copy of this actor appears."],
    despawn: ["On despawn", "When this actor leaves play."],
    update: ["On update", "Run each simulation step unless the previous run is still active."],
    custom: ["On custom event", "When this actor receives a named signal."]
};

const actions = {
    score: ["Add score", "Increase a named counter by one."],
    checkpoint: ["Set checkpoint", "Remember the player's current position for respawn."],
    spawn: ["Spawn actor", "Copy a node and its children at the target. Prepare a hidden template in the Library."],
    despawn: ["Despawn actor", "Remove the target from play."],
    velocity: ["Set velocity", "Change the target's horizontal and vertical speed."],
    win: ["Win game", "End the run in victory."],
    lose: ["Lose game", "End the run in defeat."]
};

export function logicTitle(node: BehaviorNode): string {
    switch (node.kind) {
        case "event": return events[node.event][0];
        case "action": return actions[node.action.kind][0];
        case "branch": return node.condition.kind === "player" ? "Is player?" : "Check counter";
        case "compare": return "Compare values";
        case "assign": return "Set variable";
        case "emit": return "Send event";
        case "delay": return "Delay";
        case "repeat": return "Repeat";
        case "call": return "Call function";
    }
}

function sourceLabel(source: GameplaySource): string {
    if (source.kind === "literal") return JSON.stringify(source.value);
    if (source.kind === "variable") return source.scope + "." + source.id;
    return source.id;
}

const compareSigns = { equal: "=", notEqual: "≠", less: "<", lessEqual: "≤", greater: ">", greaterEqual: "≥" };
const assignSigns = { set: "=", add: "+=", subtract: "−=", multiply: "×=", divide: "÷=" };

export function logicSummary(node: BehaviorNode): string {
    switch (node.kind) {
        case "event": {
            if (node.event === "custom") return node.name ?? "signal";
            if (node.event === "start") return "Once per level";
            if (node.event === "update") return "Each step";
            if (isLifecycleEvent(node.event)) return "This actor";
            const actor = node.other === "player" ? "Player" : "Any actor";
            return node.range !== undefined ? `${actor} · range ${node.range}` : actor;
        }
        case "action": {
            const target = node.target === "self" ? "Self" : "Other actor";
            switch (node.action.kind) {
                case "score": return `${node.action.key} + 1`;
                case "spawn": return `${node.action.templateId} at ${target}`;
                case "velocity": return `${target} · ${node.action.x}, ${node.action.y}`;
                case "despawn": return target;
                case "checkpoint": return "Player position";
                case "win": return "Victory";
                case "lose": return "Defeat";
            }
        }
        case "branch": return node.condition.kind === "player" ? "Other actor" : `${node.condition.key} ≥ ${node.condition.atLeast}`;
        case "compare": return `${sourceLabel(node.left)} ${compareSigns[node.operator]} ${sourceLabel(node.right)}`;
        case "assign": return `${node.scope}.${node.variable} ${assignSigns[node.operation]} ${sourceLabel(node.value)}`;
        case "emit": return `${node.name} → ${node.target}`;
        case "delay": return `${node.seconds} s`;
        case "repeat": return `${node.count} ${node.count === 1 ? "time" : "times"}`;
        case "call": return node.functionId;
    }
}

/** The library and the canvas use the same captions for each kind of node. */
export function logicCatalog(variables: readonly GameplayVariable[] = [], functions: readonly BehaviorFunction[] = []): LogicItem[] {
    const items: LogicItem[] = [];
    function item(id: string, group: string, description: string, create: LogicItem["create"]) {
        const example = create("sample");
        items.push({ id, group, title: logicTitle(example), kind: example.kind, description, create });
    }
    for (const event of Object.keys(events) as BehaviorEventKind[]) {
        item("event-" + event, "Events", events[event][1], id => ({
            id, kind: "event", event, next: null,
            other: event === "start" || isLifecycleEvent(event) ? "any" : "player",
            ...(event === "custom" ? { name: "signal" } : {})
        }));
    }
    item("branch", "Flow", "Branch on whether the other actor is the player.", id =>
        ({ id, kind: "branch", condition: { kind: "player" }, onTrue: null, onFalse: null }));
    item("branch-counter", "Flow", "Branch when a score reaches a threshold.", id =>
        ({ id, kind: "branch", condition: { kind: "counter", key: "uses", atLeast: 3 }, onTrue: null, onFalse: null }));
    item("delay", "Flow", "Wait for a number of seconds in game time.", id =>
        ({ id, kind: "delay", seconds: 1, next: null }));
    item("repeat", "Flow", "Run a loop body a fixed number of times, then continue.", id =>
        ({ id, kind: "repeat", count: 3, body: null, next: null }));
    item("emit", "Flow", "Send a named custom event to this actor or the other actor.", id =>
        ({ id, kind: "emit", name: "signal", target: "self", next: null }));
    for (const kind of Object.keys(actions) as (keyof typeof actions)[]) {
        item("action-" + kind, "Actions", actions[kind][1], id => ({
            id, kind: "action", target: "self", next: null,
            action: kind === "score" ? { kind, key: "uses" }
                : kind === "spawn" ? { kind, templateId: "template" }
                : kind === "velocity" ? { kind, x: 0, y: 0 } : { kind }
        }));
    }
    const variable = variables[0];
    const missingVariable = "Declare a gameplay variable first.";
    const definition = functions.find(fn => defaultFunctionCall("sample", fn, variables));
    items.push({
        id: "assign", group: "Data", kind: "assign", title: "Set variable",
        description: "Assign a value or change a number with arithmetic.",
        disabled: variable ? undefined : missingVariable,
        create(id) {
            if (!variable) throw new Error(missingVariable);
            return { id, kind: "assign", scope: variable.scope, variable: variable.id,
                value: { kind: "literal", value: variable.initial }, operation: "set", next: null };
        }
    });
    item("compare", "Data", "Branch by comparing two values or variables.", id =>
        ({ id, kind: "compare", left: { kind: "literal", value: 0 }, right: { kind: "literal", value: 0 },
            operator: "equal", onTrue: null, onFalse: null }));
    const missingFunction = functions.length ? "Declare matching variables for the function outputs." : "Create a function first.";
    items.push({
        id: "call", group: "Functions", kind: "call", title: "Call function", description: "Run a reusable function.",
        disabled: definition ? undefined : missingFunction,
        create(id) {
            const call = definition && defaultFunctionCall(id, definition, variables);
            if (!call) throw new Error(missingFunction);
            return call;
        }
    });
    return items;
}

/** Keep newer graph versions when a user deletes the last node requiring that version. */
export function logicVersion(graph: BehaviorGraph): BehaviorGraph["version"] {
    let version = graph.version;
    for (const node of graph.nodes) {
        if (node.kind === "call") return 5;
        if (node.kind === "assign" || node.kind === "compare") {
            if (version < 4) version = 4;
        } else if (node.kind === "emit" || (node.kind === "event" && isLifecycleEvent(node.event))) {
            if (version < 3) version = 3;
        } else if ((node.kind === "repeat" || node.kind === "delay") && version < 2) version = 2;
    }
    return version;
}

/** Return a candidate for the same graph and binding validation as property edits. */
export function connectLogic(graph: BehaviorGraph, sourceId: string, port: LogicPort, targetId: string | null): BehaviorGraph {
    const source = graph.nodes.find(node => node.id === sourceId);
    const output = source && logicPorts(source).find(p => p.key === port);
    if (!output || output.target === targetId) return graph;
    return { ...graph, nodes: graph.nodes.map(node => node.id === sourceId ? { ...node, [port]: targetId } : node) };
}

export function removeLogicNode(graph: BehaviorGraph, id: string): BehaviorGraph {
    return removeLogicNodes(graph, new Set([id]));
}

export function removeLogicNodes(graph: BehaviorGraph, ids: ReadonlySet<string>): BehaviorGraph {
    if (!graph.nodes.some(node => ids.has(node.id))) return graph;
    const nodes = graph.nodes.filter(node => !ids.has(node.id)).map(node => {
        for (const port of logicPorts(node)) {
            if (port.target && ids.has(port.target)) node = { ...node, [port.key]: null };
        }
        return node;
    });
    return { ...graph, nodes };
}

function newId(kind: BehaviorNode["kind"], used: Set<string>): string {
    let index = 1;
    while (used.has(kind + index)) index++;
    const id = kind + index;
    used.add(id);
    return id;
}

/** Only execution pins can reference copied nodes. Keep asset, function and variable IDs intact. */
export function pasteLogicNodes(graph: BehaviorGraph, source: readonly BehaviorNode[]) {
    const used = new Set(graph.nodes.map(n => n.id));
    const ids = new Map(source.map(node => [node.id, newId(node.kind, used)]));
    const detached = JSON.parse(JSON.stringify(source)) as BehaviorNode[];
    const copies = detached.map(node => {
        let copy = { ...node, id: ids.get(node.id)! };
        for (const { key, target } of logicPorts(node)) {
            copy = { ...copy, [key]: target ? ids.get(target) ?? null : null };
        }
        return copy;
    });
    const next = { ...graph, nodes: [...graph.nodes, ...copies] };
    return { graph: { ...next, version: logicVersion(next) }, ids };
}

export function addLogicNode(graph: BehaviorGraph, item: LogicItem, from?: { id: string; port: LogicPort }): { graph: BehaviorGraph; id: string } {
    const id = newId(item.kind, new Set(graph.nodes.map(n => n.id)));
    let node = item.create(id);
    let candidate = graph;
    if (from && node.kind !== "event") {
        const source = graph.nodes.find(n => n.id === from.id);
        const output = source && logicPorts(source).find(p => p.key === from.port);
        // Inserting a node on an occupied output preserves the path beyond it.
        if (output?.target) node = node.kind === "branch" || node.kind === "compare"
            ? { ...node, onTrue: output.target } : { ...node, next: output.target };
        candidate = connectLogic(graph, from.id, from.port, id);
    }
    candidate = { ...candidate, nodes: [...candidate.nodes, node] };
    return { graph: { ...candidate, version: logicVersion(candidate) }, id };
}

export const logicPresets: { id: string; title: string; description: string; create: () => BehaviorGraph }[] = [
    {
        id: "interact", title: "Three interactions", description: "Set a checkpoint on the first two uses. Win on the third.",
        create: starterBehaviorGraph
    },
    {
        id: "pickup", title: "Collectible", description: "Add a point when the player enters, then remove this actor.",
        create: () => ({ version: 1, enabled: true, nodes: [
            { id: "enter", kind: "event", event: "enter", other: "player", next: "score" },
            { id: "score", kind: "action", target: "self", action: { kind: "score", key: "points" }, next: "remove" },
            { id: "remove", kind: "action", target: "self", action: { kind: "despawn" }, next: null }
        ] })
    },
    {
        id: "checkpoint", title: "Checkpoint", description: "Remember the player's position when they enter this area.",
        create: () => ({ version: 1, enabled: true, nodes: [
            { id: "enter", kind: "event", event: "enter", other: "player", next: "checkpoint" },
            { id: "checkpoint", kind: "action", target: "self", action: { kind: "checkpoint" }, next: null }
        ] })
    },
    {
        id: "timer", title: "Timed win", description: "Wait three seconds after the level starts, then win.",
        create: () => ({ version: 2, enabled: true, nodes: [
            { id: "start", kind: "event", event: "start", other: "any", next: "delay" },
            { id: "delay", kind: "delay", seconds: 3, next: "win" },
            { id: "win", kind: "action", target: "self", action: { kind: "win" }, next: null }
        ] })
    }
];
