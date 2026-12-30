/**
 * @module GameAssetCook
 * @description Per-export conversion of verified source bytes to portable player assets. Never writes to the project.
 */
import { parseCookOptions, type CookOptions } from "../core/export/ExportPresets";
import type { AssetImportSettings } from "../core/document/Spatial3D";
import type { PackageFile, PackageFileKind } from "../runtime/GamePackage";
import { GAME_PACKAGE_LIMITS } from "../runtime/GamePackage";
import type { GameBuildCache } from "./GameBuildCache";
import { prepareMeshCook } from "./CookMesh";
import { cookFallbacks, cookModel } from "./CookModel";
import { cookEnvironment, cookPng, type CookStats } from "./CookTextures";

const MAX_PIXELS = 128 * 1024 * 1024;
const PNG_PREFIX = "data:image/png;base64,";
type Product = CookStats & { data?: string; binary?: string };

export class GameAssetCook {
    private readonly options: CookOptions;
    private readonly overrides = new Map<PackageFile, CookOptions>();
    private readonly images = new Map<string, string>();
    private artworkBytes = 0;
    private readonly buffers = new Map<PackageFile, PackageFile | null>();
    private readonly owners = new Map<PackageFile, PackageFile | null>();
    private readonly linear = new Set<PackageFile>();
    private readonly stats = { before: 0, after: 0, changed: 0, resized: 0, skipped: 0, indices: 0, pixels: 0, compressed: 0, compressionSkipped: 0, trianglesRemoved: 0, lodLevels: 0, animatedLods: 0, lodSkipped: 0 };
    constructor(options: CookOptions, private readonly cache?: GameBuildCache) {
        this.options = parseCookOptions(options);
    }

    /** Source settings can change geometry but never override a target's texture or packing policy. */
    resolveMeshOverride(settings?: AssetImportSettings): CookOptions | undefined {
        if (settings?.meshRatio === undefined && settings?.lodLevels === undefined) return;
        const next = { ...this.options };
        if (settings.meshRatio !== undefined && settings.meshRatio !== (next.meshRatio ?? 100)) {
            next.meshRatio = settings.meshRatio;
        }
        if (settings.lodLevels === false && next.autoLod) {
            next.autoLod = false;
            delete next.lodLevels;
        } else if (settings.lodLevels) {
            next.autoLod = true;
            next.lodLevels = settings.lodLevels;
        }
        const normalized = parseCookOptions(next);
        if (JSON.stringify(normalized) !== JSON.stringify(this.options)) return normalized;
    }

    setMeshOverride(model: PackageFile, options: CookOptions) {
        this.overrides.set(model, options);
    }

    private get generatingLods() {
        return this.options.autoLod || [...this.overrides.values()].some(options => options.autoLod);
    }

    get needsManifestBudget() {
        return this.generatingLods || (this.options.textureCompression ?? "none") !== "none";
    }

    /** Sprites, tiles and source rectangles use authored pixel coordinates. Never resize these. */
    async artwork(document: { nodes: unknown; tilesets?: unknown }) {
        if (!this.options.optimize) return false;
        let visited = 0, changed = false;
        const stack: unknown[] = [document.nodes, document.tilesets];
        while (stack.length) {
            const item = stack.pop();
            if (!item || typeof item !== "object") continue;
            for (const [key, value] of Object.entries(item)) {
                if (++visited > 1_000_000) throw new Error("Game artwork traversal limit exceeded.");
                if (key === "userData") continue;
                if (value && typeof value === "object") stack.push(value);
                if (key !== "src" || typeof value !== "string" || !value.startsWith("data:image/")) continue;
                let result = this.images.get(value);
                if (result === undefined) {
                    this.artworkBytes += value.length;
                    if (this.images.size >= GAME_PACKAGE_LIMITS.files || this.artworkBytes > GAME_PACKAGE_LIMITS.jsonBytes) {
                        throw new Error("Game artwork exceeds the cooking budget.");
                    }
                    if (value.startsWith(PNG_PREFIX)) result = PNG_PREFIX + await this.asset("artwork", value.slice(PNG_PREFIX.length));
                    else { this.stats.skipped++; result = value; }
                    this.images.set(value, result);
                }
                if (result !== value) {
                    (item as Record<string, unknown>)[key] = result;
                    changed = true;
                }
            }
        }
        return changed;
    }

    async level(content: string) {
        if (!this.options.optimize) return content;
        const level = JSON.parse(content);
        return await this.artwork(level.document) ? JSON.stringify(level) : content;
    }

    /** Null marks an ambiguous association. One sidecar may serve multiple models
     * or a model may resolve to different buffers across the linked level graph. */
    linkBuffer(model: PackageFile, binary: PackageFile) {
        if (this.buffers.get(model) !== binary) this.buffers.set(model, this.buffers.has(model) ? null : binary);
        if (this.owners.get(binary) !== model) this.owners.set(binary, this.owners.has(binary) ? null : model);
    }

    linkLinearTexture(texture: PackageFile) { this.linear.add(texture); }

