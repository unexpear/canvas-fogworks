/**
 * @module AutomaticUpdates.test
 * @description Signed feed production, incremental downloads, fallback and unattended restart with save protection.
 */
import { createHash, sign } from "node:crypto";
import { parseRollout, parseRolloutFlag, waitUntil } from "../core/export/GameRollout";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameHtml } from "../core/export/GameExport";
import { parseUpdateFeed, selectUpdateChannel, updateFeedUrl, type UpdateFeed } from "../core/export/ExportPresets";
import { worldFrom } from "../core/runtime/World";
import { prepareGameUpdate } from "../electron/GameUpdateExport";
import { gameBuildId } from "../electron/SaveCompatibility";
import { captureProgress2D, serializeProgress } from "../runtime/PlayerProgress";
import { announcementFile, verifyAnnouncement, type Announcement } from "../runtime/GameFeed";
import { readGameUpdate } from "../runtime/GameUpdate";
import { AutomaticUpdates, needsSaveConfirmation } from "./AutomaticUpdates";
import { DesktopUpdates } from "./DesktopUpdates";
import { gameChannel } from "./UpdateChannels";
const { createUpdateKey, readUpdateKey, verificationKey } = require("../electron/updateKeys");
const { createProgressFile } = require("./progressFile");

function build(name: string, prior?: string) {
    const doc = gameReference();
    doc.metadata.project_name = name;
    return { mode: "2d" as const, game: { entry: "level0",
        levels: { level0: { content: serializeDocument(doc), links: {} } },
        ...(prior && { saveMigrations: [{ fromGameId: prior, versions: [5, 6] }] }) } };
}
const base = build("start");
const original = { mode: base.mode, title: "Stone & Water", version: "1.0.0", gameId: gameBuildId(base) };
const updated = build("next", original.gameId);
const nextId = gameBuildId(updated);
const control = new AbortController();
const open = async () => ({ destroy: jest.fn() });
let profile: string, signingKey: string, html: string, feed: UpdateFeed;
let store: DesktopUpdates, online: AutomaticUpdates, files: Map<string, Buffer>;
let manifest: string, full: string, patch: string, requests: string[];
const bundled = jest.fn(async () => base);

function connect() {
    store = new DesktopUpdates(profile, original, feed);
    online = new AutomaticUpdates(store, feed, bundled, async (input, options) => {
        const url = String(input);
        expect(url.startsWith(feed.url)).toBe(true);
        expect(options).toMatchObject({ credentials: "omit", redirect: "error", cache: "no-store" });
        const file = url.slice(feed.url.length);
        requests.push(file);
        const data = files.get(file);
        return data ? new Response(new Uint8Array(data)) : new Response(null, { status: 404 });
    });
}
const branding = (version = "1.1.0") => ({ title: original.title, version, updates: feed });
beforeEach(async () => {
    profile = mkdtempSync(join(tmpdir(), "fogworks-auto-"));
    signingKey = join(profile, "key.cfkey");
    feed = { url: "https://downloads.example.org/game/", publicKey: await createUpdateKey(signingKey) };
    html = join(profile, "original.html");
    writeFileSync(html, gameHtml(base.game, "AA==", branding(original.version)));
    const output = await prepareGameUpdate(updated, branding(), html, { signingKey });
    files = new Map(output.files.map(item => [item.filename, item.bytes]));
    manifest = announcementFile("2d", original.gameId);
    full = output.filename;
    patch = full.replace(/\.cfupdate$/, ".cfpatch");
    requests = [];
    bundled.mockClear();
    connect();
});
afterEach(() => rmSync(profile, { recursive: true, force: true, maxRetries: 4 }));

