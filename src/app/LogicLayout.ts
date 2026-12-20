/** @module LogicLayout @description Node placement, viewport transforms and pin paths for the visual scripting canvas. */
import { BehaviorGraph, behaviorLinks } from "../core/document/BehaviorGraph";

export type LogicPoint = { x: number; y: number };
/** Screen coordinates equal the graph coordinates times zoom, plus this offset. */
export type LogicView = LogicPoint & { zoom: number };
export const NODE_WIDTH = 188;
export const NODE_HEIGHT = 104;
export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 2;
const COLUMN = NODE_WIDTH + 44;
const ROW = NODE_HEIGHT + 40;

interface Vertex {
    id: string;
    parents: Vertex[];
    children: Vertex[];
    column: number;
    y: number;
}

// Align a column to its neighbours, preserving the order of the output pins.
// When several nodes want the same height, centre the whole stack on that
// height. Subtracting each row offset turns minimum spacing into simple order.
function align(column: Vertex[], side: "parents" | "children"): void {
    const groups: { offset: number; count: number }[] = [];
    column.forEach((node, i) => {
        const others = node[side];
        const target = others.length ? others.reduce((sum, v) => sum + v.y, 0) / others.length : node.y;
        const group = { offset: target - i * ROW, count: 1 };
        while (groups.length && groups[groups.length - 1].offset > group.offset) {
            const prior = groups.pop()!;
            group.offset = (prior.offset * prior.count + group.offset * group.count) / (prior.count + group.count);
            group.count += prior.count;
        }
        groups.push(group);
    });
    let i = 0;
    for (const group of groups) {
        for (let j = 0; j < group.count; j++, i++) column[i].y = group.offset + i * ROW;
    }
}

/** Arrange left to right, including disconnected paths and unfinished nodes. */
export function layoutLogic(graph: BehaviorGraph): Map<string, LogicPoint> {
    const vertices = new Map<string, Vertex>();
    for (const { id } of graph.nodes) vertices.set(id, { id, parents: [], children: [], column: 0, y: 0 });
    for (const node of graph.nodes) {
        const source = vertices.get(node.id)!;
        for (const id of new Set(behaviorLinks(node))) {
            const target = id && vertices.get(id);
            if (!target) continue;
            source.children.push(target);
            target.parents.push(source);
        }
    }

    // Visit true before false and repeat body before continuation. A join is
    // placed after its longest incoming path, even if we saw a shortcut first.
    const seen = new Set<Vertex>(), postorder: Vertex[] = [];
    function visit(node: Vertex) {
        if (seen.has(node)) return;
        seen.add(node);
        for (const child of node.children) visit(child);
        postorder.push(node);
    }
    for (const node of graph.nodes) {
        const v = vertices.get(node.id)!;
        if (node.kind === "event" && v.children.length) visit(v);
    }
    for (const v of vertices.values()) if (!v.parents.length && v.children.length) visit(v);
    for (const v of postorder.reverse()) {
        for (const child of v.children) child.column = Math.max(child.column, v.column + 1);
    }
    const columns: Vertex[][] = [];
    for (const v of seen) {
        const column = columns[v.column] ??= [];
        v.y = column.length * ROW;
        column.push(v);
    }
    for (const column of columns) align(column, "parents");
    for (let i = columns.length - 1; i >= 0; i--) align(columns[i], "children");

    const result = new Map<string, LogicPoint>();
    const top = Math.min(0, ...Array.from(seen, v => v.y));
    let bottom = 0;
    for (const v of seen) {
        const y = Math.round(v.y - top);
        result.set(v.id, { x: v.column * COLUMN, y });
        bottom = Math.max(bottom, y + ROW);
    }
    // Keep loose nodes together below the live paths, including on an empty board.
    const across = Math.ceil(Math.sqrt(vertices.size - seen.size));
    let i = 0;
    for (const v of vertices.values()) {
        if (seen.has(v)) continue;
        result.set(v.id, { x: i % across * COLUMN, y: bottom + Math.floor(i / across) * ROW });
        i++;
    }
    return result;
}

