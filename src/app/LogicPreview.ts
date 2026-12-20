/** @module LogicPreview @description Local visual-script trials using the game's behavior scheduler and a virtual clock. */
import { playerEventIssue } from "./LogicModel";
import { resolveBehavior } from "../core/document/BehaviorAssets";
import type { BehaviorNode } from "../core/document/BehaviorGraph";
import type { ReadonlyDocument } from "../core/document/Document";
import type { GameplayDataState } from "../core/runtime/GameplayDataState";
import { BehaviorState, BehaviorTrace, emptyBehaviorState, tickBehaviors } from "../core/runtime/BehaviorRuntime";

type Entry = Extract<BehaviorNode, { kind: "event" }>;
const PREVIEW_STEPS = 512;

export interface LogicPreviewResult {
    message: string;
    error?: string;
    nodeIds: string[];
    trace: BehaviorTrace[];
    tallies: ReadonlyMap<string, number>;
    time: number;
    runs: number;
    /** Only the counters and typed values survive another trigger on the same graph. */
    data?: GameplayDataState;
    source: string;
}

/**
 * Simulate one event on an isolated actor, including all matching entries and self-signals.
 * The other actor is a player within reach. Hidden templates are tested as placed instances.
 * Waits advance the virtual clock. World effects are reported as requests, without physics,
 * other actors' graphs, ordinary entity rules, progress writes or changes to the project.
 */
export function runLogicPreview(doc: ReadonlyDocument, owner: string, event: Entry,
    previous?: LogicPreviewResult, profile: "2d" | "3d" = doc.nodes.get(owner)?.spatial3d ? "3d" : "2d"): LogicPreviewResult {
    const subject = doc.nodes.get(owner);
    const graph = resolveBehavior(doc, subject?.entity);
    const source = JSON.stringify([owner, subject?.entity?.player, profile, graph, doc.gameplayVariables, doc.behaviorFunctions]);
    const prior = previous?.source === source && !previous.error ? previous : undefined;
    const tallies = new Map(prior?.tallies);
    const trace: BehaviorTrace[] = [];
    const nodeIds: string[] = [];
    let time = 0;
    let state: BehaviorState = emptyBehaviorState();
    state.debug.enabled = true;
    state.data = prior?.data;
    const finish = (message: string, error?: string): LogicPreviewResult => ({
        source, runs: (prior?.runs ?? 0) + 1, trace, nodeIds, tallies, time, message, error, data: state.data
    });
    const fail = (message: string) => finish(message, message);
    if (!subject || !graph) return fail("Select an actor with a graph.");
    if (!graph.enabled) return fail("Enable the graph to test it.");
    const entry = graph.nodes.find(n => n.id === event.id);
    if (entry?.kind !== "event") return fail("Choose an event on this graph.");

    const issue = subject.entity?.player && playerEventIssue(entry);
    if (issue) return fail(issue);

    const player = owner + "#preview";
    const actor = { ...subject, parent: null, children: [], hidden: false };
    const nodes = new Map<string, typeof actor>([[player, { ...actor, id: player, entity: { player: true } }]]);
    // Despawn handlers are supplied as retired graphs and cannot run ordinary updates.
    const retired = entry.event === "despawn";
    if (!retired) nodes.set(owner, actor);
    const scene = { ...doc, nodes, rootNodeUuids: [...nodes.keys()] };
    const other = ["start", "spawn", "despawn", "update"].includes(entry.event) ? null : player;
    const effects = new Map<string, string>();
    // Single-instruction mode keeps the complete ordered path even when the debugger's
    // rolling trace would discard the beginning of a long loop.
    for (let step = 0; step < PREVIEW_STEPS; step++) {
        const result = tickBehaviors({
            doc: scene, time, state, profile, tallies, mode: "step", controlled: player,
            position: () => ({ x: 0, y: 0, z: 0 }),
            events: step === 0 && !retired ? [{ owner, other, event: entry.event, name: entry.name }] : [],
            lifecycle: step === 0 && retired ? { spawned: [], retired: new Map([[owner, graph]]) } : undefined
        });
        if (!result.state) return fail("No matching event.");
        state = result.state;
        for (const point of state.debug.trace) {
            trace.push(point);
            const node = graph.nodes.find(n => n.id === point.node);
            if (point.owner !== owner || !node) continue; // Function frames appear only in the trace.
            nodeIds.push(node.id);
            if (node.kind === "assign") {
                const table = node.scope === "game" ? state.data?.game : state.data?.entities.get(owner);
                const label = node.scope + "." + node.variable;
                const value = JSON.stringify(table?.get(node.variable));
                if (value) effects.set(label, label + " = " + (value.length > 64 ? value.slice(0, 63) + "…" : value));
            }
        }
        state.debug.trace = [];
        if (state.errors.length) return fail(state.errors[0]);
        for (const { rule } of result.requests) {
            const action = rule.action;
            switch (action.kind) {
                case "score": {
                    if (profile === "3d" && !tallies.has(action.key) && tallies.size >= 256) break;
                    const value = Math.min(1e9, (tallies.get(action.key) ?? 0) + 1);
                    tallies.set(action.key, value);
                    effects.set("score/" + action.key, action.key + " = " + value);
                    break;
                }
                case "checkpoint": effects.set("checkpoint", "Checkpoint"); break;
                case "spawn": effects.set("spawn", "Spawn " + action.templateId); break;
                case "despawn": effects.set("despawn", "Despawn " + rule.target); break;
                case "velocity": effects.set("velocity", "Velocity (" + action.x + ", " + action.y + ")"); break;
                case "win": case "lose":
                    if (!effects.has("end")) effects.set("end", action.kind === "win" ? "Win" : "Lose");
                    break;
            }
        }
        // Finish commands due now, but a won or lost game will never resume a later delay.
        const next = Math.min(...state.jobs.map(job => job.due));
        if (!state.jobs.length || (effects.has("end") && next > time)) {
            if (!trace.length) return fail("No matching event.");
            if (trace.every(point => point.detail === "event")) return finish("Connect an action to this event.");
            return finish([...effects.values()].join(" · ") || "Path complete");
        }
        time = Math.max(time, next);
    }
    return fail(`Preview stopped at ${PREVIEW_STEPS} steps. Try a smaller repeat count.`);
}