test("legacy folders remain flat and named channels are an explicit, bounded allowlist", async () => {
    expect(updateFeedUrl(feed)).toBe(feed.url);
    const legacy = await gameChannel(profile, original.title, original.mode, feed);
    expect(legacy.progressProfile).toBe(profile);
    expect(legacy.feed).toEqual(feed);
    const named = { ...feed, channel: "stable", channels: ["stable", "playtest-2"] };
    expect(updateFeedUrl(selectUpdateChannel(named, "playtest-2"))).toBe(feed.url + "playtest-2/");
    expect(() => selectUpdateChannel(feed, "beta")).toThrow();
    expect(() => selectUpdateChannel(named, "beta")).toThrow();
    expect(() => selectUpdateChannel({ ...feed, channel: "stable" }, "beta")).toThrow();
    for (const channel of ["", ".", "../", "s/t", "a%20", "test 2", "stable\n", "Stable", "con", "lpt2", "-preview", "x".repeat(33)]) {
        expect(() => parseUpdateFeed({ ...feed, channel })).toThrow();
    }
    for (const channels of [[], "stable", ["beta"], ["stable", "stable"], ["stable", null], Array(9).fill("stable")]) {
        expect(() => parseUpdateFeed({ ...named, channels })).toThrow();
    }
});

test("switches apply on fresh launch, isolate saves and queues, and reject releases from another channel", async () => {
    const pinned = { ...feed, channel: "stable", channels: ["stable", "beta"] };
    const launch = (config: UpdateFeed = pinned) => gameChannel(profile, original.title, original.mode, config);
    const stable = await launch();
    const stableStore = new DesktopUpdates(profile, original, stable.feed);
    const before = new AutomaticUpdates(stableStore, stable.feed!, bundled);
    await before.setEnabled(false);
    const saved = (dir: string) => createProgressFile(join(dir, "player-progress"), original.gameId);
    await saved(stable.progressProfile).write("stable save");
    await expect(stable.select!("rogue")).rejects.toThrow();
    await stable.select!("beta");
    expect(stable.feed!.channel).toBe("stable");
    const beta = await launch();
    expect(beta.feed!.channel).toBe("beta");
    expect(await saved(beta.progressProfile).read()).toBeNull();
    await saved(beta.progressProfile).write("beta save");
    const betaStore = new DesktopUpdates(profile, original, beta.feed);
    const prepared = await prepareGameUpdate(updated, { ...branding(), updates: beta.feed }, html, { signingKey });
    const delivery = new AutomaticUpdates(betaStore, beta.feed!, bundled, async url => {
        const file = prepared.files.find(item => String(url) === feed.url + "beta/" + item.filename);
        if (!file) throw new Error("Unexpected request");
        return new Response(new Uint8Array(file.bytes));
    });
    const signed = prepared.files.find(item => item.filename === manifest)!.bytes;
    expect(() => verifyAnnouncement(signed, stable.feed!, original)).toThrow();
    expect(() => verifyAnnouncement(signed, feed, original)).toThrow();
    expect(() => verifyAnnouncement(files.get(manifest)!, beta.feed!, original)).toThrow();
    expect(await delivery.enabled()).toBe(true);
    const pending = await delivery.download(control.signal);
    expect(pending?.patched).toBe(true);
    await delivery.stage(pending!, control.signal);
    await before.setEnabled(true);
    expect(await before.queued()).toBeNull();
    expect((await delivery.queued())?.update.gameId).toBe(nextId);
    const retired = await launch({ ...pinned, channels: ["stable", "test"] });
    expect(retired.feed!.channel).toBe("stable");
    await beta.select!("stable");
    const again = await launch();
    expect(await saved(again.progressProfile).read()).toBe("stable save");
    expect((await launch({ ...pinned, url: feed.url + "other/" })).progressProfile).not.toBe(stable.progressProfile);
});

