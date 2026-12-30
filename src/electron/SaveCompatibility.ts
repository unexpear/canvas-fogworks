/**
 * @module SaveCompatibility
 * @description Read-only save checks against the exact player payload. Previous exports are data only and their scripts never run.
 */
import { readGameUpdate } from "../runtime/GameUpdate";
import { createHash } from "crypto";
import { playerEntityId } from "../core/document/Entity";
import { deserializeDocument } from "../core/document/Serializer";
import { gameLevelContent, prepareGameLevel, type GamePackage } from "../core/export/GameExport";
import { worldFrom } from "../core/runtime/World";
import { world3DFrom } from "../core/runtime/World3D";
import { campaignFromProgress, openCampaignLevel } from "../runtime/CampaignProgress";
import { createPackageReader, GAME_PACKAGE_LIMITS, type GamePackageManifest } from "../runtime/GamePackage";
import { PROGRESS_MAX_BYTES, restoreProgress2D, type PlayerProgress } from "../runtime/PlayerProgress";
import { PlayerSession3D } from "../runtime/PlayerSession3D";
import { adoptProgress, saveMigrationTable, SAVE_VERSION_LIMIT, type SaveBuildMigration } from "../runtime/SaveMigration";

/** Allows an HTML wrapper around a base64-encoded manifest. Individual records have smaller limits. */
export const SAVE_CHECK_LIMIT = 128 * 1024 * 1024;
export type SaveBuild =
    | { mode: "2d"; game: GamePackage }
    | { mode: "3d"; serialized: string; chunks?: readonly { id: string; bytes: Uint8Array }[] };
export interface SaveCheckResult {
    compatible: boolean;
    kind: "save" | "build";
    gameId: string;
    fromGameId: string;
    version?: number;
    messages: string[];
}

const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
const validId = (id: unknown): id is string => typeof id === "string" && /^[a-f0-9]{64}$/.test(id);
const owns = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);
const label = (text: string) => text.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 256);
const failure = (cause: unknown) => label(cause instanceof Error ? cause.message : String(cause));

/** 3D hashes the original UTF-8 bytes. The 2D player hashes JSON.stringify after parsing the shipped, stripped levels. */
export function gameBuildId(build: SaveBuild): string {
    if (build.mode === "3d") return hash(build.serialized);
    const levels: GamePackage["levels"] = Object.create(null);
    for (const [key, level] of Object.entries(build.game.levels)) {
        levels[key] = { ...level, content: gameLevelContent(level.content) };
    }
    return hash(JSON.stringify({ ...build.game, levels }));
}

interface PreviousBuild {
    kind: "build";
    mode: SaveBuild["mode"];
    fromGameId: string;
    /** Only provenance lacks level contents. */
    levels?: Map<string, string>;
}
type Source = PreviousBuild | { kind: "save"; fromGameId: string; version?: number; profile: unknown };

function previous2D(game: GamePackage): PreviousBuild {
    if (!game || typeof game.entry !== "string" || !game.levels || typeof game.levels !== "object"
        || Array.isArray(game.levels) || !owns(game.levels, game.entry) || Object.keys(game.levels).length > 32) {
        throw new Error("Invalid 2D game level graph.");
    }
    const levels = new Map<string, string>();
    for (const [id, level] of Object.entries(game.levels)) {
        if (!level || typeof level.content !== "string" || !level.links || typeof level.links !== "object"
            || Array.isArray(level.links)) throw new Error("Invalid 2D game level.");
        const { targets } = prepareGameLevel(level.content);
        if (targets.some(target => !owns(level.links, target) || typeof level.links[target] !== "string" || !owns(game.levels, level.links[target]))) {
            throw new Error("Missing linked 2D game level.");
        }
        levels.set(id, level.content);
    }
    // Keep the old payload exactly as its own player would have seen it.
    const fromGameId = hash(JSON.stringify(game));
    saveMigrationTable(game.saveMigrations, fromGameId);
    return { kind: "build", mode: "2d", fromGameId, levels };
}

function previous3D(text: string, manifest: GamePackageManifest): PreviousBuild {
    // Validate the manifest with no authority to follow a previous export's paths.
    createPackageReader(text, { async read() { throw new Error("Previous build streams are unavailable."); } });
    return { kind: "build", mode: "3d", fromGameId: hash(text),
        levels: new Map(manifest.levels.map(level => [level.id, level.content])) };
}

function parseJson(text: string) {
    try { return JSON.parse(text); }
    catch { throw new Error("Invalid JSON. Select a player save or a previous game export."); }
}

