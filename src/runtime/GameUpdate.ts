/**
 * @module GameUpdate
 * @description Bounded, content-only desktop updates. The installed player supplies the executable code and HTML template.
 */
import { createHash } from "node:crypto";
import { parseGameBranding } from "../core/export/ExportPresets";
import { prepareGameLevel, type GamePackage } from "../core/export/GameExport";
import type { SaveBuild } from "../electron/SaveCompatibility";
import { createPackageReader, GAME_PACKAGE_LIMITS as LIMIT, type PackagePayloadFile, type PackageStreamFile } from "./GamePackage";
import { gameProvenance } from "./GameProvenance";
import { saveMigrationTable, type SaveBuildMigration } from "./SaveMigration";

export const UPDATE_LIMIT = 128 * 1024 * 1024;
type Mode = SaveBuild["mode"];
type UpdateSource = { title: string; version: string; fromGameId: string; build: SaveBuild };
export type GameUpdate = UpdateSource & { mode: Mode; gameId: string; migrations: readonly SaveBuildMigration[] };

// v1: magic, SHA-256 of all following bytes, uint32 LE header length, JSON header,
// UTF-8 game package and raw chunks in manifest order. No paths or archive extraction.
const MAGIC = Buffer.from("CFUPDATE\x01");
const OFFSET = MAGIC.length + 32;
const HEADER_LIMIT = 1024;
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest();
const id = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const own = (record: object, key: string) => Object.prototype.hasOwnProperty.call(record, key);
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

export function compareGameVersions(a: string, b: string): number {
    const parts = (version: string) => parseGameBranding({ title: "Game", version }).version.split(".").map(Number);
    const x = parts(a), y = parts(b);
    return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
}

type Header = Omit<UpdateSource, "build"> & { mode: Mode; gameId: string; bytes: number };

function header(value: Header): Buffer {
    if (!record(value) || (value.mode !== "2d" && value.mode !== "3d") ||
        !id(value.fromGameId) || !id(value.gameId) || !Number.isSafeInteger(value.bytes) ||
        value.bytes < 1 || value.bytes > LIMIT.jsonBytes) throw new Error("Invalid game update header.");
    const { title, version } = parseGameBranding({ title: value.title, version: value.version });
    if (value.title !== title) throw new Error("Invalid game update title.");
    if (value.fromGameId === value.gameId) throw new Error("Game content is unchanged. Choose a different previous game ID.");
    return Buffer.from(JSON.stringify({ title, version, mode: value.mode, fromGameId: value.fromGameId,
        gameId: value.gameId, bytes: value.bytes }));
}

function jsonForScript(data: unknown) {
    return JSON.stringify(data).replace(/</g, "\\u003c");
}

/** Validate each shipped level using the same export rules and strip authoring-only libraries on write. */
function prepare2D(game: GamePackage) {
    if (!record(game) || Object.keys(game).some(key => !["entry", "levels", "saveMigrations"].includes(key)) ||
        typeof game.entry !== "string" || !record(game.levels) || !own(game.levels, game.entry) ||
        Object.keys(game.levels).length > LIMIT.levels) throw new Error("Invalid 2D update level graph.");
    const levels: GamePackage["levels"] = Object.create(null);
    for (const [key, level] of Object.entries(game.levels)) {
        if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(key) || key === "constructor" || key === "prototype" ||
            !record(level) || Object.keys(level).length !== 2 || typeof level.content !== "string" || !record(level.links)) {
            throw new Error("Invalid 2D update level.");
        }
        const { content, targets } = prepareGameLevel(level.content);
        if (Object.keys(level.links).length !== targets.length || targets.some(target => !own(level.links, target)
            || typeof level.links[target] !== "string" || !own(game.levels, level.links[target]))) {
            throw new Error("Invalid 2D update level transition.");
        }
        levels[key] = { ...level, content };
    }
    const prepared = { ...game, levels };
    if (jsonForScript(prepared).length > LIMIT.jsonBytes) throw new Error("Oversized 2D update package.");
    return prepared;
}

