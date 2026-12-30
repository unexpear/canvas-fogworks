/**
 * @module GamePackageExport
 * @description Collects a saved 3D project’s referenced graph, with optional reuse of native export work.
 */
import { playerBranding } from "../core/export/PlayerBranding";
import type { GameBranding } from "../core/export/ExportPresets";
import { playerStyles } from "../core/export/PlayerStyles";
import { gameAssetOwners } from "../core/export/GameAssets3D";
import { promises as fs, realpathSync } from "fs";
import * as path from "path";
import { createHash } from "crypto";
import { CURRENT_VERSION } from "../core/document/Document";
import { GameBuildCache } from "./GameBuildCache";
import { GameAssetCook } from "./GameAssetCook";
import { linearTextureIds } from "./CookModel";
import type { CookOptions } from "../core/export/ExportPresets";
import { importSettingsKey } from "../core/document/Spatial3D";
import { deserializeDocument } from "../core/document/Serializer";
import { parseGlb } from "../core/import/Gltf";
import { fontFileError, parseFontFile } from "../core/import/FontFile";
import { createPackageReader, GAME_PACKAGE_LIMITS as LIMIT, packageLocalPath } from "../runtime/GamePackage";
import type { GamePackageManifest, PackageFile, PackageFileKind, PackageFont, PackageLevel, PackagePayloadFile } from "../runtime/GamePackage";
import { fontStackFamilies, isGenericFontFamily, normalizeFontFamily } from "../runtime/PackageProfile";
import { gameProvenance, type GameProvenance, type ProvenanceIdentity } from "../runtime/GameProvenance";
const { resolveConfined } = require("./confine");
const { modelSidecar } = require("./projectSources");
const { validateSaveMigrationTable } = require("../runtime/saveMigrationTable") as {
    validateSaveMigrationTable: (migrations: unknown, toGameId?: string) => { fromGameId: string; versions: number[] }[];
};

const { readBounded } = require("./readBounded") as {
    readBounded(file: string, max: number): Promise<Buffer>;
};
const decode = (data: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(data);

export { GameBuildCache, gameProvenance, type GameProvenance, type ProvenanceIdentity };

export interface GamePackageSources {
    cache?: GameBuildCache;
    cook?: CookOptions;
    onCook?: (summary: string) => void;
    fontsDirectory?: string;
    fontPayloads?: Uint8Array[];
    onUnusedAssets?: (level: string, ids: string[]) => void;
    /** An explicit override for programmatic callers. The editor and CLI inherit the entry's list. */
    saveMigrations?: readonly { fromGameId: string; versions: readonly number[] }[];
}
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
    return true;
}
/** Renderer-supplied font bytes. Canonical base64 only, bounded before the package reader sees them. */
export function fontPayloadsFromJson(value: unknown): Uint8Array[] {
    if (value == null) return [];
    if (!Array.isArray(value) || value.length > 64) throw new Error("Invalid packaged font list.");
    return value.map(item => {
        const data = item && typeof item === "object" && !Array.isArray(item) ? (item as { data?: unknown }).data : undefined;
        if (typeof data !== "string" || data.length > 4 * Math.ceil(LIMIT.fileBytes / 3)) throw new Error("Invalid packaged font.");
        const bytes = Buffer.from(data, "base64");
        if (!bytes.length || bytes.length > LIMIT.fileBytes || bytes.toString("base64") !== data) throw new Error("Invalid packaged font.");
        return new Uint8Array(bytes);
    });
}
async function readFontDirectory(directory: string): Promise<Uint8Array[]> {
    const root = realpathSync.native(directory);
    if (!(await fs.stat(root)).isDirectory()) throw new Error("Font source must be a directory.");
    const names = (await fs.readdir(root)).filter(name => /\.(ttf|otf)$/i.test(name)).sort();
    if (names.length > 64) throw new Error("Font directory exceeds 64 faces.");
    const payloads: Uint8Array[] = [];
    for (const name of names) payloads.push(new Uint8Array(await readBounded(resolveConfined(root, root, name, "a package font"), LIMIT.fileBytes)));
    return payloads;
}

