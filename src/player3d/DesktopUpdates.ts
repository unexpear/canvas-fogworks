/**
 * @module DesktopUpdates
 * @description Transactional per-game update slots for the desktop player. A candidate must start before it can become current.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { parseUpdateFeed, type UpdateFeed } from "../core/export/ExportPresets";
import { compareGameVersions, readGameUpdate, UPDATE_LIMIT, type GameUpdate } from "../runtime/GameUpdate";
import { applyGamePatch, isGamePatch } from "../runtime/GamePatch";
import type { SaveBuild } from "../electron/SaveCompatibility";
import { stageTrial, trialState, TRIAL } from "./UpdateTrial";
import { ANNOUNCEMENT_LIMIT, verifyAnnouncement, verifyDownload, type Announcement } from "../runtime/GameFeed";
const { readBounded } = require("../electron/readBounded") as { readBounded(file: string, max: number, message: string): Promise<Buffer> };

export type Release = { gameId: string; version: string };
type Original = Release & { mode: "2d" | "3d"; title: string };
type Open<T> = (update: GameUpdate | null) => Promise<T>;
type Candidate = { bytes: Buffer; update: GameUpdate | null; announcement?: Buffer; monitored?: Announcement };
type Withdrawn = (release: Announcement) => Promise<boolean>;
const ORIGINAL = Buffer.from("canvas-fogworks-bundled-game-v1\n");
const NAME = "content.cfupdate";
const RECEIPT = "signed-release.json";
const FALLBACK = "previous-release";
const slot = (id: number) => "release-" + String(id).padStart(9, "0");

async function realDirectory(dir: string) {
    if (!(await fs.lstat(dir)).isDirectory()) throw new Error("The game update folder is missing or redirected.");
}

export async function readUpdateFile(file: string) {
    if (!(await fs.lstat(file)).isFile()) throw new Error("Select a regular game update file.");
    return readBounded(file, UPDATE_LIMIT, "The game update exceeds the file limit.");
}

/** A slot's payload and fallback are immutable once published. The optional
 * health marker is cleared on confirmation. A new, nonempty directory makes
 * each update visible together and excludes competing writers for that
 * generation. Player saves never live under this root. */
export class DesktopUpdates {
    readonly directory: string;
    private readonly parent: string;
    private head = 0;
    private selected = 0;
    private active: Release;
    private monitored?: Announcement;
    private readonly feed?: UpdateFeed;
    private busy = false;
    private recovering = false;
    private confirmation?: () => void;

    constructor(profile: string, readonly original: Original, channel?: UpdateFeed) {
        const { title, mode, gameId, version } = original;
        // Preserve existing offline installs. Separately signed channels must
        // never inherit each other's installed, queued or rollback releases.
        const identity = [title, mode, gameId, version];
        if (channel) {
            this.feed = parseUpdateFeed(channel);
            const { url, publicKey, channel: selected } = this.feed;
            identity.push(url, publicKey);
            if (selected) identity.push(selected);
        }
        const id = createHash("sha256").update(JSON.stringify(identity)).digest("hex");
        this.parent = join(profile, "game-updates-v1");
        this.directory = join(this.parent, id);
        this.active = original;
    }

    get current(): Release { return this.active; }
    get currentRollout() { return this.monitored; }
    get confirmStartup() { return this.confirmation; }

    private async slots(create = false) {
        for (const dir of [this.parent, this.directory]) {
            if (create) {
                try { await fs.mkdir(dir, { mode: 0o700 }); }
                catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
            }
            try { await realDirectory(dir); }
            catch (error) {
                if (!create && (error as NodeJS.ErrnoException).code === "ENOENT") return [];
                throw error;
            }
        }
        return (await fs.readdir(this.directory)).filter(name => /^release-\d{9}$/.test(name))
            .map(name => Number(name.slice(8))).filter(Boolean).sort((a, b) => b - a);
    }