/** A package reader normally verifies chunks on demand. An update must verify even unvisited levels now. */
export function inspectSpatialUpdate(serialized: string) {
    const reader = createPackageReader(serialized, { async read() { throw new Error("Update inspection cannot read external files."); } });
    const manifest: { files: PackagePayloadFile[] } = JSON.parse(serialized);
    const streams = manifest.files.filter((file): file is PackageStreamFile => "sha256" in file);
    for (const file of streams) {
        if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/.test(file.id)) throw new Error("Invalid game update stream ID.");
    }
    return { streams, migrations: reader.saveMigrations };
}

export function checkUpdateChunk(file: PackageStreamFile, bytes?: Uint8Array): Uint8Array {
    if (!(bytes instanceof Uint8Array) || bytes.length !== file.bytes || sha(bytes).toString("hex") !== file.sha256) {
        throw new Error("Missing or damaged game update stream.");
    }
    return bytes;
}

/** Canonical content shared by full updates and the read-only source of an incremental patch. */
export function gameUpdatePayload(build: SaveBuild) {
    const serialized = build.mode === "2d" ? JSON.stringify(prepare2D(build.game)) : build.serialized;
    if (typeof serialized !== "string" || Buffer.byteLength(serialized) > LIMIT.jsonBytes) throw new Error("Invalid update package size.");
    const data = Buffer.from(serialized);
    const gameId = sha(data).toString("hex");
    const payloads: Uint8Array[] = [];
    if (build.mode === "3d") {
        const { streams, migrations } = inspectSpatialUpdate(serialized);
        saveMigrationTable(migrations, gameId);
        const chunks = build.chunks ?? [];
        if (!Array.isArray(chunks) || chunks.length !== streams.length) throw new Error("Invalid game update stream count.");
        const byId = new Map(chunks.map(chunk => [chunk.id, chunk.bytes]));
        for (const file of streams) payloads.push(checkUpdateChunk(file, byId.get(file.id)));
    } else saveMigrationTable(build.game.saveMigrations, gameId);
    return { gameId, data, payloads };
}

export function createGameUpdate({ title, version, fromGameId, build }: UpdateSource): Buffer {
    const { gameId, data, payloads } = gameUpdatePayload(build);
    const meta = header({ title, version, fromGameId, mode: build.mode, gameId, bytes: data.length });
    const prefix = Buffer.alloc(OFFSET + 4);
    MAGIC.copy(prefix);
    prefix.writeUInt32LE(meta.length, OFFSET);
    const update = Buffer.concat([prefix, meta, data, ...payloads]);
    sha(update.subarray(OFFSET)).copy(update, MAGIC.length);
    return update;
}

