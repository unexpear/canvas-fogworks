/**
 * @module GameUpdatePublish.test
 * @description Signed desktop release publication, client retrieval, retries and conflict protection for HTTPS and local feeds.
 */
import { createHash, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, promises, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { type UpdateFeed } from "../core/export/ExportPresets";
import { AutomaticUpdates } from "../player3d/AutomaticUpdates";
import { DesktopUpdates } from "../player3d/DesktopUpdates";
import { describeDownload } from "../runtime/GameFeed";
import { inspectGamePatch } from "../runtime/GamePatch";
import { createGameUpdate } from "../runtime/GameUpdate";
import { prepareGameUpdate } from "./GameUpdateExport";
import { publishGameUpdate } from "./GameUpdatePublish";
import { gameBuildId } from "./SaveCompatibility";
const { createUpdateKey, readUpdateKey } = require("./updateKeys");

function build(name: string) {
    const doc = gameReference();
    doc.metadata.project_name = name;
    return { mode: "2d" as const, game: { entry: "level0", levels: { level0: { content: serializeDocument(doc), links: {} } } } };
}
const base = build("first");
const game = { title: "Aster", version: "1.0.0", gameId: gameBuildId(base), mode: base.mode };
const next = build("second");
const token = "private-bearer-token";
let root: string, directory: string, signingKey: string, feed: UpdateFeed, previous: string;
let prepared: Awaited<ReturnType<typeof prepareGameUpdate>>;
let full: string, patch: string, manifest: string;

beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "fogworks-publish-"));
    directory = join(root, "public");
    mkdirSync(directory);
    signingKey = join(root, "aster.cfkey");
    feed = { url: "https://games.example.org/aster/", channel: "preview", channels: ["stable", "preview"],
        publicKey: await createUpdateKey(signingKey) };
    previous = join(root, "initial.cfupdate");
    writeFileSync(previous, createGameUpdate({ ...game, fromGameId: "0".repeat(64), build: base }));
    prepared = await prepareGameUpdate(next, { title: game.title, version: "1.2.0", updates: feed }, previous, { signingKey });
    [full, patch, manifest] = prepared.files.map(f => f.filename);
    expect(patch).toMatch(/\.cfpatch$/);
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 4 }));

function host() {
    const files = new Map<string, Buffer>();
    const calls: { method: string; name: string; folder: string; init: RequestInit }[] = [];
    const fetcher: typeof fetch = async (input, init = {}) => {
        const url = new URL(String(input));
        const name = url.pathname.split("/").pop()!;
        const method = init.method ?? "GET";
        calls.push({ method, name, folder: new URL(".", url).href, init });
        if (method === "PUT") {
            if (files.has(name)) return new Response(null, { status: 412 });
            files.set(name, Buffer.from(init.body as Buffer));
            return new Response(null, { status: 201 });
        }
        const bytes = files.get(name);
        return bytes ? new Response(new Uint8Array(bytes)) : new Response(null, { status: 404 });
    };
    return { files, calls, fetcher };
}

test("publish only to the signed channel and verify each payload before advertising to the real updater", async () => {
    const { files, calls, fetcher } = host();
    const message = await publishGameUpdate({ files: [...prepared.files].reverse() }, feed, { token, fetcher });
    expect(message).toContain(feed.url + "preview/");
    expect(message).not.toContain(token);
    expect(calls.map(c => c.method + " " + c.name)).toEqual([
        "GET " + manifest, "GET " + full, "GET " + patch, "PUT " + full, "GET " + full,
        "PUT " + patch, "GET " + patch, "PUT " + manifest, "GET " + manifest
    ]);
    for (const { method, folder, init } of calls) {
        expect(folder).toBe(feed.url + "preview/");
        expect(init).toMatchObject({ redirect: "error", credentials: "omit", cache: "no-store" });
        expect(init.signal).toBeDefined();
        const headers = new Headers(init.headers);
        expect(headers.get("authorization")).toBe(method === "PUT" ? "Bearer " + token : null);
        expect(headers.get("if-none-match")).toBe(method === "PUT" ? "*" : null);
    }
    for (const file of prepared.files) expect(files.get(file.filename)?.equals(file.bytes)).toBe(true);
    const player = new AutomaticUpdates(new DesktopUpdates(root, game, feed), feed, async () => base, fetcher);
    const download = await player.download(new AbortController().signal);
    expect(download?.patched).toBe(true);
    expect(download?.bytes.equals(prepared.bytes)).toBe(true);
    calls.length = 0;
    await expect(publishGameUpdate(prepared, feed, { fetcher })).resolves.toMatch(/Already published/);
    expect(calls.every(c => c.method === "GET")).toBe(true);
});