    private read(bytes: Buffer): GameUpdate {
        const update = readGameUpdate(bytes);
        if (update.title !== this.original.title || update.mode !== this.original.mode) {
            throw new Error("This update is for a different game or player mode.");
        }
        if (compareGameVersions(update.version, this.original.version) <= 0) {
            throw new Error("The update must be newer than the bundled game.");
        }
        return update;
    }

    inspect(bytes: Buffer) {
        const update = this.read(bytes);
        if (update.fromGameId !== this.active.gameId) throw new Error("This update requires a different starting build. Check the game ID.");
        if (compareGameVersions(update.version, this.active.version) <= 0) throw new Error("Choose a newer game version. Use Roll back for older versions.");
        return update;
    }

    // Only a verified delivery can enroll this slot in fleet rollback. Bind the
    // original signed full file even when the transfer used an incremental patch.
    private signedCandidate(bytes: Buffer, update: GameUpdate, announcement: Buffer): Candidate {
        if (!this.feed) throw new Error("The installed game has no signed feed.");
        const monitored = verifyAnnouncement(announcement, this.feed, { ...this.original, gameId: update.fromGameId });
        if (!monitored.rollout?.monitor || monitored.gameId !== update.gameId || monitored.version !== update.version)
            throw new Error("The monitored release does not match this update.");
        verifyDownload(bytes, monitored.full);
        return { bytes, update, announcement: Buffer.from(announcement), monitored };
    }

    private async load(id: number): Promise<Candidate> {
        if (!id) return { bytes: ORIGINAL, update: null };
        const dir = join(this.directory, slot(id));
        await realDirectory(dir);
        const bytes = await readUpdateFile(join(dir, NAME));
        const update = bytes.equals(ORIGINAL) ? null : this.read(bytes);
        if (this.feed && update) {
            const receipt = join(dir, RECEIPT);
            const stat = await fs.lstat(receipt).catch(error => {
                if (error.code !== "ENOENT") throw error;
            });
            if (stat) {
                if (!stat.isFile()) throw new Error("Invalid installed announcement.");
                return this.signedCandidate(bytes, update, await readBounded(receipt, ANNOUNCEMENT_LIMIT, "Invalid installed announcement."));
            }
        }
        return { bytes, update };
    }

    private select(id: number, update: GameUpdate | null, monitored?: Announcement) {
        this.selected = id;
        this.monitored = monitored;
        const { version, gameId } = update ?? this.original;
        this.active = { version, gameId };
    }

    /** A rollback never points back to the rejected build. A missing or damaged
     * pointer also defaults to the bundle, even if cleanup was interrupted. */
    private async fallback(id: number, slots: number[]) {
        const prior = slots.find(n => n < id);
        if (!prior) return 0;
        const dir = join(this.directory, slot(id));
        try {
            await realDirectory(dir);
            const path = join(dir, FALLBACK);
            if (!(await fs.lstat(path)).isFile()) return 0;
            return (await readBounded(path, 32, "Invalid previous version.")).toString() === slot(prior) ? prior : 0;
        } catch { return 0; }
    }

    /** Try the latest commit, the retained working version, then the immutable
     * bundled game. A private stage from an interrupted update is never opened. */
    async start<T>(open: Open<T>, pauseUpdates?: () => Promise<void>, withdrawn?: Withdrawn) {
        const warnings: string[] = [];
        const slots = await this.slots().catch(error => {
            warnings.push(error.message);
            return [];
        });
        this.head = slots[0] ?? 0;
        if (!this.head) {
            this.select(0, null);
            return { player: await open(null), warnings };
        }
        const state = await trialState(join(this.directory, slot(this.head))).catch(() => "interrupted");
        if (state === "live") throw new Error("Another window is checking this game update. Try again shortly.");
        if (state === "confirmed") {
            const candidate = await this.load(this.head).catch(error => { warnings.push(error.message); });
            if (candidate) {
                const { update, monitored } = candidate;
                if (monitored && withdrawn) {
                    const recalled = await withdrawn(monitored);
                    // Never present a withdrawn build, or supersede a concurrently
                    // installed update while the monitor request was outstanding.
                    await this.snapshot();
                    if (recalled) return this.restore(slots, open, warnings, pauseUpdates, true, monitored, withdrawn);
                }
                try {
                    const player = await open(update);
                    this.select(this.head, update, monitored);
                    return { player, warnings };
                } catch (error) {
                    warnings.push(error instanceof Error ? error.message : String(error));
                }
            }
        } else warnings.push("The previous launch ended before the updated game finished its startup checks.");
        return this.restore(slots, open, warnings, pauseUpdates, state === "interrupted", undefined, withdrawn);
    }

