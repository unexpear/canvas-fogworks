/**
 * @module AutomaticUpdates
 * @description Native desktop update delivery. Check a pinned HTTPS directory, prefer a signed delta and keep the current session intact.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { parseUpdateFeed, updateFeedUrl, type UpdateFeed } from "../core/export/ExportPresets";
import { waitUntil } from "../core/export/GameRollout";
import { checkSaveCompatibility, type SaveBuild } from "../electron/SaveCompatibility";
import { request, announcementFile, ANNOUNCEMENT_LIMIT, verifyAnnouncement, verifyDownload, type Announcement, type Download } from "../runtime/GameFeed";
import { UPDATE_LIMIT, type GameUpdate } from "../runtime/GameUpdate";
import { isGamePatch } from "../runtime/GamePatch";
import type { DesktopUpdates } from "./DesktopUpdates";
import { monitorId, readMonitor, type MonitorSnapshot } from "../runtime/RolloutMonitor";
const { verifyRollback } = require("../runtime/rollbackOrder");

const { readBounded } = require("../electron/readBounded") as {
    readBounded(file: string, max: number, reason?: string): Promise<Buffer>
};
const PAUSED = "automatic-updates-off";
const ACTIVATING = "automatic-update-starting";
const { createProgressFile } = require("./progressFile");
const QUEUE = "next-launch";
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function readLocal(file: string, limit: number) {
    try {
        if (!(await fs.lstat(file)).isFile()) throw new Error("Expected a regular game update file.");
        return await readBounded(file, limit);
    } catch (error) { if (missing(error)) return null; throw error; }
}

export type Delivery = { announcement: Buffer; bytes: Buffer; update: GameUpdate; patched: boolean };

/** Random per installation and channel. No machine identifiers, cookies or cohort headers. */
async function rolloutBucket(directory: string, gameId: string) {
    const path = join(directory, "rollout-seed");
    let seed = await readLocal(path, 32);
    if (!seed) {
        const generated = randomBytes(32);
        try {
            await fs.writeFile(path, generated, { flag: "wx", mode: 0o600, flush: true });
            seed = generated;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
            seed = await readLocal(path, 32);
        }
    }
    if (seed?.length !== 32) throw new Error("Invalid local rollout seed.");
    const hash = createHash("sha256").update(seed).update(gameId).digest();
    return Math.floor(hash.readUInt32LE(0) * 100 / 2 ** 32);
}

export class AutomaticUpdates {
    private readonly feed: UpdateFeed;
    rolloutStatus?: string;
    constructor(private readonly store: DesktopUpdates, config: UpdateFeed,
                private readonly bundled: () => Promise<SaveBuild>, private readonly fetcher = fetch) {
        this.feed = parseUpdateFeed(config);
    }

    private current() { return { ...this.store.original, ...this.store.current }; }

    /** A signed withdrawal is terminal for one release only. Retain the proof
     * through a crash or offline restart. Local filenames alone confer no authority. */
    private async status(release: Announcement, signal: AbortSignal) {
        const id = monitorId(release);
        const dir = await this.store.checkedDirectory();
        const name = join(dir, "withdrawn-" + id);
        const proof = await readLocal(name, 88).catch(() => null);
        if (proof && verifyRollback(this.feed.publicKey, id, proof.toString())) return { state: "rollback" as const };
        const result = await readMonitor(this.feed, release, signal, this.fetcher);
        signal.throwIfAborted();
        if (result.state === "rollback") {
            await this.store.checkedDirectory();
            await fs.writeFile(name, result.rollbackSignature!, { flag: "wx", mode: 0o600, flush: true }).catch(() => {});
        }
        return result;
    }

    /** Failure to reach the service must never downgrade an installed game.
     * An explicit in-session check can reach the feed even with automatic updates off. */
    async withdrawn(release: Announcement, manual = false, signal = new AbortController().signal) {
        try {
            if (!manual && !await this.enabled()) return false;
            const result = await this.status(release, signal);
            return result.state === "rollback";
        } catch {
            signal.throwIfAborted();
            return false;
        }
    }