test("identical base games keep signed channels, keys and offline installs separate", async () => {
    const delivery = await online.download(control.signal);
    await store.install(delivery!.bytes, open);
    await online.setEnabled(false);
    expect(new DesktopUpdates(profile, original, { ...feed, url: feed.url.replace(/\/$/, "") }).directory).toBe(store.directory);
    const publicKey = await createUpdateKey(join(profile, "other.cfkey"));
    for (const channel of [undefined, { ...feed, url: feed.url + "preview/" }, { ...feed, publicKey }]) {
        const other = new DesktopUpdates(profile, original, channel);
        await other.start(open);
        expect(other.current.gameId).toBe(original.gameId);
        expect(other.directory).not.toBe(store.directory);
        if (channel) expect(await new AutomaticUpdates(other, channel, bundled).enabled()).toBe(true);
    }
});

test("use a private key only at signing time and pin the HTTPS directory in the signed file", async () => {
    const privateBytes = readFileSync(signingKey);
    if (process.platform !== "win32") expect(statSync(signingKey).mode & 0o777).toBe(0o600);
    await expect(createUpdateKey(signingKey)).rejects.toThrow(/already exists/);
    expect(readFileSync(signingKey)).toEqual(privateBytes);
    expect(verificationKey(await readUpdateKey(signingKey))).toBe(feed.publicKey);
    for (const bytes of files.values()) expect(bytes.includes(privateBytes)).toBe(false);
    expect(parseUpdateFeed({ ...feed, url: feed.url.slice(0, -1) })).toEqual(feed);
    for (const url of ["http://test.local/", "file:///x", "https://u:p@foo.com", "https://foo.com/x?secret", "https://foo.com/#bad", "x"]) {
        expect(() => parseUpdateFeed({ ...feed, url })).toThrow();
    }
    expect(() => parseUpdateFeed({ ...feed, privateKey: "no" })).toThrow();
    expect(() => parseUpdateFeed({ ...feed, publicKey: "bad" })).toThrow();
    await expect(prepareGameUpdate(updated, branding(), html)).rejects.toThrow(/signing key/);
    await expect(prepareGameUpdate(updated, branding("0.0.0"), original.gameId, { signingKey })).rejects.toThrow(/Increase/);
    const other = join(profile, "other.cfkey");
    await createUpdateKey(other);
    await expect(prepareGameUpdate(updated, branding(), html, { signingKey: other })).rejects.toThrow(/does not match/);
    expect(() => verifyAnnouncement(files.get(manifest)!, { ...feed, url: "https://wrong.example.com/" }, original)).toThrow();
    expect(() => verifyAnnouncement(files.get(manifest)!, feed, { ...original, version: "1.1.0" })).toThrow();
});

test("a signed patch stages without an immediate switch, then installs after an offline relaunch and rolls back", async () => {
    const delivery = (await online.download(control.signal))!;
    expect(requests).toEqual([manifest, patch]);
    expect(delivery.patched).toBe(true);
    expect(delivery.bytes.equals(files.get(full)!)).toBe(true);
    await online.stage(delivery, control.signal);
    expect(store.current.gameId).toBe(original.gameId);
    files.clear();
    connect();
    await store.start(open);
    const ready = (await online.queued())!;
    await store.install(ready.bytes, open);
    await online.discard();
    expect(store.current.gameId).toBe(nextId);
    expect(await online.queued()).toBeNull();
    await online.setEnabled(false);
    await store.rollback(await store.previous(), open);
    connect();
    await store.start(open);
    expect(store.current.gameId).toBe(original.gameId);
    expect(await online.enabled()).toBe(false);
    await online.setEnabled(true);
    expect(await online.enabled()).toBe(true);
    expect(await online.download(control.signal)).toBeNull();
});

test("the next delta uses the active installed release, including after a restart", async () => {
    await store.install(files.get(full)!, open);
    const prior = join(profile, full);
    writeFileSync(prior, files.get(full)!);
    const third = build("third", nextId);
    const output = await prepareGameUpdate(third, branding("1.2.0"), prior, { signingKey });
    files = new Map(output.files.map(item => [item.filename, item.bytes]));
    connect();
    await store.start(open);
    const delivery = (await online.download(control.signal))!;
    expect(delivery.patched).toBe(true);
    expect(bundled).not.toHaveBeenCalled();
    await store.install(delivery.bytes, open);
    expect(store.current.gameId).toBe(gameBuildId(third));
    expect(await store.previous()).toMatchObject({ gameId: nextId });
});

