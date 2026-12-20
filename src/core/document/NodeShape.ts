/**
 * @module NodeShape
 * @description Shared structural checks for nodes in the live scene and in prefab templates.
 */

import { Node, isNodeType } from "./Node";

/** Structural check for a persisted node — guards against malformed input. */
export function isPlainObject(v: any): boolean {
    return !!v && typeof v === "object" && !Array.isArray(v);
}
function isOptionalString(v: any): boolean {
    return v === undefined || typeof v === "string";
}

export function isValidNode(n: any): n is Node {
    return !!n && typeof n === "object" &&
        typeof n.id === "string" &&
        // Membership, not just "is a string": an unknown type would render as a
        // fallback box and silently misrepresent the document.
        isNodeType(n.type) &&
        Array.isArray(n.children) && n.children.every((c: any) => typeof c === "string") &&
        (n.parent === undefined || n.parent === null || typeof n.parent === "string") &&
        isPlainObject(n.geometry) &&
        typeof n.geometry.x === "number" && typeof n.geometry.y === "number" &&
        typeof n.geometry.width === "number" && typeof n.geometry.height === "number" &&
        isPlainObject(n.style) &&
        // fill: a colour/token string OR a gradient object (schema 56) — the shallow gate, like
        // radius and the effects below. What makes an object a LEGAL gradient lives once in
        // `gradientError`, reached through `styleError` in Integrity; duplicating the stop rules
        // here is how the two would drift.
        (typeof n.style.fill === "string" || isPlainObject(n.style.fill)) &&
        typeof n.style.opacity === "number" &&
        isOptionalString(n.style.stroke) &&
        // radius/fontSize: number OR string (a "$token", schema 20) — the shallow gate; the
        // token-or-range semantic lives once in `styleError` (Integrity), like the effects.
        (n.style.radius === undefined || typeof n.style.radius === "number" || typeof n.style.radius === "string") &&
        (n.style.fontSize === undefined || typeof n.style.fontSize === "number" || typeof n.style.fontSize === "string") &&
        (n.style.strokeWidth === undefined || typeof n.style.strokeWidth === "number" || typeof n.style.strokeWidth === "string") &&
        // Shallow structural gate for the schema-18 effects; the semantic rules (finite, >=0)
        // live once in `styleError` (Integrity), like the transform gate.
        (n.style.blur === undefined || typeof n.style.blur === "number") &&
        // nineSlice (schema 57): the shallow gate, like the effects. Which node types may carry
        // one, and what makes four insets legal, lives once in `nineSliceError` (Integrity).
        (n.nineSlice === undefined || isPlainObject(n.nineSlice)) &&
        (n.style.shadow === undefined || (isPlainObject(n.style.shadow) &&
            typeof n.style.shadow.dx === "number" && typeof n.style.shadow.dy === "number" &&
            typeof n.style.shadow.blur === "number" && typeof n.style.shadow.color === "string")) &&
        isPlainObject(n.layout) &&
        (n.layout.container === undefined || isPlainObject(n.layout.container)) &&
        isOptionalString(n.text) && isOptionalString(n.src) && isOptionalString(n.name) &&
        // Shallow structural gate only (array of command objects); the semantic rules
        // (first M, finite coords, command cap) live once in `pathError` (Integrity).
        (n.path === undefined || (Array.isArray(n.path) && n.path.every((c: any) => c !== null && typeof c === "object" && !Array.isArray(c)))) &&
        // Shallow gate for the M6 instance reference; the semantic rule (only an instance may
        // carry it, non-empty) lives once in `componentError` (Integrity), like the effects.
        isOptionalString(n.componentId) &&
        // Shallow gate for the schema-33 boolean operation; the semantic rule (only a
        // `core.boolean`, and one of the four names) lives once in `booleanOpError`.
        isOptionalString(n.booleanOp) &&
        // Shallow gate for the schema-35 interactions array; the semantic rules live once in
        // `interactionsError`, like the path commands and the boolean op.
        (n.interactions === undefined || Array.isArray(n.interactions)) &&
        // Shallow gate for the schema-22 overrides map; the semantic rules live once in
        // `overridesError` (Integrity), like the effects and the path commands.
        (n.overrides === undefined || isPlainObject(n.overrides)) &&
        // Shallow gates for the schema-27 variant maps; the semantic rules live once in
        // `variantError` / `variantSelectionError` (Integrity).
        (n.variant === undefined || isPlainObject(n.variant)) &&
        (n.variants === undefined || isPlainObject(n.variants)) &&
        // Shallow gates for the schema-29 slot fields; semantics live in `slotError` /
        // `slotContentError` (Integrity).
        isOptionalString(n.slot) &&
        // Layer flags (schema 31) — plain booleans, so the shallow gate IS the whole rule.
        (n.hidden === undefined || typeof n.hidden === "boolean") &&
        (n.locked === undefined || typeof n.locked === "boolean") &&
        (n.slotContent === undefined || isPlainObject(n.slotContent)) &&
        (n.states === undefined || isPlainObject(n.states)) &&
        (n.entity === undefined || isPlainObject(n.entity)) &&
        (n.spatial3d === undefined || isPlainObject(n.spatial3d)) &&
        (n.transform === undefined || (isPlainObject(n.transform) &&
            (n.transform.rotation === undefined || typeof n.transform.rotation === "number") &&
            (n.transform.scaleX === undefined || typeof n.transform.scaleX === "number") &&
            (n.transform.scaleY === undefined || typeof n.transform.scaleY === "number") &&
            (n.transform.origin === undefined || (isPlainObject(n.transform.origin) &&
                typeof n.transform.origin.x === "number" && typeof n.transform.origin.y === "number"))));
}