export function readGameUpdate(bytes: Uint8Array): GameUpdate {
    if (!(bytes instanceof Uint8Array) || bytes.length > UPDATE_LIMIT || bytes.length <= OFFSET + 4) {
        throw new Error("Invalid game update size.");
    }
    const input = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (!input.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error("Unsupported game update format or version.");
    if (!input.subarray(MAGIC.length, OFFSET).equals(sha(input.subarray(OFFSET)))) throw new Error("Game update checksum mismatch.");
    const size = input.readUInt32LE(OFFSET);
    if (!size || size > HEADER_LIMIT || OFFSET + 4 + size > input.length) throw new Error("Invalid game update header size.");
    const meta = input.subarray(OFFSET + 4, OFFSET + 4 + size);
    const info: Header = JSON.parse(decoder.decode(meta));
    if (!header(info).equals(meta)) throw new Error("Noncanonical game update header.");
    const { title, version, mode, fromGameId, gameId } = info;
    let position = OFFSET + 4 + size;
    const packageBytes = input.subarray(position, position + info.bytes);
    position += info.bytes;
    if (packageBytes.length !== info.bytes || sha(packageBytes).toString("hex") !== gameId) {
        throw new Error("Game update package ID mismatch.");
    }
    const serialized = decoder.decode(packageBytes);
    let build: SaveBuild, migrations: readonly SaveBuildMigration[];
    if (mode === "2d") {
        const game = prepare2D(JSON.parse(serialized));
        if (JSON.stringify(game) !== serialized) throw new Error("Noncanonical 2D update package.");
        build = { mode, game };
        migrations = saveMigrationTable(game.saveMigrations, gameId);
    } else {
        const checked = inspectSpatialUpdate(serialized);
        migrations = saveMigrationTable(checked.migrations, gameId);
        const chunks = checked.streams.map(file => {
            const bytes = input.subarray(position, position + file.bytes);
            position += file.bytes;
            return { id: file.id, bytes: Buffer.from(checkUpdateChunk(file, bytes)) };
        });
        build = { mode, serialized, chunks };
    }
    if (position !== input.length) throw new Error("Unexpected extra game update bytes.");
    return { title, version, mode, fromGameId, gameId, build, migrations };
}

const PROJECT = '<script type="application/json" id="project">';
const DATA = '<script id="game-data" type="application/octet-stream" data-sha256="';
const PROVENANCE = '<script id="game-provenance" type="application/json">';

function section(html: string, marker: string) {
    const start = html.indexOf(marker), offset = start + marker.length;
    const end = html.indexOf("</script>", offset);
    if (start < 0 || end < 0 || html.indexOf(marker, offset) >= 0) throw new Error("Missing or ambiguous desktop game payload.");
    return { content: html.slice(offset, end), replace: (value: string) => html.slice(0, offset) + value + html.slice(end) };
}

function gameSection(html: string, mode: Mode) {
    if (typeof html !== "string" || Buffer.byteLength(html) > UPDATE_LIMIT ||
        (mode !== "2d" && mode !== "3d") || html.includes(mode === "2d" ? DATA : PROJECT)) {
        throw new Error("Invalid desktop player template or game mode.");
    }
    return section(html, mode === "2d" ? PROJECT : DATA);
}

/** Recover the original save identity without loading any scripts or following a path in the HTML. */
export function readBundledGame(html: string, mode: Mode): { gameId: string; build: SaveBuild } {
    const { content } = gameSection(html, mode);
    if (mode === "2d") {
        if (content.length > LIMIT.jsonBytes) throw new Error("Oversized 2D game package.");
        const game: GamePackage = JSON.parse(content);
        prepare2D(game);
        const gameId = sha(JSON.stringify(game)).toString("hex");
        saveMigrationTable(game.saveMigrations, gameId);
        return { gameId, build: { mode, game } };
    }
    const gameId = content.slice(0, 64), encoded = content.slice(66);
    if (!id(gameId) || content.slice(64, 66) !== '">' || encoded.length > 4 * Math.ceil(LIMIT.jsonBytes / 3)) {
        throw new Error("Invalid 3D game package.");
    }
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.toString("base64") !== encoded || sha(bytes).toString("hex") !== gameId) throw new Error("Invalid 3D game package digest.");
    const provenance = JSON.parse(section(html, PROVENANCE).content);
    if (provenance?.manifestSha256 !== gameId) throw new Error("3D provenance and game package digest disagree.");
    const serialized = decoder.decode(bytes);
    saveMigrationTable(inspectSpatialUpdate(serialized).migrations, gameId);
    return { gameId, build: { mode, serialized } };
}

/** Always use the installed template, including its CSP, branding and exact player code.
 * The caller checks the predecessor against the active version, which can differ from the installed one. */
export function renderGameUpdate(trustedHtml: string, update: GameUpdate): string {
    const { build, version, mode, gameId } = update;
    if (mode !== build.mode || !id(gameId)) throw new Error("Invalid game update identity.");
    const brand = parseGameBranding({ title: update.title, version });
    const template = gameSection(trustedHtml, mode);
    let page: string;
    if (build.mode === "2d") {
        if (sha(JSON.stringify(build.game)).toString("hex") !== gameId) throw new Error("2D update package ID mismatch.");
        page = template.replace(jsonForScript(build.game));
    } else {
        const data = Buffer.from(build.serialized).toString("base64");
        page = template.replace(gameId + '">' + data);
        const provenance = section(page, PROVENANCE);
        const { appVersion } = JSON.parse(provenance.content);
        const report = gameProvenance(build.serialized, { appVersion, sourceRevision: null });
        if (report.manifestSha256 !== gameId) throw new Error("3D update package ID mismatch.");
        page = provenance.replace(jsonForScript(report));
    }
    return page.replace(/<small>v\d+\.\d+\.\d+<\/small><\/strong>/,
        () => "<small>v" + brand.version + "</small></strong>");
}