test("a missing or corrupt delta falls back only to the signed complete file", async () => {
    files.set(patch, Buffer.from("damaged"));
    const delivery = (await online.download(control.signal))!;
    expect(delivery.patched).toBe(false);
    expect(requests).toEqual([manifest, patch, full]);
    files.delete(patch);
    files.set(full, Buffer.from("wrong game"));
    await expect(online.download(control.signal)).rejects.toThrow(/signed release/);
    expect(store.current.gameId).toBe(original.gameId);
});

test("a signed full update works with only the previous game ID or with patch creation turned off", async () => {
    for (const [previous, incremental] of [[original.gameId, true], [html, false]] as const) {
        const output = await prepareGameUpdate(updated, branding(), previous, { signingKey, incremental });
        files = new Map(output.files.map(item => [item.filename, item.bytes]));
        expect([...files.keys()]).toEqual([full, manifest]);
        expect((await online.download(control.signal))?.patched).toBe(false);
    }
});

test("tampered releases and malicious signed paths are rejected before downloading game files", async () => {
    const data = JSON.parse(files.get(manifest)!.toString());
    data.release.full.name = "../escape.cfupdate";
    files.set(manifest, Buffer.from(JSON.stringify(data)));
    await expect(online.download(control.signal)).rejects.toThrow(/signature/);
    const resign = async (release: Announcement) => files.set(manifest, Buffer.from(JSON.stringify({
        release, signature: sign(null, Buffer.from(JSON.stringify(release)), await readUpdateKey(signingKey)).toString("base64")
    })));
    await resign(data.release);
    await expect(online.download(control.signal)).rejects.toThrow(/release file/);
    data.release.full.name = full;
    data.release.full.bytes = 2 ** 31;
    await resign(data.release);
    await expect(online.download(control.signal)).rejects.toThrow(/release file/);
    files.set(manifest, Buffer.alloc(8193));
    await expect(online.download(control.signal)).rejects.toThrow(/declared size/);
    expect(requests).toEqual([manifest, manifest, manifest, manifest]);
});

test("cancellation, disabling during a download and a damaged queue never change the running version", async () => {
    const delivery = (await online.download(control.signal))!;
    await expect(online.stage(delivery, AbortSignal.abort())).rejects.toThrow();
    await online.setEnabled(false);
    await expect(online.stage(delivery, control.signal)).rejects.toThrow(/cancelled/);
    expect(existsSync(join(store.directory, "next-launch"))).toBe(false);
    await online.setEnabled(true);
    await online.stage(delivery, control.signal);
    const file = join(store.directory, "next-launch");
    const bytes = readFileSync(file);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(file, bytes);
    await expect(online.queued()).rejects.toThrow(/signed release/);
    expect(store.current.gameId).toBe(original.gameId);
});

test("only auto-switch when an existing save would restore, including inherited progress", async () => {
    const update = readGameUpdate(files.get(full)!);
    const progress = serializeProgress(captureProgress2D(worldFrom(gameReference()), original.gameId, "level0", "player"));
    const current = async () => progress;
    expect(await needsSaveConfirmation(profile, update, async () => null)).toBe(false);
    const slot = createProgressFile(join(profile, "player-progress"), original.gameId);
    await slot.write(progress);
    expect(await needsSaveConfirmation(profile, update, current)).toBe(false);
    const other = await prepareGameUpdate(build("third", nextId), branding("1.2.0"), nextId, { signingKey });
    expect(await needsSaveConfirmation(profile, readGameUpdate(other.bytes), current)).toBe(true);
    await slot.write(JSON.stringify({ ...JSON.parse(progress), level: "removed" }));
    expect(await needsSaveConfirmation(profile, update, () => slot.read())).toBe(true);
    await slot.write("damaged");
    expect(await needsSaveConfirmation(profile, update, () => slot.read())).toBe(true);
});

