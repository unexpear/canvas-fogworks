/**
 * @module AutomaticUpdates
 * @description Native desktop update delivery. Check a pinned HTTPS directory, prefer a signed delta and keep the current session intact.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { parseUpdateFeed, updateFeedUrl, type UpdateFeed } from "../core/export/ExportPresets";
import { checkSaveCompatibility, type SaveBuild } from "../electron/SaveCompatibility";
import { announcementFile, ANNOUNCEMENT_LIMIT, verifyAnnouncement, verifyDownload, type Download } from "../runtime/GameFeed";
import { UPDATE_LIMIT, type GameUpdate } from "../runtime/GameUpdate";
import { isGamePatch } from "../runtime/GamePatch";
import type { DesktopUpdates } from "./DesktopUpdates";

const { readBounded } = require("../electron/readBounded") as {
    readBounded(file: string, max: number, reason?: string): Promise<Buffer>
};
const PAUSED = "automatic-updates-off";
const { createProgressFile } = require("./progressFile");
const QUEUE = "next-launch";
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function readLocal(file: string, limit: number) {
    try {
        if (!(await fs.lstat(file)).isFile()) throw new Error("Expected a regular game update file.");
        return await readBounded(file, limit);
    } catch (error) { if (missing(error)) return null; throw error; }
}

/** Desktop main process only. Never follow redirects, pass credentials, or buffer an unbounded response. */
async function request(url: URL, limit: number, signal: AbortSignal, fetcher: typeof fetch, manifest = false) {
    // Electron and Node 24 implement AbortSignal.any. Our pinned DOM types predate it.
    const signals = AbortSignal as typeof AbortSignal & { any(signals: AbortSignal[]): AbortSignal };
    const response = await fetcher(url, { redirect: "error", credentials: "omit", cache: "no-store",
        headers: { "Accept-Encoding": "identity" },
        signal: signals.any([signal, AbortSignal.timeout(manifest ? 12000 : 90000)]) });
    const body = response.body;
    const length = response.headers.get("content-length");
    if (response.status !== 200 || !body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
        await body?.cancel();
        if (manifest && response.status === 404) return null;
        throw new Error("Game update unavailable or too large (HTTP " + response.status + ").");
    }
    const reader = body.getReader();
    const result = Buffer.alloc(limit);
    let received = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (received + value.byteLength > limit) throw new Error("Game update download exceeds its declared size.");
            result.set(value, received);
            received += value.byteLength;
        }
    } finally { await reader.cancel().catch(() => {}); }
    if (length !== null && received !== Number(length)) throw new Error("Incomplete game update download.");
    return result.subarray(0, received);
}

export type Delivery = { announcement: Buffer; bytes: Buffer; update: GameUpdate; patched: boolean };

export class AutomaticUpdates {
    private readonly feed: UpdateFeed;
    constructor(private readonly store: DesktopUpdates, config: UpdateFeed,
                private readonly bundled: () => Promise<SaveBuild>, private readonly fetcher = fetch) {
        this.feed = parseUpdateFeed(config);
    }

    private current() { return { ...this.store.original, ...this.store.current }; }

    private validate(announcement: Buffer, bytes: Buffer, patched: boolean): Delivery {
        const release = verifyAnnouncement(announcement, this.feed, this.current());
        verifyDownload(bytes, release.full);
        const update = this.store.inspect(bytes);
        if (release.gameId !== update.gameId || release.version !== update.version) {
            throw new Error("Game update content disagrees with its signed announcement.");
        }
        return { announcement, bytes, update, patched };
    }