/** Only the level's own derived metadata is reusable. Resolve its dependencies again on every build. */
function analyzeLevel(content: string) {
    const doc = deserializeDocument(content);
    const owners = gameAssetOwners(doc);
    const fonts = new Map<string, { name: string; subject: string }>();
    const targets = new Set<string>();
    for (const node of doc.nodes.values()) {
        if (node.entity?.transitionTo) targets.add(node.entity.transitionTo);
        if (typeof node.style?.fontFamily !== "string") continue;
        for (const name of fontStackFamilies(node.style.fontFamily)) {
            if (isGenericFontFamily(name)) continue;
            const key = normalizeFontFamily(name);
            if (!fonts.has(key)) fonts.set(key, { name, subject: node.id });
        }
    }
    return {
        owners: [...owners], targets: [...targets], fonts: [...fonts], saveMigrations: doc.saveMigrations,
        assets: (doc.assets3d ?? []).filter(asset => owners.has(asset.id)),
        omitted: (doc.assets3d ?? []).filter(asset => !owners.has(asset.id)).map(asset => asset.id)
    };
}

function modelDependencies(data: string, kind: "glb" | "gltf") {
    const bytes = Buffer.from(data, "base64");
    const json = kind === "glb" ? parseGlb(bytes).json : JSON.parse(decode(bytes));
    const result: { uri: string; kind: "buffer" | "image"; linear?: boolean }[] = [];
    const linear = linearTextureIds(json);
    for (const [field, sidecarKind] of [["buffers", "buffer"], ["images", "image"]] as const) {
        const entries = json[field] ?? [];
        if (!Array.isArray(entries) || entries.length > LIMIT.files) throw new Error("Invalid model dependency table.");
        for (const [i, item] of entries.entries()) {
            const uri = item?.uri;
            if (uri === undefined) continue;
            if (typeof uri !== "string") throw new Error("Invalid model URI.");
            if (!uri.startsWith("data:")) result.push({ uri, kind: sidecarKind, ...(sidecarKind === "image" && linear.has(i) && { linear: true }) });
        }
    }
    return result;
}