const early = "2031-02-01T12:00Z", everyone = "2031-02-02T12:00Z";
const plan = { initial: 10, stages: [{ at: early, percent: 40 }, { at: everyone, percent: 100 }] };

test("stages admit increasing groups at exact UTC minutes and always end at 100%", () => {
    expect(parseRolloutFlag(`10,40@${early},100@${everyone}`)).toEqual(plan);
    const buckets = Array.from({ length: 100 }, (_, i) => i);
    for (const [now, count] of [[Date.parse(early) - 1, 10], [Date.parse(early), 40], [Date.parse(everyone), 100]]) {
        expect(buckets.filter(n => !waitUntil(plan, n, now))).toEqual(buckets.slice(0, count));
    }
    expect(waitUntil(plan, 10, 0)).toBe(early);
    expect(waitUntil(plan, 40, 0)).toBe(everyone);
    for (const value of [null, [], { ...plan, extra: true }, { ...plan, stages: [] },
        { ...plan, stages: Array(8).fill(plan.stages[1]) }, { ...plan, initial: 40 },
        { ...plan, initial: -1 }, { ...plan, initial: 10.5 }, { ...plan, stages: [plan.stages[0]] },
        { ...plan, stages: [{ at: "2031-02-30T12:00Z", percent: 100 }] },
        { ...plan, stages: [{ at: "2031-02-01T12:00", percent: 100 }] },
        { ...plan, stages: [{ at: early, percent: "100" }] }, { ...plan, stages: [plan.stages[0], { at: early, percent: 100 }] }
    ]) expect(() => parseRollout(value)).toThrow();
    expect(() => parseRolloutFlag(`10,50,100@${everyone}`)).toThrow();
});

test("a signed rollout gates payload requests and offline activation, including after a relaunch", async () => {
    const rollout = { ...plan, initial: 0 };
    const release = await prepareGameUpdate(updated, branding(), html, { signingKey, rollout });
    files = new Map(release.files.map(item => [item.filename, item.bytes]));
    const clock = jest.spyOn(Date, "now").mockReturnValue(Date.parse(early) - 1);
    try {
        expect(await online.download(control.signal)).toBeNull();
        expect(online.rolloutStatus).toContain("Scheduled");
        const seedFile = join(store.directory, "rollout-seed");
        const seed = readFileSync(seedFile);
        expect(seed.length).toBe(32);
        const hash = createHash("sha256").update(seed).update(nextId).digest();
        const firstGroup = hash.readUInt32LE(0) / 2 ** 32 < 0.4;
        const before = online.rolloutStatus;
        connect();
        expect(await online.download(control.signal)).toBeNull();
        expect(readFileSync(seedFile)).toEqual(seed);
        expect(online.rolloutStatus).toEqual(before);
        expect(requests).toEqual([manifest, manifest]);
        clock.mockReturnValue(Date.parse(early));
        expect(!!await online.download(control.signal)).toBe(firstGroup);
        expect(requests.filter(name => name === patch)).toHaveLength(firstGroup ? 1 : 0);
        clock.mockReturnValue(Date.parse(everyone));
        const delivery = await online.download(control.signal);
        expect(delivery?.patched).toBe(true);
        expect(online.rolloutStatus).toBeUndefined();
        await online.stage(delivery!, control.signal);
        connect();
        const downloads = requests.length;
        clock.mockReturnValue(Date.parse(early) - 1);
        expect(await online.queued()).toBeNull();
        clock.mockReturnValue(Date.parse(everyone));
        expect((await online.queued())?.update.gameId).toBe(nextId);
        expect(requests).toHaveLength(downloads);
    } finally { clock.mockRestore(); }
});

