/**
 * @module GameAssetCook
 * @description Per-export conversion of verified source bytes to portable player assets. Never writes to the project.
 */
import { parseCookOptions, type CookOptions } from "../core/export/ExportPresets";
import type { PackageFile, PackageFileKind } from "../runtime/GamePackage";
import { GAME_PACKAGE_LIMITS } from "../runtime/GamePackage";
import type { GameBuildCache } from "./GameBuildCache";
import { cookModel } from "./CookModel";
import { cookEnvironment, cookPng, type CookStats } from "./CookTextures";

const MAX_PIXELS = 128 * 1024 * 1024;
const PNG_PREFIX = "data:image/png;base64,";
type Product = CookStats & { data?: string; binary?: string };

export class GameAssetCook {
    private readonly options: CookOptions;
    private readonly images = new Map<string, string>();
    private artworkBytes = 0;
    private readonly buffers = new Map<PackageFile, PackageFile | null>();
    private readonly owners = new Map<PackageFile, PackageFile | null>();
    private readonly linear = new Set<PackageFile>();
    private readonly stats = { before: 0, after: 0, changed: 0, resized: 0, skipped: 0, indices: 0, pixels: 0 };
    constructor(options: CookOptions, private readonly cache?: GameBuildCache) {
        this.options = parseCookOptions(options);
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

    async resources(files: Iterable<PackageFile>) {
        for (const file of files) {
            const binary = this.buffers.get(file);
            const exclusive = binary && this.owners.get(binary) === file ? binary : undefined;
            file.data = await this.asset(file.kind, file.data, exclusive, this.linear.has(file));
            file.bytes = Buffer.byteLength(file.data, "base64");
        }
    }

    async asset(kind: PackageFileKind | "artwork", source: string, binary?: PackageFile, linear = false): Promise<string> {
        const { options } = this;
        if (kind === "font" || kind === "buffer" || (!options.maxTextureSize && !options.optimize)) return source;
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
                JSON.stringify([kind, options.target, options.optimize, options.maxTextureSize, linear]), build)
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
        this.stats.skipped += result.skipped;
        return output;
    }

    summary() {
        const { before, after, changed, resized, skipped, indices } = this.stats;
        const name = { windows: "Windows", linux: "Linux", web: "Web" }[this.options.target];
        return [name + " cook", changed + " changed", resized + " resized",
            ...(indices ? [indices + " index buffers packed"] : []),
            ...(skipped ? [skipped + " unsupported images kept"] : []),
            before + " → " + after + " bytes"].join(" · ");
    }
}