    async download(signal: AbortSignal): Promise<Delivery | null> {
        const current = this.current();
        const folder = updateFeedUrl(this.feed);
        const url = (name: string) => new URL(name, folder);
        const announcement = await request(url(announcementFile(current.mode, current.gameId)),
            ANNOUNCEMENT_LIMIT, signal, this.fetcher, true);
        if (!announcement) return null;
        const release = verifyAnnouncement(announcement, this.feed, current);
        const file = async (item: Download) => {
            const bytes = await request(url(item.name), item.bytes, signal, this.fetcher);
            if (!bytes) throw new Error("Missing update file.");
            verifyDownload(bytes, item);
            return bytes;
        };
        if (release.patch && release.patch.bytes < release.full.bytes) {
            try {
                const patch = await file(release.patch);
                if (!isGamePatch(patch)) throw new Error("Invalid incremental patch.");
                const bytes = await this.store.expand(patch, this.bundled);
                return this.validate(announcement, bytes, true);
            } catch {
                // Only the signed full file from this same announcement may substitute for a damaged patch.
                signal.throwIfAborted();
            }
        }
        return this.validate(announcement, await file(release.full), false);
    }

    async enabled() {
        return !(await readLocal(join(await this.store.checkedDirectory(), PAUSED), 16));
    }

    async setEnabled(enabled: boolean) {
        const flag = join(await this.store.checkedDirectory(), PAUSED);
        if (enabled) {
            await fs.unlink(flag).catch(error => { if (!missing(error)) throw error; });
        } else {
            await fs.writeFile(flag, "off\n", { flag: "wx", mode: 0o600, flush: true })
                .catch(error => { if (error.code !== "EEXIST") throw error; });
            await this.discard();
        }
    }

    async discard() {
        await fs.unlink(join(await this.store.checkedDirectory(), QUEUE)).catch(error => { if (!missing(error)) throw error; });
    }

    /** A single rename publishes the signed announcement together with the reconstructed file. */
    async stage(delivery: Delivery, signal: AbortSignal) {
        const dir = await this.store.checkedDirectory();
        const temp = join(dir, ".download-" + randomUUID());
        const header = Buffer.alloc(4);
        header.writeUInt32LE(delivery.announcement.length);
        const handle = await fs.open(temp, "wx", 0o600);
        try {
            try {
                for (const part of [header, delivery.announcement, delivery.bytes]) await handle.writeFile(part);
                await handle.sync();
            } finally { await handle.close(); }
            if (!await this.enabled() || this.store.current.gameId !== delivery.update.fromGameId) {
                throw new Error("Automatic update cancelled.");
            }
            signal.throwIfAborted();
            await fs.rename(temp, join(dir, QUEUE));
        } finally { await fs.unlink(temp).catch(() => {}); }
    }

    /** Reverify even if offline. A stale, swapped or partially written download cannot activate. */
    async queued(): Promise<Delivery | null> {
        if (!await this.enabled()) return null;
        const data = await readLocal(join(await this.store.checkedDirectory(), QUEUE), UPDATE_LIMIT + ANNOUNCEMENT_LIMIT + 4);
        if (!data) return null;
        if (data.length < 4 || data.readUInt32LE(0) > ANNOUNCEMENT_LIMIT) throw new Error("Damaged queued update.");
        const end = 4 + data.readUInt32LE(0);
        return this.validate(data.subarray(4, end), data.subarray(end), false);
    }
}

/** Avoid switching an existing player to an empty progress slot without their confirmation. */
export async function needsSaveConfirmation(profile: string, update: GameUpdate, readCurrent: () => Promise<string | null>) {
    const dir = join(profile, "player-progress");
    try {
        const current = await readCurrent();
        const next = await createProgressFile(dir, update.gameId, {
            fromGameIds: update.migrations.map(m => m.fromGameId), preferredSaveSource: update.fromGameId
        }).read();
        if (next === null) return current !== null;
        const result = await checkSaveCompatibility(update.build, next);
        // An existing save in the new build's own slot takes priority. Never
        // silently switch between two different inherited sources.
        return result.kind !== "save" || !result.compatible ||
            (current !== null && result.fromGameId !== update.gameId && current !== next);
    } catch { return true; }
}