test("unsigned rollout changes and invalid signed schedules fail before payload requests", async () => {
    const data = JSON.parse(files.get(manifest)!.toString());
    expect(data.release.format).toBe("canvas-fogworks-game-feed-v1");
    data.release.rollout = plan;
    files.set(manifest, Buffer.from(JSON.stringify(data)));
    await expect(online.download(control.signal)).rejects.toThrow(/signature/);
    for (const change of [{}, { format: "canvas-fogworks-game-feed-v2", rollout: null },
        { format: "canvas-fogworks-game-feed-v2", rollout: { ...plan, initial: 100 } }]) {
        const release = { ...data.release, ...change };
        const signature = sign(null, Buffer.from(JSON.stringify(release)), await readUpdateKey(signingKey)).toString("base64");
        files.set(manifest, Buffer.from(JSON.stringify({ release, signature })));
        await expect(online.download(control.signal)).rejects.toThrow(/rollout/);
    }
    expect(requests).toEqual(Array(4).fill(manifest));
    await expect(prepareGameUpdate(updated, { title: original.title, version: "1.1.0" }, html, { rollout: plan }))
        .rejects.toThrow(/signed/);
    expect(existsSync(join(store.directory, "rollout-seed"))).toBe(false);
});

test("monitored releases verify their signed policy and require fresh channel status even for staged offline files", async () => {
    const { monitorRegistration } = await import("../electron/GamePublishing");
    feed = { ...feed, channel: "stable", channels: ["stable", "beta"] };
    const monitor = { sampleSize: 4, failurePercent: 25 };
    const rollout = { initial: 0, stages: [{ at: "2020-01-01T00:00Z", percent: 100 }], monitor };
    const exported = await prepareGameUpdate(updated, branding(), html, { signingKey, rollout });
    files = new Map(exported.files.map(item => [item.filename, item.bytes]));
    const signed = files.get(manifest)!;
    const envelope = JSON.parse(signed.toString());
    expect(envelope.release.format).toBe("canvas-fogworks-game-feed-v3");
    const path = join(profile, manifest);
    writeFileSync(path, signed);
    const data = await monitorRegistration(path, branding());
    expect(data.url).toBe(feed.url + "stable/rollouts/" + data.id);
    expect(data.rollout).toEqual(rollout);
    const wrong = { ...branding(), updates: selectUpdateChannel(feed, "beta") };
    await expect(monitorRegistration(path, wrong)).rejects.toThrow(/installed/);
    envelope.release.rollout.monitor.sampleSize++;
    writeFileSync(path, JSON.stringify(envelope));
    await expect(monitorRegistration(path, branding())).rejects.toThrow(/signature/);
    for (const change of [{ format: "canvas-fogworks-game-feed-v2" }, { rollout: plan },
        { rollout: { ...rollout, monitor: { ...monitor, url: "https://other.example.org/" } } }]) {
        const release = { ...envelope.release, ...change };
        const signature = sign(null, Buffer.from(JSON.stringify(release)), await readUpdateKey(signingKey)).toString("base64");
        expect(() => verifyAnnouncement(Buffer.from(JSON.stringify({ release, signature })), feed, original)).toThrow(/rollout/);
    }
    let state = "automatic", previous = "";
    store = new DesktopUpdates(profile, original, feed);
    const seen: string[] = [];
    const transport: typeof fetch = async (input, options) => {
        const url = new URL(String(input));
        seen.push(url.pathname);
        if (url.pathname.includes("/rollouts/")) {
            expect(url.origin + url.pathname).toBe(data.url);
            expect(options).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store" });
            if (state === "offline") throw new Error("unavailable");
            if (state === "large") return new Response(" ".repeat(2049));
            const check = url.searchParams.get("check");
            expect(check).toMatch(/^[a-f0-9]{32}$/);
            expect(check).not.toBe(previous);
            const invalid = state === "stale" || state === "wrong";
            const response = Response.json({ id: state === "wrong" ? "0".repeat(64) : data.id,
                check: state === "stale" ? previous : check, epoch: 2, state: invalid ? "active" : state,
                healthy: 5, failed: 1, recent: 3, recentFailed: 0, triggerFailures: state === "automatic" ? 1 : 0 });
            previous = check!;
            return response;
        }
        return new Response(new Uint8Array(files.get(url.pathname.split("/").pop()!)!));
    };
    online = new AutomaticUpdates(store, feed, bundled, transport);
    expect(await online.download(control.signal)).toBeNull();
    expect(online.rolloutStatus).toMatch(/paused after startup failures/);
    expect(seen).toHaveLength(2);
    state = "active";
    const found = await online.download(control.signal);
    expect(found?.update.gameId).toBe(nextId);
    await online.stage(found!, control.signal);
    online = new AutomaticUpdates(store, feed, bundled, transport);
    seen.length = 0;
    for (state of ["manual", "stale", "wrong", "offline", "large"]) {
        expect(await online.queued()).toBeNull();
        expect(online.rolloutStatus).toMatch(state === "manual" ? /paused by/ : /Waiting/);
        expect(await online.enabled()).toBe(true);
        expect(existsSync(join(store.directory, "next-launch"))).toBe(true);
    }
    state = "active";
    expect((await online.queued())?.bytes).toEqual(found!.bytes);
    state = "automatic";
    expect(await online.admission(signed)).toBe(false);
    expect(seen.every(p => p === new URL(data.url).pathname)).toBe(true);
});