test("after an interrupted upload a retry reuses only byte-identical objects", async () => {
    const { calls, files, fetcher } = host();
    const denied: typeof fetch = (url, init) => init?.method === "PUT" && String(url).endsWith(".cfpatch")
        ? Promise.resolve(new Response("Denied " + token, { status: 403 })) : fetcher(url, init);
    await expect(publishGameUpdate(prepared, feed, { fetcher: denied, token })).rejects.toThrow(/HTTP 403/);
    expect([...files.keys()]).toEqual([full]);
    await publishGameUpdate(prepared, feed, { fetcher });
    expect(calls.filter(c => c.method === "PUT").map(c => c.name)).toEqual([full, patch, manifest]);
    files.clear();
    files.set(patch, Buffer.from("other content"));
    await expect(publishGameUpdate(prepared, feed, { fetcher })).rejects.toThrow(/conflict/);
    expect([...files.keys()]).toEqual([patch]);
});

test("if another publisher wins a conditional PUT, require exact public bytes", async () => {
    for (const differs of [true, false]) {
        const server = host();
        const fetcher: typeof fetch = (url, init) => {
            if (init?.method === "PUT" && String(url).endsWith(".cfupdate")) {
                const bytes = Buffer.from(prepared.bytes);
                if (differs) bytes[0] ^= 1;
                server.files.set(full, bytes);
            }
            return server.fetcher(url, init);
        };
        const result = publishGameUpdate(prepared, feed, { fetcher });
        if (differs) await expect(result).rejects.toThrow(/conflict/);
        else await expect(result).resolves.toMatch(/Published/);
        expect(server.files.has(manifest)).toBe(!differs);
    }
});

test.each(["oversize", "truncated", "redirect", "length", "missing"])("refuse %s readback and keep the feed unpublished", async kind => {
    const server = host();
    const fetcher: typeof fetch = async (url, init) => {
        if (init?.method === "GET" && String(url).endsWith(".cfupdate") && server.files.has(full)) {
            if (kind === "redirect") return Response.redirect("https://elsewhere.example.org/");
            if (kind === "length") return new Response(new Uint8Array(prepared.bytes), { headers: { "content-length": "0" } });
            if (kind === "missing") return new Response(null, { status: 404 });
            const result = kind === "oversize" ? Buffer.concat([prepared.bytes, Buffer.of(1)]) : prepared.bytes.subarray(0, -1);
            return new Response(new Uint8Array(result));
        }
        return server.fetcher(url, init);
    };
    await expect(publishGameUpdate(prepared, feed, { fetcher })).rejects.toThrow();
    expect([...server.files.keys()]).toEqual([full]);
});

test("cancel in progress, reject malformed tokens and keep transport credentials out of failures", async () => {
    const controller = new AbortController();
    const server = host();
    const fetcher: typeof fetch = async (url, init) => {
        const response = await server.fetcher(url, init);
        if (init?.method === "PUT") controller.abort();
        return response;
    };
    await expect(publishGameUpdate(prepared, feed, { fetcher, token: "unsafe\nheader" })).rejects.toThrow(/token/);
    expect(server.calls).toHaveLength(0);
    await expect(publishGameUpdate(prepared, feed, { fetcher, signal: controller.signal })).rejects.toThrow(/abort/i);
    expect([...server.files.keys()]).toEqual([full]);
    await expect(publishGameUpdate(prepared, feed, { token, fetcher: async () => { throw new Error(token); } }))
        .rejects.toThrow(/^Could not GET .*Check HTTPS access and retry\.$/);
});

test("wrong keys, channels, damaged files, extra files and unsafe names are rejected before transport", async () => {
    const server = host();
    const [f, p, a] = prepared.files;
    const secret = { filename: "aster.cfkey", bytes: readFileSync(signingKey) };
    const wrong = await createUpdateKey(join(root, "other.cfkey"));
    for (const config of [{ ...feed, channel: "stable" }, { ...feed, publicKey: wrong }]) {
        await expect(publishGameUpdate(prepared, config, { fetcher: server.fetcher })).rejects.toThrow();
    }
    for (const files of [[f, p], [f, p, a, secret], [f, a, secret], [f, p, { ...a, filename: "../" + manifest }],
        [f, { ...p, filename: "uploads/" + patch }, a], [f, { ...p, bytes: p.bytes.subarray(1) }, a],
        [{ ...f, bytes: f.bytes.subarray(0, -1) }, p, a], [f, p, { ...a, bytes: Buffer.alloc(8200) }]]) {
        await expect(publishGameUpdate({ files }, feed, { fetcher: server.fetcher })).rejects.toThrow();
    }
    expect(server.calls).toHaveLength(0);
});

test("a valid release signature cannot authorize extra fields outside the signed data", async () => {
    const server = host();
    const [f, p, a] = prepared.files;
    const modified = { ...JSON.parse(a.bytes.toString()), note: "unrelated private data" };
    const files = [f, p, { ...a, bytes: Buffer.from(JSON.stringify(modified)) }];
    await expect(publishGameUpdate({ files }, feed, { fetcher: server.fetcher })).rejects.toThrow(/unsigned data/);
    expect(server.calls).toHaveLength(0);
});