function previousHtml(html: string): PreviousBuild {
    const project = '<script type="application/json" id="project">';
    const data = '<script id="game-data" type="application/octet-stream" data-sha256="';
    const marker = html.includes(project) ? project : data;
    const start = html.indexOf(marker), offset = start + marker.length;
    const end = html.indexOf("</script>", offset);
    if (start < 0 || end < 0 || html.indexOf(marker, offset) !== -1 || (marker === project && html.includes(data))) {
        throw new Error("Expected one embedded Fogworks game in the previous HTML export.");
    }
    if (marker === project) {
        if (end - offset > 64 * 1024 * 1024) throw new Error("2D game exceeds the 64MB package limit.");
        return previous2D(parseJson(html.slice(offset, end)));
    }
    const digest = html.slice(offset, offset + 64);
    if (!validId(digest) || html.slice(offset + 64, offset + 66) !== '">' ||
        end - offset - 66 > 4 * Math.ceil(GAME_PACKAGE_LIMITS.jsonBytes / 3)) {
        throw new Error("Invalid embedded 3D package.");
    }
    const encoded = html.slice(offset + 66, end);
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded || hash(bytes) !== digest) throw new Error("Previous 3D package integrity check failed.");
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    return previous3D(text, parseJson(text));
}

function identify(text: string): Source {
    if (typeof text !== "string") throw new Error("Select a player save or a previous game export.");
    const bytes = Buffer.byteLength(text);
    if (bytes > SAVE_CHECK_LIMIT) throw new Error("Save check input exceeds 128MiB.");
    const start = text.trimStart();
    if (start.startsWith("<")) return previousHtml(text);
    if (bytes > GAME_PACKAGE_LIMITS.jsonBytes) throw new Error("Save check JSON exceeds 64MiB.");
    // Only exported packages need the larger JSON budget. The exporter writes the format first.
    if (bytes > PROGRESS_MAX_BYTES && !/^\{\s*"format"\s*:\s*"canvas-fogworks-game(?:-provenance)?"/.test(start.slice(0, 256))) {
        throw new Error("Player save exceeds 2MiB.");
    }
    const value = parseJson(text);
    if (value?.format === "canvas-fogworks-progress") {
        if (bytes > PROGRESS_MAX_BYTES) throw new Error("Player save exceeds 2MiB.");
        if (!validId(value.gameId)) throw new Error("Invalid player save build ID.");
        return { kind: "save", fromGameId: value.gameId, version: Number.isSafeInteger(value.version) ? value.version : undefined,
            profile: value.profile };
    }
    if (value?.format === "canvas-fogworks-game") return previous3D(text, value);
    if (value?.format === "canvas-fogworks-game-provenance") {
        if (value.version !== 1 || value.profile !== "spatial3d-v1" || value.packageFormat !== "canvas-fogworks-game" ||
            value.packageVersion !== 1 || value.authenticity !== "unsigned" || value.signature !== null ||
            value.publisher !== null || value.certificate !== null || !validId(value.manifestSha256)) {
            throw new Error("Invalid or unsupported game provenance.");
        }
        return { kind: "build", mode: "3d", fromGameId: value.manifestSha256 };
    }
    throw new Error("Select a Fogworks player save, exported game HTML, game.cfgame.json or game.provenance.json.");
}

function packageHost(build: Extract<SaveBuild, { mode: "3d" }>) {
    const streams = new Map((build.chunks ?? []).map(chunk => [chunk.id, chunk.bytes]));
    if (streams.size !== (build.chunks?.length ?? 0)) throw new Error("Duplicate package stream ID.");
    // The player reader checks length and digest for every dependency it requests.
    return createPackageReader(build.serialized, { async read(id: string) {
        const bytes = streams.get(id);
        if (!bytes) throw new Error(`Missing package stream ${id}.`);
        return new Uint8Array(bytes);
    } });
}

function checkPrevious(source: PreviousBuild, build: SaveBuild, gameId: string, migration?: SaveBuildMigration): SaveCheckResult {
    const messages: string[] = [];
    if (source.mode !== build.mode) messages.push(`Previous ${source.mode.toUpperCase()} game uses a different player profile.`);
    else {
        if (source.fromGameId !== gameId && !migration) messages.push("Add this previous build ID and the supported save versions to Save migrations.");
        if (source.levels) {
            const levels = build.mode === "3d"
                ? new Map((JSON.parse(build.serialized) as GamePackageManifest).levels.map(level => [level.id, level.content]))
                : new Map(Object.entries(build.game.levels).map(([key, level]) => [key, gameLevelContent(level.content)]));
            for (const [key, content] of source.levels) {
                const current = levels.get(key);
                if (!current) { messages.push(`Missing previously packaged level “${label(key)}”.`); continue; }
                const player = playerEntityId(deserializeDocument(content).nodes.values());
                if (!player) continue;
                const doc = deserializeDocument(current);
                const dynamic = build.mode === "3d" ? world3DFrom(doc).bodies.get(player)?.dynamic : worldFrom(doc).bodies.has(player);
                if (playerEntityId(doc.nodes.values()) !== player || !dynamic) {
                    messages.push(`Level “${label(key)}” needs the previous dynamic player “${label(player)}”.`);
                }
            }
        }
    }
    const compatible = !messages.length;
    if (compatible) messages.push(migration
        ? `Migration allows save versions ${migration.versions.join(", ")}.`
        : "Both exports have the same game ID.");
    messages.push(source.levels
        ? "Build check only. Test actual saves to verify spawns, gameplay state and visited levels."
        : "Unsigned provenance supplies only a claimed build ID. Test an actual save to verify restoration.");
    return { compatible, kind: "build", gameId, fromGameId: source.fromGameId, messages };
}

/** Never opens a save slot, starts simulation, or mutates the supplied export. */
export async function checkSaveCompatibility(build: SaveBuild, text: string): Promise<SaveCheckResult> {
    const source = identify(text), gameId = gameBuildId(build);
    const host = build.mode === "3d" ? packageHost(build) : undefined;
    const migrations = saveMigrationTable(build.mode === "2d" ? build.game.saveMigrations : host!.saveMigrations, gameId);
    const migration = migrations.find(item => item.fromGameId === source.fromGameId);
    if (source.kind === "build") return checkPrevious(source, build, gameId, migration);

    const { fromGameId, version } = source;
    const result: SaveCheckResult = { compatible: false, kind: "save", gameId, fromGameId, version, messages: [] };
    if (source.profile !== build.mode) {
        result.messages.push(`Save profile does not match the ${build.mode.toUpperCase()} player. Check the export mode.`);
        return result;
    }
    let progress: PlayerProgress;
    try { progress = adoptProgress(text, gameId, build.mode, migrations); }
    catch (cause) {
        result.messages.push(failure(cause));
        if (fromGameId !== gameId && version && version >= 1 && version <= SAVE_VERSION_LIMIT && !migration?.versions.includes(version)) {
            result.messages.push(`To accept this save, include version ${version} for its previous build ID in Save migrations.`);
        }
        return result;
    }

    const campaign = campaignFromProgress(progress);
    for (const saved of [progress, ...campaign.levels.values()]) {
        try {
            if (build.mode === "2d") {
                if (!owns(build.game.levels, saved.level)) throw new Error("Missing packaged level.");
                const doc = deserializeDocument(gameLevelContent(build.game.levels[saved.level].content));
                if (saved === progress) restoreProgress2D(doc, saved);
                else openCampaignLevel(doc, campaign, saved.level, "2d", gameId);
            } else {
                // Restore snapshots independently to exercise the same camera, dependency and world checks as the active level.
                const session = new PlayerSession3D(host!, host!.entryKey, gameId, migrations);
                try {
                    if (!await session.restoreProgress(saved === progress ? text : JSON.stringify(saved))) throw new Error("Restore cancelled.");
                } finally { session.stop(); }
            }
        } catch (cause) {
            const context = saved === progress ? "Active" : "Visited";
            result.messages.push(`${context} level “${label(saved.level)}” failed to restore. ${failure(cause)}`);
        }
    }
    result.compatible = result.messages.length === 0;
    if (result.compatible) {
        const visited = campaign.levels.size;
        result.messages.push(`Save v${version} restored${migration ? " through the declared migration" : ""} in memory. ` +
            `Checked active level “${label(progress.level)}” and ${visited} visited level${visited === 1 ? "" : "s"}.`);
    }
    return result;
}

/** Only the native picker and command line supply paths. Return the report without the save contents. */
export async function checkSaveFile(build: SaveBuild, file: string) {
    const { readBounded } = require("./readBounded");
    const bytes = await readBounded(file, SAVE_CHECK_LIMIT, "Choose a save or previous build of up to 128 MiB.");
    if (/\.cfupdate$/i.test(file)) {
        const prior = readGameUpdate(bytes).build;
        const source = prior.mode === "2d" ? previous2D(prior.game) : previous3D(prior.serialized, JSON.parse(prior.serialized));
        const gameId = gameBuildId(build);
        const migrations = saveMigrationTable(build.mode === "2d" ? build.game.saveMigrations : packageHost(build).saveMigrations, gameId);
        return checkPrevious(source, build, gameId, migrations.find(item => item.fromGameId === source.fromGameId));
    }
    return checkSaveCompatibility(build, new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