test("reports require consent, exclude saves and device IDs, retry the same receipt and stop after revocation", async () => {
    const { StartupReports } = await import("./StartupReports");
    const { readdirSync } = await import("node:fs");
    const sent: { receipt: string; epoch: number; outcome: string }[] = [];
    const status = { id: "e".repeat(64), epoch: 1, state: "active" as const,
        healthy: 0, failed: 0, recent: 0, recentFailed: 0, triggerFailures: 0 };
    const post: typeof fetch = async (url, options) => {
        expect(String(url)).toBe(feed.url + "rollouts/" + status.id);
        expect(options).toMatchObject({ method: "POST", credentials: "omit", redirect: "error", cache: "no-store" });
        sent.push(JSON.parse(String(options?.body)));
        return new Response(null, { status: sent.length === 1 ? 503 : 204 });
    };
    const reports = new StartupReports(store, feed, post);
    expect(reports.enabled()).toBe(false);
    expect(reports.begin(status)).toBeUndefined();
    await reports.setEnabled(true);
    expect(reports.begin()).toBeUndefined();
    const trials = () => readdirSync(store.directory).filter(name => name.startsWith("trial-"));
    const finish = reports.begin(status)!;
    await reports.flush();
    expect(sent).toHaveLength(0);
    finish("healthy");
    for (let i=0; i<100 && !sent.length; i++) await new Promise(resolve => setTimeout(resolve, 5));
    expect(sent[0]).toEqual({ epoch: 1, outcome: "healthy", receipt: expect.stringMatching(/^[a-f0-9]{64}$/) });
    const after = new StartupReports(store, feed, post);
    await after.flush();
    expect(sent).toEqual([sent[0], sent[0]]);
    expect(trials()).toHaveLength(0);
    after.begin(status)!("cancel");
    expect(trials()).toHaveLength(0);
    after.begin(status);
    const kill = jest.spyOn(process, "kill").mockImplementation(() => { throw Object.assign(new Error(), { code: "ESRCH" }); });
    try { await after.flush(); } finally { kill.mockRestore(); }
    expect(sent[2].receipt).not.toBe(sent[0].receipt);
    expect(sent[2].outcome).toBe("failed");
    const stale = after.begin(status)!;
    await reports.setEnabled(false);
    stale("failed");
    await after.flush();
    expect(trials()).toHaveLength(0);
    expect(sent).toHaveLength(3);
});