test("even a correctly signed patch must describe the exact build pair and a valid command stream", async () => {
    const server = host();
    const [f, p, a] = prepared.files;
    expect(inspectGamePatch(p.bytes)).toMatchObject({ fromGameId: game.gameId, resultBytes: f.bytes.length,
        resultSha256: describeDownload(f.filename, f.bytes).sha256 });
    for (const index of [40, 72, 104, 108]) {
        const changed = Buffer.from(p.bytes);
        if (index === 108) changed.writeInt32LE(0, index);
        else changed[index] ^= 1;
        createHash("sha256").update(changed.subarray(40)).digest().copy(changed, 8);
        const { release } = JSON.parse(a.bytes.toString());
        release.patch = describeDownload(p.filename, changed);
        const signature = sign(null, Buffer.from(JSON.stringify(release)), await readUpdateKey(signingKey)).toString("base64");
        const files = [f, { ...p, bytes: changed }, { ...a, bytes: Buffer.from(JSON.stringify({ release, signature })) }];
        await expect(publishGameUpdate({ files }, feed, { fetcher: server.fetcher })).rejects.toThrow(/patch/);
    }
    expect(server.calls).toHaveLength(0);
});

test("a static directory receives channel files only, preserving other releases and idempotent retries", async () => {
    const channel = join(directory, "preview");
    const server = host();
    const result = await publishGameUpdate(prepared, feed, { directory, fetcher: server.fetcher });
    expect(result).toContain(channel);
    expect(readdirSync(directory)).toEqual(["preview"]);
    expect(readdirSync(channel).sort()).toEqual([full, patch, manifest].sort());
    for (const { filename, bytes } of prepared.files) expect(readFileSync(join(channel, filename)).equals(bytes)).toBe(true);
    await expect(publishGameUpdate(prepared, feed, { directory })).resolves.toMatch(/Already published/);
    const conflicting = await prepareGameUpdate(build("other"), { title: game.title, version: "1.3.0", updates: feed },
        previous, { signingKey });
    await expect(publishGameUpdate(conflicting, feed, { directory })).rejects.toThrow(/conflict/);
    expect(existsSync(join(channel, conflicting.filename))).toBe(false);
    expect(server.calls).toHaveLength(0);
});

test("legacy flat feeds can publish a full-only update", async () => {
    const updates = { url: feed.url, publicKey: feed.publicKey };
    const legacy = await prepareGameUpdate(next, { title: game.title, version: "1.2.0", updates }, game.gameId, { signingKey });
    await publishGameUpdate(legacy, updates, { directory });
    expect(readdirSync(directory).sort()).toEqual([full, manifest].sort());
});

test("a conflicting concurrent local upload wins exclusively and prevents a partial announcement", async () => {
    const link = promises.link.bind(promises);
    const race = jest.spyOn(promises, "link").mockImplementationOnce(async (stage, target) => {
        writeFileSync(target, "competitor", { flag: "wx" });
        return link(stage, target);
    });
    try {
        await expect(publishGameUpdate(prepared, feed, { directory })).rejects.toThrow(/conflict/);
        expect(readdirSync(join(directory, "preview"))).toEqual([full]);
        expect(readFileSync(join(directory, "preview", full), "utf8")).toBe("competitor");
    } finally { race.mockRestore(); }
});

test("a volume without exclusive hard links does not receive partial files", async () => {
    const unsupported = jest.spyOn(promises, "link").mockRejectedValue(Object.assign(new Error(), { code: "ENOTSUP" }));
    try {
        await expect(publishGameUpdate(prepared, feed, { directory })).rejects.toThrow(/hard link/);
        expect(readdirSync(join(directory, "preview"))).toEqual([]);
    } finally { unsupported.mockRestore(); }
});

test("a local publish rejects redirected roots and channels, missing folders and tokens", async () => {
    const outside = join(root, "other");
    mkdirSync(outside);
    const channel = join(directory, "preview");
    symlinkSync(outside, channel, process.platform === "win32" ? "junction" : "dir");
    await expect(publishGameUpdate(prepared, feed, { directory: channel })).rejects.toThrow(/unlinked/);
    await expect(publishGameUpdate(prepared, feed, { directory })).rejects.toThrow(/redirected/);
    expect(readdirSync(outside)).toEqual([]);
    await expect(publishGameUpdate(prepared, feed, { directory: join(root, "missing") })).rejects.toThrow();
    await expect(publishGameUpdate(prepared, feed, { directory: "", token })).rejects.toThrow(/token/);
});

test("a local publish refuses a directory in place of an update file", async () => {
    const channel = join(directory, "preview");
    mkdirSync(channel);
    mkdirSync(join(channel, full));
    await expect(publishGameUpdate(prepared, feed, { directory })).rejects.toThrow(/conflict/);
    expect(readdirSync(channel)).toEqual([full]);
});