    /** The same fallback path handles renderer failures and interrupted desktop
     * processes. Pause delivery before committing a rollback so a crash cannot
     * create an install-fail-download loop. Never open the failed candidate. */
    async recover<T>(open: Open<T>, reason: string, pauseUpdates?: () => Promise<void>, withdrawn?: Withdrawn) {
        if (!this.confirmation || this.busy) throw new Error("The update being checked has changed.");
        this.confirmation = undefined;
        this.recovering = true;
        try {
            return await this.restore(await this.snapshot(), open, [reason], pauseUpdates, true, undefined, withdrawn);
        } finally { this.recovering = false; }
    }

    private async restore<T>(slots: number[], open: Open<T>, warnings: string[],
                             pauseUpdates?: () => Promise<void>, persist = false,
                             recalled?: Announcement, withdrawn?: Withdrawn) {
        const previous = await this.fallback(this.head, slots);
        for (const id of previous ? [previous, 0] : [0]) {
            let candidate: Candidate;
            let player: T;
            try {
                candidate = await this.load(id);
                if (id && recalled && candidate.update?.gameId !== recalled.fromGameId)
                    throw new Error("The retained game is not the expected predecessor.");
                if (candidate.monitored && await withdrawn?.(candidate.monitored))
                    throw new Error("The previous release was also withdrawn. Using the bundled game.");
                player = await open(candidate.update);
            } catch (error) {
                if (!id) throw error;
                warnings.push(error instanceof Error ? error.message : String(error));
                continue;
            }
            this.select(id, candidate.update, candidate.monitored);
            if (persist || pauseUpdates) {
                try {
                    // For a signed withdrawal the cached proof prevents a retry.
                    // Leave checking enabled until the fallback has committed,
                    // so a process interruption cannot strand the withdrawn build.
                    if (!recalled) await pauseUpdates?.();
                    // The fallback already reached its first frame. Keep that
                    // window alive even if storage no longer accepts writes.
                    await this.activate(candidate, async () => null, true);
                    if (recalled) await pauseUpdates?.();
                } catch (error) {
                    warnings.push("Could not save rollback. " + (error instanceof Error ? error.message : String(error)));
                }
            }
            return { player, warnings, rolledBack: true, recalled: recalled?.version };
        }
        throw new Error("Cannot start the bundled game.");
    }

    private async snapshot() {
        const slots = await this.slots(true);
        if ((slots[0] ?? 0) !== this.head) throw new Error("Another game window changed the installed version. Restart to continue.");
        return slots;
    }

    /** Recheck ownership and generation after network waits or a native dialog. */
    async checkedDirectory() {
        await this.snapshot();
        return this.directory;
    }

    /** Patches are transport files only. Keep complete releases on disk, so
     * rollback and recovery never require the network or a delta chain. */
    async expand(input: Buffer, bundled: () => Promise<SaveBuild>) {
        if (!isGamePatch(input)) return input;
        await this.snapshot();
        const { update } = await this.load(this.selected);
        if ((update ?? this.original).gameId !== this.current.gameId) throw new Error("The installed build changed.");
        return applyGamePatch(update ? update.build : await bundled(), input);
    }

    async install<T extends { destroy(): void }>(bytes: Buffer, open: Open<T>, options: { checkStartup?: boolean; monitored?: Buffer } = {}) {
        if (this.recovering) throw new Error("Automatic rollback is already in progress.");
        if (this.confirmation) throw new Error("Wait for the current game update to finish its startup checks.");
        const update = this.inspect(bytes);
        const candidate = options.monitored ? this.signedCandidate(bytes, update, options.monitored) : { bytes, update };
        return this.activate(candidate, open, false, options.checkStartup);
    }

