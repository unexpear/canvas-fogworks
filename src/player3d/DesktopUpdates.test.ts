/**
 * @module DesktopUpdates.test
 * @description Private desktop game update and rollback lifecycles, save isolation, recovery and competing installs.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync,
    truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameHtml } from "../core/export/GameExport";
import { worldFrom } from "../core/runtime/World";
import { collectGamePackage, externalizePackageStreams } from "../electron/GamePackageExport";
import { createGameUpdate, readBundledGame, readGameUpdate, renderGameUpdate, UPDATE_LIMIT, type GameUpdate } from "../runtime/GameUpdate";
import { captureProgress2D, restoreProgress2D, serializeProgress } from "../runtime/PlayerProgress";
import { adoptProgress } from "../runtime/SaveMigration";
import { DesktopUpdates, readUpdateFile, type Release } from "./DesktopUpdates";
import { AutomaticUpdates } from "./AutomaticUpdates";
import { TRIAL } from "./UpdateTrial";
const { createProgressFile } = require("./progressFile");

const identity = { title: "Game update test", version: "1.0.0", mode: "2d" as const };
function build(name: string, previous?: string) {
    const doc = gameReference();
    doc.metadata.project_name = name;
    const migrations = previous ? { saveMigrations: [{ fromGameId: previous, versions: [5] }] } : {};
    const levels = { level0: { content: serializeDocument(doc), links: {} } };
    return { mode: "2d" as const, game: { entry: "level0", levels, ...migrations } };
}
const template = gameHtml(build("First").game, "AA==");
const original = { ...identity, gameId: readBundledGame(template, "2d").gameId };
function release(from: Release, version: string, title = identity.title) {
    const bytes = createGameUpdate({ title, version, fromGameId: from.gameId, build: build(version, from.gameId) });
    return { bytes, version, gameId: readGameUpdate(bytes).gameId };
}
const second = release(original, "1.2.0");
const third = release(second, "1.10.0");
const fourth = release(third, "2.0.0");

let profile: string, store: DesktopUpdates;
beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), "fogworks-updates-"));
    store = new DesktopUpdates(profile, original);
});
afterEach(() => rmSync(profile, { recursive: true, force: true, maxRetries: 3 }));

function slots() {
    return readdirSync(store.directory).filter(name => /^release-\d+$/.test(name)).sort()
        .map(name => join(store.directory, name, "content.cfupdate"));
}

async function open(update: GameUpdate | null) {
    const html = update ? renderGameUpdate(template, update) : template;
    const { gameId } = readBundledGame(html, "2d");
    expect(gameId).toBe((update ?? original).gameId);
    return { gameId, destroy: jest.fn() };
}

async function restart() {
    store = new DesktopUpdates(profile, original);
    return store.start(open);
}

test("three updates, restarts and two rollbacks preserve the original slot and independent user progress", async () => {
    const saves = join(profile, "player-progress");
    const save = (id: string) => serializeProgress(captureProgress2D(worldFrom(gameReference()), id, "level0", "player"));
    const initial = save(original.gameId);
    await createProgressFile(saves, original.gameId).write(initial);
    expect((await store.start(open)).player.gameId).toBe(original.gameId);
    expect(existsSync(store.directory)).toBe(false);
    await expect(store.previous()).rejects.toThrow(/already active/i);
    for (const current of [second, third, fourth]) {
        const update = store.inspect(current.bytes);
        expect((await store.install(current.bytes, open)).gameId).toBe(current.gameId);
        const slot = createProgressFile(saves, current.gameId, { fromGameIds: update.migrations.map(m => m.fromGameId) });
        const old = await slot.read();
        expect(JSON.parse(old).gameId).toBe(update.fromGameId);
        const progress = adoptProgress(old, current.gameId, "2d", update.migrations);
        expect(() => restoreProgress2D(gameReference(), progress)).not.toThrow();
        await slot.write(save(current.gameId));
        expect((await restart()).warnings).toEqual([]);
        expect(store.current).toEqual({ version: current.version, gameId: current.gameId });
    }
    expect(slots()).toHaveLength(2);
    for (const target of [third, original]) {
        const previous = await store.previous();
        expect(previous.gameId).toBe(target.gameId);
        await store.rollback(previous, open);
        expect((await restart()).player.gameId).toBe(target.gameId);
    }
    expect(await createProgressFile(saves, original.gameId).read()).toBe(initial);
    for (const id of [second.gameId, third.gameId, fourth.gameId]) {
        expect(await createProgressFile(saves, id).read()).toBe(save(id));
    }
    await store.install(second.bytes, open);
    expect((await restart()).player.gameId).toBe(second.gameId);
});

test("the current build, game, mode and numeric version are checked before a new window can open", async () => {
    await store.start(open);
    const candidate = jest.fn(open);
    await expect(store.install(release(original, "1.1.0", "Other game").bytes, candidate)).rejects.toThrow(/different game/);
    await expect(store.install(third.bytes, candidate)).rejects.toThrow(/starting build/);
    await expect(store.install(release(original, "0.9.0").bytes, candidate)).rejects.toThrow(/newer/);
    const spatial = new DesktopUpdates(profile, { ...original, mode: "3d" });
    await expect(spatial.install(second.bytes, candidate)).rejects.toThrow(/mode/);
    expect(spatial.directory).not.toBe(store.directory);
    expect(new DesktopUpdates(profile, { ...original, title: "Other" }).directory).not.toBe(store.directory);
    expect(new DesktopUpdates(profile, { ...original, version: "1.0.1" }).directory).not.toBe(store.directory);
    await store.install(second.bytes, open);
    await store.install(third.bytes, open);
    await expect(store.install(release(third, "1.9.1").bytes, candidate)).rejects.toThrow(/newer/);
    await expect(store.rollback({ ...second, gameId: "0".repeat(64) }, candidate)).rejects.toThrow(/rollback target changed/i);
    expect(candidate).not.toHaveBeenCalled();
    expect((await restart()).player.gameId).toBe(third.gameId);
});

test("an update that fails to start stays private and a crash before publication leaves the live game intact", async () => {
    await store.install(second.bytes, open);
    const fail = async () => { throw new Error("Entry level failed"); };
    await expect(store.install(third.bytes, fail)).rejects.toThrow(/Entry level/);
    await expect(store.rollback(original, fail)).rejects.toThrow(/Entry level/);
    expect(readdirSync(store.directory)).toHaveLength(1);
    const stage = join(store.directory, ".pending-crash");
    mkdirSync(stage);
    writeFileSync(join(stage, "content.cfupdate"), third.bytes);
    expect((await restart()).player.gameId).toBe(second.gameId);
    await store.install(third.bytes, open);
    await store.install(fourth.bytes, open);
    expect(readFileSync(join(stage, "content.cfupdate")).equals(third.bytes)).toBe(true);
    expect(slots()).toHaveLength(2);
});

test("a corrupt current slot reopens the retained version and permits a clean replacement", async () => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open);
    const [good, bad] = slots();
    truncateSync(bad, 128);
    const recovered = await restart();
    expect(recovered.warnings).toHaveLength(1);
    expect(recovered.player.gameId).toBe(second.gameId);
    await store.install(third.bytes, open);
    expect(readFileSync(good).equals(second.bytes)).toBe(true);
    expect(existsSync(bad)).toBe(false);
    const stopped = new DesktopUpdates(profile, original);
    const fallback = await stopped.start(async update => {
        if (update) throw new Error("Cannot render this game.");
        return open(update);
    });
    expect(fallback.player.gameId).toBe(original.gameId);
    expect(fallback.warnings).toHaveLength(2);
});

test.each([second, original])("damaged rollback to $version cannot restart the discarded update", async target => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open);
    const rejected = slots()[1];
    await store.rollback(target, open);
    expect(existsSync(rejected)).toBe(false);
    // Even if a crash left the rejected slot behind, it is not a fallback.
    mkdirSync(dirname(rejected));
    writeFileSync(rejected, third.bytes);
    truncateSync(slots()[1], 1);
    const result = await restart();
    expect(result.warnings).toHaveLength(1);
    expect(result.player.gameId).toBe(original.gameId);
});

test("the current save wins, then the immediate predecessor if explicitly permitted, then older saves", async () => {
    const saves = join(profile, "player-progress");
    await createProgressFile(saves, original.gameId).write("original");
    await createProgressFile(saves, second.gameId).write("second");
    const slot = (fromGameIds: string[]) => createProgressFile(saves, third.gameId,
        { fromGameIds, preferredSaveSource: second.gameId });
    expect(await slot([original.gameId]).read()).toBe("original");
    const current = slot([original.gameId, second.gameId]);
    expect(await current.read()).toBe("second");
    await current.write("current");
    expect(await current.read()).toBe("current");
});

test("the immutable bundled release remains available if the retained version is missing", async () => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open);
    rmSync(slots()[0]);
    const target = await store.previous();
    expect(target.gameId).toBe(original.gameId);
    await store.rollback(target, open);
    expect((await restart()).player.gameId).toBe(original.gameId);
});

test("a stale installer discards its candidate if another app commits while it is starting", async () => {
    const other = new DesktopUpdates(profile, original);
    await store.start(open);
    await other.start(open);
    const alternative = release(original, "1.4.0");
    const destroyed = jest.fn();
    await expect(store.install(second.bytes, async () => {
        await expect(store.install(second.bytes, open)).rejects.toThrow(/in progress/);
        await other.install(alternative.bytes, open);
        return { destroy: destroyed };
    })).rejects.toThrow(/Another game window/);
    expect(destroyed).toHaveBeenCalledTimes(1);
    expect(readdirSync(store.directory)).toHaveLength(1);
    await expect(store.install(second.bytes, open)).rejects.toThrow(/Another game window/);
    expect((await restart()).player.gameId).toBe(alternative.gameId);
});

test("two windows committing the same generation produce one complete winner", async () => {
    const other = new DesktopUpdates(profile, original);
    const alternative = release(original, "1.1.0");
    let bothReady!: () => void;
    const ready = new Promise<void>(resolve => { bothReady = resolve; });
    const destroy = jest.fn();
    const start = jest.fn(async () => {
        if (start.mock.calls.length === 2) bothReady();
        await ready;
        return { destroy };
    });
    const results = await Promise.allSettled([store.install(second.bytes, start), other.install(alternative.bytes, start)]);
    expect(results.filter(item => item.status === "fulfilled")).toHaveLength(1);
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(readdirSync(store.directory)).toHaveLength(1);
    const winner = results[0].status === "fulfilled" ? second : alternative;
    expect(readFileSync(slots()[0]).equals(winner.bytes)).toBe(true);
    expect((await restart()).player.gameId).toBe(winner.gameId);
});

test("a missing streamed buffer blocks activation even if the outer file checksum is valid", async () => {
    const file = resolve(__dirname, "../../reference-projects/animated-3d.vde");
    const serialized = await collectGamePackage(file, readFileSync(file, "utf8"));
    const gameId = createHash("sha256").update(serialized).digest("hex");
    const spatial = new DesktopUpdates(profile, { ...original, gameId, mode: "3d" });
    const build = { mode: "3d" as const, ...externalizePackageStreams(serialized) };
    const bytes = createGameUpdate({ title: original.title, version: "1.1.0", fromGameId: gameId, build });
    const truncated = bytes.subarray(0, bytes.length - 1);
    createHash("sha256").update(truncated.subarray(41)).digest().copy(truncated, 9);
    const candidate = jest.fn(open);
    await expect(spatial.install(truncated, candidate)).rejects.toThrow(/stream/);
    expect(candidate).not.toHaveBeenCalled();
    expect(existsSync(spatial.directory)).toBe(false);
});

test("an update under observation can be confirmed, rolled back or superseded without stale acknowledgements", async () => {
    await store.install(second.bytes, open, { checkStartup: true });
    const check = store.confirmStartup!;
    const marker = join(dirname(slots()[0]), TRIAL);
    expect(existsSync(marker)).toBe(true);
    await expect(new DesktopUpdates(profile, original).start(open)).rejects.toThrow(/Another window/);
    await expect(store.install(third.bytes, open)).rejects.toThrow(/startup checks/);
    check();
    expect(store.confirmStartup).toBeUndefined();
    expect(existsSync(marker)).toBe(false);
    expect((await restart()).player.gameId).toBe(second.gameId);
    await store.install(third.bytes, open, { checkStartup: true });
    const old = store.confirmStartup!;
    await store.rollback(await store.previous(), open);
    await store.install(third.bytes, open, { checkStartup: true });
    const next = store.confirmStartup!;
    old();
    expect(store.confirmStartup).toBe(next);
    next();
    await expect(store.recover(open, "late failure")).rejects.toThrow(/changed/);
    expect((await restart()).player.gameId).toBe(third.gameId);
});

test("a renderer failure restores the last working build, pauses delivery and never reopens the rejected game", async () => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open, { checkStartup: true });
    const failed = slots()[1];
    const saves = join(profile, "player-progress");
    await createProgressFile(saves, second.gameId).write("before");
    await createProgressFile(saves, third.gameId).write("after");
    const pause = jest.fn(async () => { expect(existsSync(failed)).toBe(true); });
    const launch = jest.fn(open);
    const result = await store.recover(launch, "renderer stopped", pause);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(result.player.gameId).toBe(second.gameId);
    expect(result.warnings).toEqual(["renderer stopped"]);
    expect(existsSync(failed)).toBe(false);
    expect(launch).toHaveBeenCalledTimes(1);
    const clean = await restart();
    expect(clean.warnings).toEqual([]);
    expect(clean.player.gameId).toBe(second.gameId);
    expect((await store.previous()).gameId).toBe(original.gameId);
    expect(await createProgressFile(saves, second.gameId).read()).toBe("before");
    expect(await createProgressFile(saves, third.gameId).read()).toBe("after");
});

test.each(["interrupted", "missing previous", "bad marker"])("recover an unconfirmed install after %s", async cause => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open, { checkStartup: true });
    const [prior, latest] = slots();
    const file = join(dirname(latest), TRIAL);
    writeFileSync(file, cause === "bad marker" ? "bad data" : "1234");
    if (cause === "missing previous") rmSync(prior);
    const signal = jest.spyOn(process, "kill").mockImplementation(() => {
        throw Object.assign(new Error("dead"), { code: "ESRCH" });
    });
    const pause = jest.fn(async () => {});
    const launch = jest.fn(open);
    const target = cause === "missing previous" ? original : second;
    try {
        const recovered = await new DesktopUpdates(profile, original).start(launch, pause);
        expect(recovered.player.gameId).toBe(target.gameId);
        expect(recovered.warnings[0]).toMatch(/previous launch/);
        if (cause === "bad marker") expect(signal).not.toHaveBeenCalled();
        else expect(signal).toHaveBeenCalledWith(1234, 0);
    } finally { signal.mockRestore(); }
    expect(launch).toHaveBeenCalledTimes(1);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(existsSync(latest)).toBe(false);
    const clean = await restart();
    expect(clean.warnings).toEqual([]);
    expect(clean.player.gameId).toBe(target.gameId);
});

test("failure to save a rollback leaves the recovery marker and still opens the bundled version", async () => {
    await store.install(second.bytes, open, { checkStartup: true });
    const file = join(dirname(slots()[0]), TRIAL);
    const result = await store.recover(open, "failed", async () => { throw new Error("full disk"); });
    expect(result.player.gameId).toBe(original.gameId);
    expect(result.warnings.join(" ")).toMatch(/full disk/);
    expect(existsSync(file)).toBe(true);
    expect(store.confirmStartup).toBeUndefined();
});

test("an early crash and recovery in one channel cannot replace a second live trial", async () => {
    const channel = (name: string) => new DesktopUpdates(profile, original, {
        url: "https://games.example.org/", publicKey: "MCowBQYDK2VwAyEA" + "A".repeat(43) + "=", channel: name
    });
    const stable = channel("stable"), beta = channel("beta");
    await stable.install(second.bytes, open, { checkStartup: true });
    await beta.install(second.bytes, open, { checkStartup: true });
    const crash = stable.recover(open, "crash");
    await expect(stable.recover(open, "duplicate")).rejects.toThrow(/changed/);
    await expect(stable.install(third.bytes, open)).rejects.toThrow(/in progress/);
    expect((await crash).player.gameId).toBe(original.gameId);
    await expect(channel("beta").start(open)).rejects.toThrow(/Another window/);
    beta.confirmStartup!();
    expect((await channel("beta").start(open)).player.gameId).toBe(second.gameId);
    expect((await channel("stable").start(open)).player.gameId).toBe(original.gameId);
});

test("a later failed launch of an acknowledged update permanently restores the working version", async () => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open, { checkStartup: true });
    store.confirmStartup!();
    const next = new DesktopUpdates(profile, original);
    const pause = jest.fn(async () => {});
    const restored = await next.start(async candidate => {
        if (candidate?.gameId === third.gameId) throw new Error("unusable release");
        return open(candidate);
    }, pause);
    expect(restored.warnings).toEqual(["unusable release"]);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(restored.player.gameId).toBe(second.gameId);
    expect((await restart()).player.gameId).toBe(second.gameId);
});

test("the native player disarms the queue before opening an automatic update and keeps the old window on failure", async () => {
    const { prepareGameUpdate } = await import("../electron/GameUpdateExport");
    const signingKey = join(profile, "signing.cfkey");
    const feed = { url: "https://games.example.org/", publicKey: await require("../electron/updateKeys").createUpdateKey(signingKey) };
    const html = join(profile, "game.html");
    writeFileSync(html, template);
    const prepared = await prepareGameUpdate(build("next"), { title: original.title, version: "1.1.0", updates: feed },
        original.gameId, { signingKey });
    store = new DesktopUpdates(profile, original, feed);
    const online = new AutomaticUpdates(store, feed, async () => build("First"));
    await online.stage({
        announcement: prepared.files.find(file => file.filename.endsWith(".json"))!.bytes,
        bytes: prepared.bytes, update: readGameUpdate(prepared.bytes), patched: false
    }, new AbortController().signal);
    const originalWindow = {
        webContents: { setBackgroundThrottling: jest.fn(), executeJavaScript: async () => true },
        isDestroyed: () => false, setMenu: jest.fn(), setAutoHideMenuBar: jest.fn(), setMenuBarVisibility: jest.fn(), destroy: jest.fn()
    };
    const messages = jest.fn();
    let attempts = 0, paused = false;
    const createGameWindow = async (_: string, options: { page?: string }) => {
        if (!options.page) return originalWindow;
        attempts++;
        paused = !await online.enabled() && !existsSync(join(store.directory, "next-launch"));
        throw new Error("Cannot present this game");
    };
    jest.doMock("electron", () => ({ dialog: { showMessageBox: messages }, Menu: { buildFromTemplate: jest.fn() } }));
    jest.doMock("./desktopWindow", () => ({ createGameWindow, readWindowProgress: async () => null }));
    try {
        const { launchDesktopGame } = require("./updateMenu");
        const launch = () => launchDesktopGame({ ...original, html, profile, updateFeed: feed, show: false });
        expect(await launch()).toBe(originalWindow);
        expect(await launch()).toBe(originalWindow);
        expect(originalWindow.destroy).not.toHaveBeenCalled();
        expect(attempts).toBe(1);
        expect(paused).toBe(true);
        expect(await online.enabled()).toBe(false);
        expect(messages).toHaveBeenCalledTimes(1);
        expect(messages.mock.calls[0][1].detail).toMatch(/Cannot present/);
    } finally {
        jest.dontMock("electron");
        jest.dontMock("./desktopWindow");
    }
});

test("an interrupted trial stays paused offline until re-enabled and a concurrent pause always wins", async () => {
    const feed = { url: "https://games.example.org/", publicKey: "MCowBQYDK2VwAyEA" + "A".repeat(43) + "=" };
    const connect = () => new AutomaticUpdates(new DesktopUpdates(profile, original, feed), feed, async () => build("First"));
    const first = connect();
    const stale = await first.beginActivation();
    const restarted = connect();
    expect(await restarted.activationPending()).toBe(true);
    expect(await restarted.enabled()).toBe(false);
    expect(await restarted.queued()).toBeNull();
    await restarted.setEnabled(true);
    expect(await restarted.enabled()).toBe(true);
    const finish = await restarted.beginActivation();
    expect(await stale()).toBe(false);
    expect(await restarted.activationPending()).toBe(true);
    await first.setEnabled(false);
    expect(await finish()).toBe(false);
    expect(await connect().enabled()).toBe(false);
    await restarted.setEnabled(true);
    const complete = await restarted.beginActivation();
    expect(await complete()).toBe(true);
    expect(await connect().enabled()).toBe(true);
});

test("confirming startup refuses redirected storage and leaves a foreign marker intact", async () => {
    await store.install(second.bytes, open, { checkStartup: true });
    const dir = dirname(slots()[0]);
    const other = join(profile, "other");
    renameSync(dir, other);
    symlinkSync(other, dir, process.platform === "win32" ? "junction" : "dir");
    expect(store.confirmStartup).toThrow(/redirected/);
    expect(existsSync(join(other, TRIAL))).toBe(true);
});

test("oversized files, directory inputs and redirected storage cannot supply updates", async () => {
    const file = join(profile, "oversized.cfupdate");
    writeFileSync(file, second.bytes);
    truncateSync(file, UPDATE_LIMIT + 1);
    await expect(readUpdateFile(file)).rejects.toThrow(/limit/);
    await expect(readUpdateFile(profile)).rejects.toThrow(/regular/);
    const moved = join(profile, "moved");
    await store.install(second.bytes, open);
    renameSync(store.directory, moved);
    symlinkSync(moved, store.directory, process.platform === "win32" ? "junction" : "dir");
    const startup = await restart();
    expect(startup.warnings).toHaveLength(1);
    expect(startup.player.gameId).toBe(original.gameId);
    await expect(store.install(second.bytes, open)).rejects.toThrow(/redirected/);
    expect(readdirSync(moved)).toHaveLength(1);
});

test("cleanup refuses redirected releases and preserves unrelated user files", async () => {
    await store.install(second.bytes, open);
    await store.install(third.bytes, open);
    const [first, retained] = slots();
    const aside = join(profile, "old");
    renameSync(dirname(first), aside);
    symlinkSync(aside, dirname(first), process.platform === "win32" ? "junction" : "dir");
    const extra = join(dirname(retained), "notes.txt");
    writeFileSync(extra, "unrelated");
    await store.install(fourth.bytes, open);
    await store.rollback(await store.previous(), open);
    expect(readFileSync(extra, "utf8")).toBe("unrelated");
    expect(readFileSync(join(aside, "content.cfupdate")).equals(second.bytes)).toBe(true);
});