export function fitLogic(positions: ReadonlyMap<string, LogicPoint>, width: number, height: number): LogicView {
    if (!positions.size || !(width > 0 && height > 0)) return { x: 0, y: 0, zoom: 1 };
    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
    for (const { x, y } of positions.values()) {
        left = Math.min(left, x);
        top = Math.min(top, y);
        right = Math.max(right, x + NODE_WIDTH);
        bottom = Math.max(bottom, y + NODE_HEIGHT);
    }
    const pad = Math.min(36, width / 5, height / 5);
    const zoom = Math.max(MIN_ZOOM, Math.min(1.12, (width - 2 * pad) / (right - left), (height - 2 * pad) / (bottom - top)));
    return { x: (width - (left + right) * zoom) / 2, y: (height - (top + bottom) * zoom) / 2, zoom };
}

/** Set an absolute zoom while keeping the point under the cursor fixed. */
export function zoomLogic(view: LogicView, at: LogicPoint, zoom: number): LogicView {
    const next = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, zoom));
    const ratio = next / view.zoom;
    return { x: at.x - (at.x - view.x) * ratio, y: at.y - (at.y - view.y) * ratio, zoom: next };
}

/** Horizontal tangents keep the wire aligned with the output and input pins. */
export function logicWire(start: LogicPoint, end: LogicPoint): string {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    if (dx < 0) {
        // A backwards wire turns in the gutter between rows. Nodes on the
        // same row need a detour above both cards to keep the wire visible.
        const y = Math.abs(dy) < NODE_HEIGHT ? Math.min(start.y, end.y) - NODE_HEIGHT - 16 : (start.y + end.y) / 2;
        return `M ${start.x} ${start.y} C ${start.x + 48} ${start.y} ${start.x + 48} ${y} ${start.x} ${y}` +
            ` H ${end.x} C ${end.x - 48} ${y} ${end.x - 48} ${end.y} ${end.x} ${end.y}`;
    }
    const reach = Math.max(20, Math.min(160, Math.abs(dx) / 2 + Math.abs(dy) / 6));
    return `M ${start.x} ${start.y} C ${start.x + reach} ${start.y} ${end.x - reach} ${end.y} ${end.x} ${end.y}`;
}

/** The nearest free point lies at the request or on one or two clearance boundaries. */
export function freeLogicPosition(positions: ReadonlyMap<string, LogicPoint>, desired: LogicPoint,
    width = NODE_WIDTH, height = NODE_HEIGHT): LogicPoint {
    const points = [...positions.values()];
    const xs = [desired.x], ys = [desired.y];
    const left = width + 16, right = NODE_WIDTH + 16, above = height + 16, below = NODE_HEIGHT + 16;
    for (const p of points) {
        xs.push(p.x - left, p.x + right);
        ys.push(p.y + below, p.y - above);
    }
    let best = desired, distance = Infinity;
    for (const x of xs) for (const y of ys) {
        const d = (x - desired.x) ** 2 + (y - desired.y) ** 2;
        if (d >= distance || points.some(p => x > p.x - left && x < p.x + right && y > p.y - above && y < p.y + below)) continue;
        if (!d) return desired;
        best = { x, y };
        distance = d;
    }
    return best;
}

/** Move the full selection as one rectangle so manual spacing and wire routes survive a paste. */
export function placeLogicGroup(positions: ReadonlyMap<string, LogicPoint>, group: ReadonlyMap<string, LogicPoint>) {
    const next = new Map(positions);
    if (!group.size) return next;
    const xs = Array.from(group.values(), p => p.x), ys = Array.from(group.values(), p => p.y);
    const x = Math.min(...xs), y = Math.min(...ys);
    const desired = positions.size ? {
        x: Math.min(...Array.from(positions.values(), p => p.x)),
        y: Math.min(...Array.from(positions.values(), p => p.y))
    } : {x:0,y:0};
    const at = freeLogicPosition(positions, desired, Math.max(...xs) - x + NODE_WIDTH, Math.max(...ys) - y + NODE_HEIGHT);
    for (const [id, point] of group) next.set(id, {x: at.x + (point.x - x), y: at.y + (point.y - y)});
    return next;
}
