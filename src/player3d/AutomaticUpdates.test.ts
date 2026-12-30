/**
 * @module AutomaticUpdates.test
 * @description Signed feed production, incremental downloads, fallback and unattended restart with save protection.
 */
import { sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameHtml } from "../core/export/GameExport";
import { parseUpdateFeed, type UpdateFeed } from "../core/export/ExportPresets";
import { worldFrom } from "../core/runtime/World";
import { prepareGameUpdate } from "../electron/GameUpdateExport";
import { gameBuildId } from "../electron/SaveCompatibility";
import { captureProgress2D, serializeProgress } from "../runtime/PlayerProgress";
import { announcementFile, verifyAnnouncement, type Announcement } from "../runtime/GameFeed";
import { readGameUpdate } from "../runtime/GameUpdate";
import { AutomaticUpdates, needsSaveConfirmation } from "./AutomaticUpdates";
import { DesktopUpdates } from "./DesktopUpdates";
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
