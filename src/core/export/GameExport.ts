/**
 * @module GameExport
 * @description Validates portable 2D game documents and embeds their bounded level graph alongside the standalone player.
 */
import { playerBranding } from "./PlayerBranding";
import type { GameBranding } from "./ExportPresets";
import { playerStyles } from "./PlayerStyles";
import { deserializeDocument } from "../document/Serializer";
import { playerEntityId } from "../document/Entity";
import { worldFrom, runtimeExclusions } from "../runtime/World";

export interface GameLevel { content: string; links: Record<string, string>; }
export interface GamePackage {
    entry: string;
    levels: Record<string, GameLevel>;
    /** Previous package-content hashes this build may adopt. Absent means none. Export copies the entry document's list. */
    saveMigrations?: { fromGameId: string; versions: readonly number[] }[];
}

function runtimeLevelPayload(content: string) {
    const raw = JSON.parse(content);
    if (raw.document.prefabs !== undefined || raw.document.assets3d !== undefined) {
        delete raw.document.assets3d;
        delete raw.document.prefabs;
        // Progress slots hash the shipped text. Keep the editor's two-space formatting
        // or the image embedder's compact formatting when adding/removing a library.
        const indent = content.startsWith("{\n  \"version\": ") ? 2 : undefined;
        content = JSON.stringify(raw, null, indent);
    }
    return { raw, content };
}

/** Recreate a previously checked level from the current source bytes without retaining its artwork on disk. */
export function gameLevelContent(content: string): string {
    return runtimeLevelPayload(content).content;
}

/** A placed prefab already exists as ordinary live nodes. Unplaced templates have no runtime dependencies. */
export function prepareGameLevel(content: string): { content: string; targets: string[] } {
    if (content.length > 32 * 1024 * 1024) throw new Error("A game level exceeds 32MB.");
    const doc = deserializeDocument(content);
    if ([...doc.nodes.values()].some(n => n.spatial3d)) throw new Error("Standalone HTML currently supports 2D games only.");
    const player = playerEntityId(doc.nodes.values());
    if (!player || !worldFrom(doc).bodies.has(player)) throw new Error("Mark one supported dynamic entity as Player before exporting.");
    const exclusions = runtimeExclusions(doc);
    if (exclusions.length) throw new Error(`Unsupported runtime geometry: ${exclusions[0].why}`);
    const inspect = (value: unknown): void => {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
            if (key === "src" && typeof child === "string" && !child.startsWith("data:image/")) {
                throw new Error("Embed image assets before exporting an offline game.");
            }
            inspect(child);
        }
    };
    const prepared = runtimeLevelPayload(content);
    inspect(prepared.raw);
    const targets = [...new Set([...doc.nodes.values()].flatMap(n => n.entity?.transitionTo ? [n.entity.transitionTo] : []))];
    return { content: prepared.content, targets };
}

export function gameDocumentTargets(content: string): string[] {
    return prepareGameLevel(content).targets;
}

export function gameHtml(game: GamePackage, playerBundleBase64: string, branding?: GameBranding): string {
    if (!game.levels[game.entry] || Object.keys(game.levels).length > 32) throw new Error("Invalid game level graph.");
    const levels: GamePackage["levels"] = Object.create(null);
    for (const [id, level] of Object.entries(game.levels)) {
        const { content, targets } = prepareGameLevel(level.content);
        levels[id] = { ...level, content };
        for (const target of targets) {
            if (!game.levels[level.links[target]]) throw new Error(`Unpackaged level transition: ${target}`);
        }
    }
    const json = JSON.stringify({ ...game, levels }).replace(/</g, "\\u003c");
    if (json.length > 64 * 1024 * 1024) throw new Error("Standalone game exceeds the 64MB package limit.");
    if (!/^[A-Za-z0-9+/]+=*$/.test(playerBundleBase64)) throw new Error("Invalid player bundle.");
    const brand = playerBranding("2d", branding);
    return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data:; connect-src 'none'">
${brand.head}<style>${playerStyles}</style>
<header>${brand.label}<button id="start">Start / Restart</button><button id="respawn">Respawn</button><button id="checkpoint">Set checkpoint</button><button id="save-progress">Save progress</button><button id="load-progress">Load progress</button><button id="input-settings" type="button" aria-expanded="false" aria-controls="input-settings-panel">Controls</button><span id="progress-note" role="status"></span><span id="status">Ready</span></header><div id="input-settings-panel" hidden></div><p id="input-summary">Arrow keys / A,D to move; Space to jump; Shift to run; F to interact.</p><div id="viewport" class="cf-play-area"><canvas id="game" aria-label="2D game viewport"></canvas><div id="touch-layer"></div></div>
<script type="application/json" id="project">${json}</script><script src="data:text/javascript;base64,${playerBundleBase64}"></script></html>`;
}