    async resources(files: Iterable<PackageFile>, jsonRoom = Infinity) {
        const list = Array.from(files);
        let room = GAME_PACKAGE_LIMITS.assetBytes - list.reduce((n, file) => n + file.bytes, 0);
        const jsonBytes = (file: PackageFile) => file.data.length + String(file.bytes).length;
        for (const file of list) {
            const binary = this.buffers.get(file);
            const exclusive = binary && this.owners.get(binary) === file ? binary : undefined;
            // Mips and LODs can fit a single file and still crowd other files or fonts
            // out of the manifest. Retry just this model + sidecar or image.
            const before = { ...this.stats };
            const original = file.data;
            const sidecar = exclusive && { ...exclusive };
            const bytes = () => file.bytes + (exclusive?.bytes ?? 0);
            const encoded = () => jsonBytes(file) + (exclusive ? jsonBytes(exclusive) : 0);
            const initialSize = bytes(), initialText = encoded();
            const apply = async (options: CookOptions) => {
                file.data = await this.convert(file.kind, original, exclusive, this.linear.has(file), options);
                file.bytes = Buffer.byteLength(file.data, "base64");
            };
            const selected = this.overrides.get(file) ?? this.options;
            await apply(selected);
            const fits = () => bytes() - initialSize <= room && encoded() - initialText <= jsonRoom;
            if (!fits()) {
                const { variants, account } = cookFallbacks(selected, before, { ...this.stats });
                for (const variant of variants) {
                    if (exclusive && sidecar) Object.assign(exclusive, sidecar);
                    Object.assign(this.stats, before);
                    await apply(variant);
                    account(variant, this.stats);
                    if (fits()) break;
                }
            }
            room -= bytes() - initialSize;
            jsonRoom -= encoded() - initialText;
        }
    }

    async asset(kind: PackageFileKind | "artwork", source: string, binary?: PackageFile, linear = false): Promise<string> {
        return this.convert(kind, source, binary, linear, this.options);
    }

    private async convert(kind: PackageFileKind | "artwork", source: string, binary: PackageFile | undefined,
                          linear: boolean, options: CookOptions): Promise<string> {
        if (kind === "font" || kind === "buffer") return source;
        const model = kind === "glb" || kind === "gltf";
        const simplify = model && (options.autoLod || (options.meshRatio ?? 100) < 100);
        if (!options.maxTextureSize && !options.optimize && !simplify && (!options.textureCompression || options.textureCompression === "none")) return source;
        if (simplify) await prepareMeshCook();
        if (kind === "hdr" && !options.maxTextureSize) return source;
        const build = (): Product => {
            const bytes = Buffer.from(source, "base64");
            if (bytes.toString("base64") !== source) throw new Error("Invalid base64 source during asset cooking.");
            const report: Product = { pixels: 0, resized: 0, indices: 0, skipped: 0 };
            const out = kind === "glb" || kind === "gltf" ? cookModel(bytes, kind, options, report, binary?.data)
                : kind === "hdr" ? cookEnvironment(bytes, options, report)
                : cookPng(bytes, options, report, kind === "artwork", linear);
            if (out.length > GAME_PACKAGE_LIMITS.fileBytes) throw new Error("Cooked asset exceeds 16 MiB. Reduce the texture size.");
            if (!bytes.equals(out)) report.data = out.toString("base64");
            return report;
        };
        // A colon cannot occur in either canonical base64 string.
        const result = this.cache
            ? await this.cache.reuse("cooked", binary ? source + ":" + binary.data : source,
                JSON.stringify([kind, options, linear]), build)
            : build();
        const output = result.data ?? source;
        this.stats.before += Buffer.byteLength(source, "base64");
        this.stats.after += Buffer.byteLength(output, "base64");
        if (binary) {
            this.stats.before += binary.bytes;
            if (result.binary) {
                binary.data = result.binary;
                binary.bytes = Buffer.byteLength(binary.data, "base64");
                this.stats.changed++;
            }
            this.stats.after += binary.bytes;
        }
        this.stats.pixels += result.pixels;
        if (this.stats.pixels > MAX_PIXELS) throw new Error("Asset cooking exceeds the 128 megapixel export budget.");
        if (result.data) this.stats.changed++;
        this.stats.resized += result.resized;
        this.stats.indices += result.indices;
        this.stats.compressionSkipped += result.compressionSkipped ?? 0;
        this.stats.compressed += result.compressed ?? 0;
        this.stats.trianglesRemoved += result.trianglesRemoved ?? 0;
        this.stats.lodLevels += result.lodLevels ?? 0;
        this.stats.animatedLods += result.animatedLods ?? 0;
        this.stats.lodSkipped += result.lodSkipped ?? 0;
        this.stats.skipped += result.skipped;
        return output;
    }

    summary() {
        const { before, after, changed, resized, skipped, indices, compressed, trianglesRemoved } = this.stats;
        const format = this.options.textureCompression;
        const name = { windows: "Windows", linux: "Linux", web: "Web" }[this.options.target];
        const counted = (count: number, noun: string) => count + " " + noun + (count === 1 ? "" : "s");
        return [name + " cook", changed + " changed", resized + " resized",
            ...(format && format !== "none" ? [compressed + " " + format.toUpperCase() + (compressed === 1 ? " texture" : " textures")] : []),
            ...(this.overrides.size ? [counted(this.overrides.size, "model override")] : []),
            ...(this.generatingLods ? [counted(this.stats.lodLevels, "mesh LOD") +
                (this.stats.animatedLods ? " (" + this.stats.animatedLods + " animated)" : "")] : []),
            ...(this.stats.lodSkipped ? [counted(this.stats.lodSkipped, "LOD") + " skipped for size"] : []),
            ...(trianglesRemoved || (this.options.meshRatio ?? 100) < 100 ? [trianglesRemoved + " triangles removed"] : []),
            ...(this.stats.compressionSkipped ? [this.stats.compressionSkipped + " kept as PNG"] : []),
            ...(indices ? [indices + " index buffers packed"] : []),
            ...(skipped ? [skipped + " unsupported images kept"] : []),
            before + " → " + after + " bytes"].join(" · ");
    }
}