    async previous(withdrawn?: Withdrawn): Promise<Release> {
        if (this.active.version === this.original.version) throw new Error("The bundled version is already active.");
        const id = await this.fallback(this.selected, await this.snapshot());
        if (id) {
            const { update, monitored } = await this.load(id).catch(() => ({ update: null, monitored: undefined }));
            if (monitored && await withdrawn?.(monitored)) return this.original;
            if (update && compareGameVersions(update.version, this.active.version) < 0) {
                return { gameId: update.gameId, version: update.version };
            }
        }
        return this.original;
    }

    async rollback<T extends { destroy(): void }>(target: Release, open: Open<T>) {
        if (this.recovering) throw new Error("Automatic rollback is already in progress.");
        if (this.active.version === this.original.version) throw new Error("The bundled version is already active.");
        const id = target.version === this.original.version ? 0 : await this.fallback(this.selected, await this.snapshot());
        const candidate = await this.load(id);
        const release = candidate.update ?? this.original;
        if (target.gameId !== release.gameId || target.version !== release.version ||
            compareGameVersions(release.version, this.active.version) >= 0) throw new Error("The rollback target changed.");
        return this.activate(candidate, open, true);
    }

    private async activate<T extends { destroy(): void } | null>(candidate: Candidate, open: Open<T>, rollback = false, checkStartup = false) {
        if (this.busy) throw new Error("An update is already in progress.");
        this.busy = true;
        let stage: string | undefined;
        let player: T | undefined;
        try {
            const slots = await this.snapshot();
            const next = this.head + 1;
            if (next > 999999999) throw new Error("Game update history is full.");
            stage = await fs.mkdtemp(join(this.directory, ".pending-"));
            const retained = rollback ? 0 : this.selected;
            if (retained) await fs.writeFile(join(stage, FALLBACK), slot(retained), { flag: "wx", mode: 0o600, flush: true });
            if (candidate.announcement) await fs.writeFile(join(stage, RECEIPT), candidate.announcement,
                { flag: "wx", mode: 0o600, flush: true });
            const file = join(stage, NAME);
            const handle = await fs.open(file, "wx", 0o600);
            try { await handle.writeFile(candidate.bytes); await handle.sync(); }
            finally { await handle.close(); }
            if (!(await readUpdateFile(file)).equals(candidate.bytes)) throw new Error("Game update verification failed.");
            player = await open(candidate.update);
            const destination = join(this.directory, slot(next));
            const healthy = checkStartup ? await stageTrial(stage, destination) : undefined;
            await this.snapshot();
            await fs.rename(stage, destination);
            stage = undefined;
            this.head = next;
            this.select(next, candidate.update, candidate.monitored);
            this.confirmation = healthy && (() => {
                if (this.head !== next || !this.confirmation) return;
                healthy();
                this.confirmation = undefined;
            });
            // Only reclaim our own named files. Unexpected files and redirected
            // directories stay untouched. A cleanup failure cannot undo a commit.
            for (const id of slots) {
                if (id === retained) continue;
                const dir = join(this.directory, slot(id));
                try {
                    await realDirectory(dir);
                    await fs.unlink(join(dir, NAME));
                    await fs.unlink(join(dir, FALLBACK)).catch(() => {});
                    await fs.unlink(join(dir, TRIAL)).catch(() => {});
                    await fs.unlink(join(dir, RECEIPT)).catch(() => {});
                    await fs.rmdir(dir);
                } catch { /* A later update can retry cleanup. */ }
            }
            return player;
        } catch (error) {
            player?.destroy();
            throw error;
        } finally {
            if (stage) {
                await fs.unlink(join(stage, FALLBACK)).catch(() => {});
                await fs.unlink(join(stage, TRIAL)).catch(() => {});
                await fs.unlink(join(stage, RECEIPT)).catch(() => {});
                await fs.unlink(join(stage, NAME)).catch(() => {});
                await fs.rmdir(stage).catch(() => {});
            }
            this.busy = false;
        }
    }
}