export async function collectGamePackage(project: string, liveContent: string, sources: GamePackageSources = {}): Promise<string> {
    if (typeof project !== "string" || !project) throw new Error("Save the project before exporting a 3D game.");
    const entryPath = realpathSync.native(project);
    const manifest: GamePackageManifest = { format: "canvas-fogworks-game", version: 1, entry: "level0",
        requiredCapabilities: ["spatial3d-v1"], levels: [], files: [] };
    const seenLevels = new Map<string, string>(), seenFiles = new Map<string, PackageFile>();
    // Linked levels may cook one physical model with different detail settings.
    // Read each source once and share the original bytes until the cook starts.
    const originals = new Map<string, PackageFile>();
    const neededFonts = new Map<string, { name: string; subject: string }>();
    let assetBytes = 0, textBytes = 0, resources = 0, imageBytes = 0;
    const cache = sources.cache;
    const cooker = sources.cook === undefined ? undefined : new GameAssetCook(sources.cook, cache);

    async function visit(file: string, content?: string): Promise<string> {
        const seen = seenLevels.get(file); if (seen) return seen;
        if (seenLevels.size >= LIMIT.levels) throw new Error("Package exceeds 32 levels.");
        const id = `level${seenLevels.size}`; seenLevels.set(file, id);
        const root = path.dirname(file);
        content ??= decode(await readBounded(file, LIMIT.levelBytes));
        if (typeof content !== "string" || Buffer.byteLength(content) > LIMIT.levelBytes) throw new Error("Package level exceeds its text limit.");
        const input = content;
        const plan = cache ? await cache.reuse("level3d", input, "", () => analyzeLevel(input)) : analyzeLevel(input);
        if (id === manifest.entry) {
            const table = validateSaveMigrationTable(sources.saveMigrations === undefined ? plan.saveMigrations : sources.saveMigrations);
            if (table.length) manifest.saveMigrations = table;
        }
        const raw = JSON.parse(content), pending: unknown[] = [raw.document.nodes, raw.document.tilesets];
        // Instances are live nodes. The project library stays in the editor.
        delete raw.document.prefabs;
        const owners = new Map(plan.owners);
        const overrides = new Map<string, CookOptions>();
        // The game and model dependency scan only need runtime settings. Cook
        // settings belong to the model product's key and affect saves through
        // the resulting payload, never as extra editor metadata.
        const assets = plan.assets.map(asset => {
            const recipe = asset.importSettings;
            if (recipe?.meshRatio === undefined && recipe?.lodLevels === undefined) return asset;
            const override = cooker?.resolveMeshOverride(recipe);
            if (override) overrides.set(asset.source, override);
            const { meshRatio, lodLevels, ...runtime } = recipe;
            return { ...asset, importSettings: Object.keys(runtime).length ? runtime : undefined };
        });
        if (plan.omitted.length) sources.onUnusedAssets?.(id, plan.omitted);
        if (plan.omitted.length || assets.some((asset, i) => asset !== plan.assets[i])) raw.document.assets3d = assets;
        const images = new Map<string, string>(); let visited = 0;
        while (pending.length) {
            const value = pending.pop(); if (!value || typeof value !== "object") continue;
            for (const [key, child] of Object.entries(value)) {
                if (++visited > 1_000_000) throw new Error("Package document traversal limit exceeded.");
                if (key === "userData") continue;
                if (key !== "src" || typeof child !== "string") {
                    if (child && typeof child === "object") pending.push(child);
                    continue;
                }
                if (child.startsWith("data:")) continue; // The final reader validates embedded raster data.
                const relative = decodeURIComponent(child); packageLocalPath(relative);
                const source = resolveConfined(root, root, relative, "a package image");
                if (!images.has(source)) {
                    if (images.size >= LIMIT.files) throw new Error("Too many package images.");
                    const extension = path.extname(source).slice(1).toLowerCase();
                    const mime = extension === "jpg" ? "jpeg" : extension;
                    if (mime === "svg") throw new Error("Unsupported package feature: SVG image payloads are not packaged.");
                    if (!["png", "jpeg", "gif", "webp"].includes(mime)) throw new Error("Package images must be raster PNG/JPEG/WebP/GIF.");
                    const bytes = await readBounded(source, Math.min(2_999_970, LIMIT.assetBytes - imageBytes));
                    imageBytes += bytes.length;
                    images.set(source, `data:image/${mime};base64,${bytes.toString("base64")}`);
                }
                (value as Record<string, unknown>)[key] = images.get(source)!;
            }
        }
        for (const [key, face] of plan.fonts) if (!neededFonts.has(key)) neededFonts.set(key, face);
        if (cooker) await cooker.artwork(raw.document);
        content = JSON.stringify(raw); textBytes += Buffer.byteLength(content);
        if (Buffer.byteLength(content) > LIMIT.levelBytes || textBytes > LIMIT.jsonBytes) throw new Error("Package exceeds its text limit.");
        const level: PackageLevel = { id, content, links: [], resources: [] }; manifest.levels.push(level);
        const aliases = new Map<string, { real: string; variant: string; file: PackageFile }>();
        async function resource(key: string, real: string, kind: PackageFileKind, owner: string, variant = ""): Promise<PackageFile> {
            const original = originals.get(real);
            if (original && original.kind !== kind) throw new Error("A package file has conflicting resource kinds.");
            const alias = aliases.get(key);
            if (alias) {
                if (alias.real !== real) throw new Error("Case-aliased package resources conflict.");
                // Multiple models sharing a buffer within one level must share
                // its layout. linkBuffer marks it ineligible for rewriting.
                if (alias.variant !== variant && kind !== "buffer") {
                    throw new Error(`Use matching mesh detail settings for aliases of "${key}" in one level.`);
                }
                return alias.file;
            }
            const identity = variant ? real + "\0" + variant : real;
            let payload = seenFiles.get(identity);
            if (!payload) {
                if (seenFiles.size >= LIMIT.files) throw new Error("Too many package files.");
                const id = `file${seenFiles.size}`;
                if (original) {
                    if (assetBytes + original.bytes > LIMIT.assetBytes) throw new Error("Model variants exceed the package asset byte limit.");
                    payload = { ...original, id };
                } else {
                    const bytes = await readBounded(real, Math.min(LIMIT.fileBytes, LIMIT.assetBytes - assetBytes)).catch(error => {
                        throw new Error(`Node "${owner}" requires "${key}". ${error.message}`);
                    });
                    payload = { id, kind, bytes: bytes.length, data: bytes.toString("base64") };
                    originals.set(real, payload);
                }
                assetBytes += payload.bytes;
                seenFiles.set(identity, payload); manifest.files.push(payload);
            }
            if (++resources > LIMIT.resources) throw new Error("Too many package resources.");
            aliases.set(key, { real, variant, file: payload }); level.resources.push({ path: key, file: payload.id });
            return payload;
        }
        const models = new Set<string>();
        const settings = new Map(assets.filter(a => a.kind === "mesh").map(a => [a.source, importSettingsKey(a.importSettings)]));
        for (const asset of assets) {
            const owner = owners.get(asset.id)!;
            const source = asset.kind === "material" ? asset.source.replace(/#material-\d+$/, "") : asset.source;
            const key = packageLocalPath(source);
            const kind = asset.kind === "texture" && /\.hdr$/i.test(source) ? "hdr"
                : /\.gltf$/i.test(source) ? "gltf" : /\.glb$/i.test(source) ? "glb" : null;
            if (!kind) throw new Error("Unsupported package asset source.");
            const real = resolveConfined(root, root, source, `a resource for node "${owner}"`);
            const override = overrides.get(source);
            const variant = override ? JSON.stringify(override) : "";
            const payload = await resource(key, real, kind, owner, variant);
            if (kind === "hdr" || models.has(key)) continue;
            models.add(key);
            if (override) cooker?.setMeshOverride(payload, override);
            const dependencies = cache ? await cache.reuse("model", payload.data,
                JSON.stringify([kind, settings.get(source)]), () => modelDependencies(payload.data, kind))
                : modelDependencies(payload.data, kind);
            for (const { uri, kind: sidecarKind, linear } of dependencies) {
                // Keep the virtual path stable for the player, but match the editor's
                // lookup beside the actual model when an alias crosses a junction.
                const virtual = packageLocalPath(uri, source.split("/").slice(0, -1), true);
                const file = await resource(virtual, modelSidecar(root, real, uri), sidecarKind, owner,
                    sidecarKind === "buffer" ? variant : "");
                if (sidecarKind === "buffer") cooker?.linkBuffer(payload, file);
                else if (linear) cooker?.linkLinearTexture(file);
            }
        }
        const links = new Map<string, string>();
        for (const target of plan.targets) {
            const key = packageLocalPath(target);
            const next = resolveConfined(root, root, target, "a linked package level");
            if (!/\.(vde|json)$/i.test(next)) throw new Error("Linked levels must be .vde or .json projects.");
            const nextId = await visit(next);
            if (links.has(key) && links.get(key) !== nextId) throw new Error("Case-aliased package levels conflict.");
            links.set(key, nextId);
        }
        level.links = [...links].map(([target, level]) => ({ target, level }));
        return id;
    }
    await visit(entryPath, liveContent);
    if (neededFonts.size) {
        const supplied = [...(sources.fontPayloads ?? [])];
        if (sources.fontsDirectory) supplied.push(...await readFontDirectory(sources.fontsDirectory));
        const available = new Map<string, { family: string; weight: number; italic: boolean; bytes: Uint8Array }[]>();
        for (const bytes of supplied) {
            const bad = fontFileError(bytes);
            if (bad) throw new Error(`Unsupported package feature: font file: ${bad}.`);
            const info = parseFontFile(bytes);
            if (!info.family) throw new Error("Unsupported package feature: font declares no family name.");
            const key = normalizeFontFamily(info.family);
            const faces = available.get(key) ?? [];
            const prior = faces.find(face => face.weight === info.weight && face.italic === info.italic);
            if (prior && !sameBytes(prior.bytes, bytes)) throw new Error(`Unsupported package feature: conflicting faces for "${info.family}".`);
            if (!prior) faces.push({ family: info.family, weight: info.weight, italic: info.italic, bytes });
            available.set(key, faces);
        }
        const records: PackageFont[] = [];
        for (const key of [...neededFonts.keys()].sort()) {
            const request = neededFonts.get(key)!, faces = available.get(key);
            if (!faces?.length) throw new Error(`Unsupported package feature: custom font "${request.name}" on ${request.subject} is not in this package.`);
            for (const face of [...faces].sort((left, right) => left.weight - right.weight || Number(left.italic) - Number(right.italic))) {
                if (seenFiles.size >= LIMIT.files) throw new Error("Too many package files.");
                if (assetBytes + face.bytes.length > LIMIT.assetBytes) throw new Error("Package asset byte limit exceeded.");
                const payload: PackageFile = { id: `file${seenFiles.size}`, kind: "font", bytes: face.bytes.length, data: Buffer.from(face.bytes).toString("base64") };
                seenFiles.set(`font:${payload.id}`, payload); manifest.files.push(payload); assetBytes += face.bytes.length;
                records.push({ family: face.family, weight: face.weight, italic: face.italic, file: payload.id });
            }
        }
        manifest.fonts = records;
    }
    if (cooker) {
        const jsonRoom = cooker.needsManifestBudget ? LIMIT.jsonBytes - Buffer.byteLength(JSON.stringify(manifest)) : undefined;
        await cooker.resources(seenFiles.values(), jsonRoom);
    }
    const serialized = JSON.stringify(manifest);
    createPackageReader(serialized); // No output is published until the independent player accepts it.
    if (cooker) sources.onCook?.(cooker.summary());
    return serialized;
}

/** Move buffer, image and HDR bytes out of the manifest. Models and fonts stay inline. */
export function externalizePackageStreams(serialized: string): { serialized: string; chunks: { id: string; bytes: Buffer }[] } {
    const manifest = JSON.parse(serialized) as GamePackageManifest;
    const chunks: { id: string; bytes: Buffer }[] = [];
    const files: PackagePayloadFile[] = manifest.files.map(file => {
        if (file.kind === "font" || file.kind === "gltf" || file.kind === "glb") {
            if (!("data" in file) || typeof file.data !== "string") throw new Error("Models and fonts stay inline.");
            return file;
        }
        if (!("data" in file) || typeof file.data !== "string") throw new Error("Package file is already streamed.");
        if (file.kind !== "buffer" && file.kind !== "image" && file.kind !== "hdr") throw new Error("Only buffer, image and hdr payloads can stream.");
        const bytes = Buffer.from(file.data, "base64");
        if (bytes.toString("base64") !== file.data || bytes.length !== file.bytes) throw new Error("Noncanonical package payload.");
        const sha256 = createHash("sha256").update(bytes).digest("hex");
        chunks.push({ id: file.id, bytes });
        return { id: file.id, kind: file.kind, bytes: file.bytes, sha256 };
    });
    const next = JSON.stringify({ ...manifest, files });
    const blobs = new Map(chunks.map(chunk => [chunk.id, new Uint8Array(chunk.bytes)]));
    createPackageReader(next, chunks.length ? { async read(id: string) {
        const found = blobs.get(id);
        if (!found) throw new Error("Missing package stream.");
        return found;
    } } : undefined);
    return { serialized: next, chunks };
}

/**
 * After collection and independent validation, identical final manifests may reuse
 * diagnostics and per-file hashes. Every payload, stream digest, font, partition,
 * import setting and migration is part of this key. Player code is always bundled fresh.
 */
export async function buildGameProvenance(serialized: string, identity: ProvenanceIdentity, cache?: GameBuildCache) {
    return cache ? cache.reuse("provenance", serialized, JSON.stringify(identity), () => gameProvenance(serialized, identity))
        : gameProvenance(serialized, identity);
}

/** Stamp a caller-supplied cell table onto an already streamed package. This does not invent cells or load their bytes. */
export function attachWorldPartition(serialized: string, partition: unknown): string {
    const manifest = JSON.parse(serialized) as GamePackageManifest;
    if (Object.prototype.hasOwnProperty.call(manifest, "worldPartition")) throw new Error("World partition is already declared.");
    const next = JSON.stringify({ ...manifest, worldPartition: partition });
    const streamed = (JSON.parse(next) as GamePackageManifest).files.some(file => "sha256" in file);
    createPackageReader(next, streamed ? { async read() { throw new Error("Attaching a world partition does not load chunk bytes."); } } : undefined);
    return next;
}

/** Player HTML. Inline payloads are embedded. Streamed buffer, image and HDR bytes stay in sibling chunk files for the desktop host. The digest detects accidental manifest damage, not a signature. */
export function game3DHtml(serialized: string, bundle: Buffer, provenance?: GameProvenance, branding?: GameBranding): string {
    const identity = provenance ?? gameProvenance(serialized, { appVersion: CURRENT_VERSION, sourceRevision: null });
    if (identity.manifestSha256 !== createHash("sha256").update(serialized).digest("hex")) throw new Error("Provenance does not match this package.");
    if (identity.authenticity !== "unsigned" || identity.publisher !== null || identity.signature !== null || identity.certificate !== null) {
        throw new Error("This export has no publisher or signature.");
    }
    if (!bundle.length || bundle.length > 8 * 1024 * 1024) throw new Error("Invalid player bundle size.");
    const digest = identity.manifestSha256;
    const report = JSON.stringify(identity).replace(/</g, "\\u003c");
    const brand = playerBranding("3d", branding);
    return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src data:; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'">
${brand.head}
<style>${playerStyles}</style></head><body>
<header>${brand.label}<button id="start">Restart</button><button id="pause">Pause</button><button id="stop">Stop</button><button id="retry" hidden>Retry level</button></header>
<p id="status" role="status" aria-live="polite">Checking package…</p>
<p id="diagnostics" role="status" hidden></p>
<p id="fonts" hidden></p>
<p id="audio" hidden></p>
<header><button id="checkpoint">Set checkpoint</button><button id="respawn">Respawn</button><button id="save-progress">Save progress</button><button id="load-progress">Load progress</button><button id="input-settings" type="button" aria-expanded="false" aria-controls="input-settings-panel">Controls</button><span id="progress-note" role="status"></span></header>
<div id="input-settings-panel" hidden></div>
<div id="viewport" class="cf-play-area"><canvas id="scene" tabindex="0" aria-label="3D game viewport"></canvas><canvas id="text" aria-hidden="true"></canvas><div id="touch-layer"></div></div>
<p id="input-summary">WASD / arrows: move · Q/E: down/up · Shift: faster · F: interact. Focus loss pauses; use Resume to continue.</p>
<script id="game-provenance" type="application/json">${report}</script>
<script id="game-data" type="application/octet-stream" data-sha256="${digest}">${Buffer.from(serialized).toString("base64")}</script>
<script src="data:text/javascript;base64,${bundle.toString("base64")}"></script></body></html>`;
}