    /** Repeat after a native confirmation dialog and on every queued launch.
     * A missing monitor can only defer a signed update, never disable it locally. */
    async admission(announcement: Buffer, signal = new AbortController().signal): Promise<boolean | MonitorSnapshot> {
        this.rolloutStatus = undefined;
        const release = verifyAnnouncement(announcement, this.feed, this.current());
        const plan = release.rollout;
        const now = Date.now();
        if (!plan) return true;
        const label = "v" + release.version + " · ";
        if (now < Date.parse(plan.stages[plan.stages.length - 1].at)) {
            const bucket = await rolloutBucket(await this.store.checkedDirectory(), release.gameId);
            const at = waitUntil(plan, bucket, now);
            if (at) {
                this.rolloutStatus = label + "Scheduled for " + new Date(at).toLocaleString();
                return false;
            }
        }
        if (!plan.monitor) return true;
        try {
            const monitor = await this.status(release, signal);
            signal.throwIfAborted();
            if (monitor.state === "active") return monitor;
            if (monitor.state === "rollback") {
                this.rolloutStatus = label + "Withdrawn by the publisher";
                await this.discard().catch(() => {});
            } else {
                this.rolloutStatus = label + "Rollout paused " +
                    (monitor.state === "automatic" ? "after startup failures" : "by the publisher") +
                    (monitor.resumeAt ? " · Retry after " + new Date(monitor.resumeAt).toLocaleString() : "");
            }
        } catch {
            signal.throwIfAborted();
            this.rolloutStatus = label + "Waiting for rollout status";
        }
        return false;
    }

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
        this.rolloutStatus = undefined;
        const current = this.current();
        const folder = updateFeedUrl(this.feed);
        const url = (name: string) => new URL(name, folder);
        const announcement = await request(url(announcementFile(current.mode, current.gameId)),
            ANNOUNCEMENT_LIMIT, signal, this.fetcher, true);
        if (!announcement) return null;
        if (!await this.admission(announcement, signal)) return null;
        signal.throwIfAborted();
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

    async activationPending() {
        return !!(await readLocal(join(await this.store.checkedDirectory(), ACTIVATING), 36));
    }

    async enabled() {
        const dir = await this.store.checkedDirectory();
        return !(await readLocal(join(dir, PAUSED), 16)) && !(await readLocal(join(dir, ACTIVATING), 36));
    }

    /** Disarm the queue before even trying the first frame. If the process
     * exits here, an explicit re-enable is required. A successful activation
     * may remove only its own temporary pause, never another player's choice. */
    async beginActivation() {
        const marker = join(await this.store.checkedDirectory(), ACTIVATING);
        const token = randomUUID();
        await fs.writeFile(marker, token, { flag: "wx", mode: 0o600, flush: true });
        await this.discard();
        return async () => {
            await this.store.checkedDirectory();
            if ((await readLocal(marker, 36))?.toString() === token) {
                await fs.unlink(marker).catch(error => { if (!missing(error)) throw error; });
            }
            return this.enabled();
        };
    }

    async setEnabled(enabled: boolean) {
        const dir = await this.store.checkedDirectory();
        const flag = join(dir, PAUSED);
        if (enabled) {
            if (await this.activationPending()) {
                await this.discard();
                await fs.unlink(join(dir, ACTIVATING)).catch(error => { if (!missing(error)) throw error; });
            }
            await fs.unlink(flag).catch(error => { if (!missing(error)) throw error; });
        } else {
            await fs.writeFile(flag, "off\n", { flag: "wx", mode: 0o600, flush: true })
                .catch(error => { if (error.code !== "EEXIST") throw error; });
            await this.discard();
            await fs.unlink(join(dir, ACTIVATING)).catch(error => { if (!missing(error)) throw error; });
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
        this.rolloutStatus = undefined;
        if (!await this.enabled()) return null;
        const data = await readLocal(join(await this.store.checkedDirectory(), QUEUE), UPDATE_LIMIT + ANNOUNCEMENT_LIMIT + 4);
        if (!data) return null;
        if (data.length < 4 || data.readUInt32LE(0) > ANNOUNCEMENT_LIMIT) throw new Error("Damaged queued update.");
        const end = 4 + data.readUInt32LE(0);
        const announcement = data.subarray(4, end);
        // A restored profile or corrected system clock can move a queued build back outside its window.
        if (!await this.admission(announcement)) return null;
        return this.validate(announcement, data.subarray(end), false);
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
