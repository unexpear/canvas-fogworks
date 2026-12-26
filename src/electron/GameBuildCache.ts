/**
 * @module GameBuildCache
 * @description Private, content-addressed derived data for offline game exports. No cached executables.
 */
import { createHash, randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import { homedir } from "node:os";
import * as path from "node:path";
import { CURRENT_VERSION, SCHEMA_VERSION } from "../core/document/Document";

const { readBounded } = require("./readBounded") as { readBounded(file: string, max: number): Promise<Buffer> };

export const BUILD_CACHE_FOLDER = "game-build-cache-v1";
const MAX_RECORD = 8 * 1024 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 512;
const CACHE_NAME = /^[0-9a-f]{64}\.cf-cache$/;
const TEMP_NAME = /^\.cf-build-[a-f0-9-]{36}\.tmp$/;
const CLAIM_NAME = /^\.cf-evict-[0-9a-f]{64}\.cf-cache$/;
export type BuildProduct = "level2d" | "level3d" | "model" | "provenance" | "cooked";

function defaultBase(): string {
    const configured = process.platform === "win32" ? process.env.LOCALAPPDATA : process.env.XDG_CACHE_HOME;
    const folder = configured && path.isAbsolute(configured) ? configured
        : path.join(homedir(), process.platform === "darwin" ? "Library/Caches" : ".cache");
    return path.join(folder, "Canvas-Fogworks");
}

let compiler: string | undefined;
function compilerId() {
    // Both production entry points bundle the exporter and its dependencies into a
    // single file. A development rebuild can change the importer without a version bump.
    return compiler ??= createHash("sha256").update(readFileSync(__filename)).digest("hex");
}

function digest(key: string, payload: Buffer) {
    return createHash("sha256").update(key).update(payload).digest("hex");
}

interface Entry { name: string; size: number; time: number }
const missing = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/**
 * One per export. Keys cover the importer, input bytes and any options affecting
 * this particular product. Source authority, file reads and final validation stay
 * outside the cache. Clearing the directory never affects the ability to build.
 */
export class GameBuildCache {
    readonly directory: string;
    readonly stats = { hits: 0, misses: 0, corrupt: 0, skipped: 0, evicted: 0, unavailable: false };
    private opened = false;

    constructor(base = defaultBase(), private readonly revision?: string) {
        this.directory = path.resolve(base, BUILD_CACHE_FOLDER);
    }

    private async checkDirectory() {
        if (!(await fs.lstat(this.directory)).isDirectory()) throw new Error("Invalid cache folder.");
    }

    summary(): string {
        const { hits, misses, corrupt, skipped, unavailable } = this.stats;
        return [
            `Build cache · ${hits} reused, ${misses} built`,
            ...(corrupt ? [`${corrupt} damaged ${corrupt === 1 ? "entry" : "entries"} rebuilt`] : []),
            ...(skipped ? [`${skipped} too large to cache`] : []),
            ...(unavailable ? ["cache unavailable, continued without it"] : [])
        ].join(", ");
    }

    async reuse<T>(product: BuildProduct, source: string, options: string, build: () => T): Promise<T> {
        let key = "";
        if (!this.stats.unavailable) {
            try {
                if (!this.opened) {
                    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
                    this.opened = true;
                }
                await this.checkDirectory();
                const scope = [CURRENT_VERSION, SCHEMA_VERSION, this.revision ?? compilerId(), product, options];
                const hash = createHash("sha256").update(JSON.stringify(scope)).update("\0");
                // Bound temporary encoding buffers even at the maximum package size.
                // UTF-16 preserves every JS code unit, including unpaired surrogates.
                for (let i = 0; i < source.length; i += 524288) hash.update(source.slice(i, i + 524288), "utf16le");
                key = hash.digest("hex");
                const file = path.join(this.directory, key + ".cf-cache");
                const stat = await fs.lstat(file);
                if (!stat.isFile()) throw new Error("Invalid cache record.");
                if (stat.size <= MAX_RECORD) {
                    const record = await readBounded(file, MAX_RECORD);
                    const bytes = record.subarray(64);
                    if (record.subarray(0, 64).toString() === digest(key, bytes)) {
                        try {
                            const result: T = JSON.parse(bytes.toString());
                            this.stats.hits++;
                            return result;
                        } catch { /* Fall through and restore the record from the real source. */ }
                    }
                }
                this.stats.corrupt++;
            } catch (error) {
                if (!key || !missing(error)) this.stats.unavailable = true;
            }
        }

        // Build exceptions must propagate. A cache failure must never disguise one.
        this.stats.misses++;
        const value = build();
        if (key && !this.stats.unavailable) {
            try {
                const bytes = Buffer.from(JSON.stringify(value));
                if (bytes.length + 64 > MAX_RECORD) this.stats.skipped++;
                else await this.store(key, Buffer.concat([Buffer.from(digest(key, bytes)), bytes]));
            } catch { this.stats.unavailable = true; }
        }
        return value;
    }

    // Take a fresh snapshot after each atomic rename. The last writer to publish
    // sees the other writers' additions, even across processes. Hits never scan.
    private async trim() {
        await this.checkDirectory();
        const entries: Entry[] = [];
        let size = 0;
        const items = (await fs.readdir(this.directory, { withFileTypes: true }))
            .filter(item => item.isFile() && (CACHE_NAME.test(item.name) || TEMP_NAME.test(item.name) || CLAIM_NAME.test(item.name)));
        const inspect = async (item: { name: string }) => {
            const file = path.join(this.directory, item.name);
            try {
                const stat = await fs.lstat(file);
                if (!stat.isFile()) return;
                if (!CACHE_NAME.test(item.name)) {
                    // Abandoned claims only protect a single deletion, never an export.
                    const expiry = CLAIM_NAME.test(item.name) ? 60_000 : 86_400_000;
                    if (Date.now() - stat.mtimeMs > expiry) await fs.unlink(file);
                    return;
                }
                size += stat.size;
                entries.push({ name: item.name, time: stat.mtimeMs, size: stat.size });
            } catch (error) { if (!missing(error)) throw error; }
        };
        // Bound outstanding metadata requests without paying for serial disk latency.
        for (let i = 0; i < items.length; i += 32) await Promise.all(items.slice(i, i + 32).map(inspect));
        if (entries.length <= MAX_ENTRIES && size <= MAX_BYTES) return;
        entries.sort((a, b) => a.time - b.time || a.name.localeCompare(b.name));
        while (entries.length > MAX_ENTRIES || size > MAX_BYTES) {
            const victim = entries.shift()!;
            size -= victim.size;
            await this.evict(victim);
        }
    }

    private async evict(victim: Entry) {
        // Windows can grant two rename or delete handles for one record.
        // Agree on one exclusive claim across processes before touching the victim.
        const claim = path.join(this.directory, ".cf-evict-" + victim.name);
        try { await fs.writeFile(claim, "", { flag: "wx", mode: 0o600 }); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
            throw error;
        }
        try {
            const file = path.join(this.directory, victim.name);
            const stat = await fs.lstat(file);
            if (!stat.isFile() || stat.mtimeMs !== victim.time || stat.size !== victim.size) return;
            await fs.unlink(file);
            this.stats.evicted++;
        } catch (error) { if (!missing(error)) throw error; }
        finally { await fs.unlink(claim).catch(error => { if (!missing(error)) throw error; }); }
    }

    private async store(key: string, record: Buffer) {
        await this.checkDirectory();
        const temporary = path.join(this.directory, `.cf-build-${randomUUID()}.tmp`);
        const handle = await fs.open(temporary, "wx", 0o600);
        try {
            try { await handle.writeFile(record); } finally { await handle.close(); }
            await fs.rename(temporary, path.join(this.directory, key + ".cf-cache"));
        } finally { await fs.unlink(temporary).catch(() => {}); }
        await this.trim();
    }
}
