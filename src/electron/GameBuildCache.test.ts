/**
 * @module GameBuildCache.test
 * @description Cold, warm, changed and damaged export products against real authored projects and CLI output.
 */
import { copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync,
    symlinkSync, truncateSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { SCHEMA_VERSION } from "../core/document/Document";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameHtml } from "../core/export/GameExport";
import { collectGameLevels } from "./GameHtmlExport";
import { buildGameProvenance, collectGamePackage, externalizePackageStreams, game3DHtml } from "./GamePackageExport";
import { BUILD_CACHE_FOLDER, GameBuildCache } from "./GameBuildCache";

const { packageGame, parsePackageArgs } = require("../../scripts/package-game");
const examples = resolve(__dirname, "../../reference-projects");
const identity = { appVersion: "1.2.3", sourceRevision: null };
let root: string, project: string, cacheBase: string, fixture: any;
beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "fogworks-cache-")));
    cacheBase = join(root, "private");
    project = join(root, "game.vde");
    fixture = JSON.parse(readFileSync(join(examples, "animated-3d.vde"), "utf8"));
    fixture.version = SCHEMA_VERSION;
    writeFileSync(project, JSON.stringify(fixture));
    for (const file of ["triangle.gltf", "triangle.bin"]) copyFileSync(join(examples, file), join(root, file));
});
afterEach(() => rmSync(root, { force: true, recursive: true }));

async function spatial(cache?: GameBuildCache, content = JSON.stringify(fixture), stream = false) {
    const collected = await collectGamePackage(project, content, { cache });
    const serialized = stream ? externalizePackageStreams(collected).serialized : collected;
    const meta = await buildGameProvenance(serialized, identity, cache);
    return { serialized, meta, html: game3DHtml(serialized, Buffer.from("player"), meta) };
}

test("cold, warm and uncached 3D exports are byte-identical, including runtime settings, streams and provenance", async () => {
    const cold = new GameBuildCache(cacheBase);
    const first = await spatial(cold);
    expect(cold.stats).toMatchObject({ hits: 0, misses: 3 });
    const warm = new GameBuildCache(cacheBase);
    expect(await spatial(warm)).toEqual(first);
    expect(warm.stats).toMatchObject({ hits: 3, misses: 0 });
    expect(await spatial()).toEqual(first);

    // Changing the output mode reuses the source plan, but needs a new manifest and provenance.
    const stream = new GameBuildCache(cacheBase);
    expect(await spatial(stream, undefined, true)).toEqual(await spatial(undefined, undefined, true));
    expect(stream.stats).toMatchObject({ hits: 2, misses: 1 });
    const changed = new GameBuildCache(cacheBase);
    fixture.document.nodes.triangle.name = "Edited in memory";
    expect((await spatial(changed)).html).not.toBe(first.html);
    expect(changed.stats).toMatchObject({ hits: 1, misses: 2 });
    fixture.document.assets3d[0].importSettings = { unitScale: 0.25, upAxis: "Z" };
    const recipe = new GameBuildCache(cacheBase);
    const built = await spatial(recipe);
    expect(built).toEqual(await spatial());
    expect(built.serialized).toContain("unitScale");
    expect(recipe.stats).toMatchObject({ hits: 0, misses: 3 });

    const newTool = new GameBuildCache(cacheBase, "changed compiler");
    expect(await spatial(newTool)).toEqual(built);
    expect(newTool.stats).toMatchObject({ hits: 0, misses: 3 });
});

test("same-size sidecar edits invalidate dependent results, and cached sources never mask missing or invalid files", async () => {
    const before = await spatial(new GameBuildCache(cacheBase));
    const bin = join(root, "triangle.bin"), data = readFileSync(bin), time = statSync(bin).mtime;
    data[0] ^= 1;
    writeFileSync(bin, data);
    utimesSync(bin, time, time);
    const cache = new GameBuildCache(cacheBase);
    const next = await spatial(cache);
    expect(next).toEqual(await spatial());
    expect(next.serialized).not.toBe(before.serialized);
    expect(cache.stats).toMatchObject({ hits: 2, misses: 1 });
    rmSync(bin);
    await expect(spatial(new GameBuildCache(cacheBase))).rejects.toThrow(/triangle.bin/);
    const model = join(root, "triangle.gltf");
    const json = JSON.parse(readFileSync(model, "utf8"));
    json.buffers[0].uri = "new.bin";
    writeFileSync(model, JSON.stringify(json));
    writeFileSync(join(root, "new.bin"), data);
    const relinked = new GameBuildCache(cacheBase);
    const rebuilt = await spatial(relinked);
    expect(rebuilt).toEqual(await spatial());
    expect(rebuilt.serialized).toContain("new.bin");
    expect(relinked.stats).toMatchObject({ hits: 1, misses: 2 });
    writeFileSync(model, "{");
    await expect(spatial(new GameBuildCache(cacheBase))).rejects.toThrow();
});

test("2D export reuses unaffected levels when a linked image changes, keeps live return links and rechecks confinement", async () => {
    const sourceFolder = join(root, "source");
    mkdirSync(sourceFolder);
    const source = join(sourceFolder, "game.vde");
    const a = gameReference(), b = gameReference();
    a.metadata.project_name = "unpublished project";
    writeFileSync(source, serializeDocument(a));
    a.nodes.get("goal")!.entity!.transitionTo = "room.vde";
    b.nodes.get("goal")!.entity!.transitionTo = "game.vde";
    Object.assign(b.nodes.get("player")!, { type: "core.image", src: "art/actor.png" });
    writeFileSync(join(sourceFolder, "room.vde"), serializeDocument(b));
    const art = join(sourceFolder, "art");
    mkdirSync(art);
    const image = join(art, "actor.png");
    writeFileSync(image, Buffer.from([255, 1]));
    const build = async (cache?: GameBuildCache) => gameHtml(await collectGameLevels(source, serializeDocument(a), cache), "AQ==");
    const before = await build(new GameBuildCache(cacheBase));
    const warm = new GameBuildCache(cacheBase);
    expect(await build(warm)).toEqual(before);
    expect(warm.stats).toMatchObject({ hits: 2, misses: 0 });
    for (const file of readdirSync(warm.directory)) {
        expect(readFileSync(join(warm.directory, file), "utf8")).not.toMatch(/unpublished project|data:image/);
    }
    writeFileSync(image, Buffer.from([255, 2]));
    const changed = new GameBuildCache(cacheBase);
    const after = await build(changed);
    expect(after).not.toBe(before);
    expect(after).toBe(await build());
    expect(changed.stats).toMatchObject({ hits: 1, misses: 1 });
    rmSync(art, { recursive: true });
    const outside = join(root, "outside");
    mkdirSync(outside);
    writeFileSync(join(outside, "actor.png"), Buffer.from([255, 2]));
    symlinkSync(outside, art, process.platform === "win32" ? "junction" : "dir");
    await expect(build(new GameBuildCache(cacheBase))).rejects.toThrow(/outside/);
});

test("corrupt records, swapped keys, unwritable storage and interrupted writes recover from source", async () => {
    const first = new GameBuildCache(cacheBase);
    const before = await spatial(first);
    const files = readdirSync(first.directory).map(name => join(first.directory, name));
    expect(files).toHaveLength(3);
    const content = readFileSync(files[0]);
    truncateSync(files[0], 3);
    writeFileSync(files[1], content);
    writeFileSync(files[2], Buffer.from('{"forged":true}'));
    const damaged = new GameBuildCache(cacheBase);
    expect(await spatial(damaged)).toEqual(before);
    expect(damaged.stats).toMatchObject({ corrupt: 3, misses: 3 });
    const warm = new GameBuildCache(cacheBase);
    expect(await spatial(warm)).toEqual(before);
    expect(warm.stats.hits).toBe(3);
    const blocked = new GameBuildCache(project);
    expect(await spatial(blocked)).toEqual(before);
    expect(blocked.stats.unavailable).toBe(true);
    expect(blocked.summary()).toContain("unavailable");
    const interrupted = new GameBuildCache(cacheBase);
    const filename = join(interrupted.directory, ".cf-build-abcdef12-abcd-ef12-abcd-ef1234567890.tmp");
    writeFileSync(filename, "incomplete");
    utimesSync(filename, 0, 0);
    await interrupted.reuse("level2d", "fresh", "", () => ["ok"]);
    expect(readdirSync(interrupted.directory).some(name => name.endsWith(".tmp"))).toBe(false);
});

test("concurrent builds leave a complete entry, refuse unsafe cache links and bound oversized writes", async () => {
    const caches = [new GameBuildCache(cacheBase), new GameBuildCache(cacheBase)];
    const outputs = await Promise.all(caches.map(c => spatial(c)));
    expect(outputs[0]).toEqual(outputs[1]);
    const warm = new GameBuildCache(cacheBase);
    expect(await spatial(warm)).toEqual(outputs[0]);
    expect(warm.stats.hits).toBe(3);
    const count = readdirSync(warm.directory).length;
    const huge = "x".repeat(8 * 1024 * 1024);
    expect((await warm.reuse("level2d", "huge", "", () => huge)).length).toBe(huge.length);
    expect(warm.stats.skipped).toBe(1);
    expect(readdirSync(warm.directory)).toHaveLength(count);
    rmSync(warm.directory, { recursive: true });
    const outside = join(root, "other");
    mkdirSync(outside);
    symlinkSync(outside, warm.directory, process.platform === "win32" ? "junction" : "dir");
    const unsafe = new GameBuildCache(cacheBase);
    expect(await spatial(unsafe)).toEqual(outputs[0]);
    expect(unsafe.stats.unavailable).toBe(true);
    await warm.reuse("level2d", "folder replaced during build", "", () => ["ok"]);
    expect(warm.stats.unavailable).toBe(true);
    expect(readdirSync(outside)).toEqual([]);
});

test.each(["count", "bytes"])("concurrent writers reconcile the %s limit after publishing different records", async limit => {
    const a = new GameBuildCache(cacheBase), b = new GameBuildCache(cacheBase);
    mkdirSync(a.directory, { recursive: true });
    // Leave room for three records. Both writers contend for the last slot,
    // and must agree on a single eviction of the oldest record.
    const seed = (index: number) => join(a.directory, index.toString().padStart(64, "0") + ".cf-cache");
    for (let i = 0; i < (limit === "count" ? 509 : 1); i++) writeFileSync(seed(i), "");
    const recordSize = 64 + Buffer.byteLength(JSON.stringify("ok"));
    if (limit === "bytes") truncateSync(seed(0), 64 * 1024 * 1024 - 3 * recordSize);
    utimesSync(seed(0), 0, 0);
    const add = (cache: GameBuildCache, key: string) => cache.reuse("level2d", key, "", () => "ok");
    await add(a, "first");
    await add(b, "second");
    await Promise.all([add(a, "third"), add(b, "fourth")]);
    expect([a.stats.unavailable, b.stats.unavailable]).toEqual([false, false]);
    expect(a.stats.evicted + b.stats.evicted).toBe(1);
    const files = readdirSync(a.directory);
    expect(files.every(file => /^[0-9a-f]{64}\.cf-cache$/.test(file))).toBe(true);
    expect(files.map(file => join(a.directory, file))).not.toContain(seed(0));
    expect(files).toHaveLength(limit === "count" ? 512 : 4);
    expect(files.reduce((size, file) => size + statSync(join(a.directory, file)).size, 0)).toBe(4 * recordSize);
}, 15000);

test("only the writer holding the eviction claim removes the record, and interrupted claims expire", async () => {
    const cache = new GameBuildCache(cacheBase);
    mkdirSync(cache.directory, { recursive: true });
    const name = "a".repeat(64) + ".cf-cache";
    const record = join(cache.directory, name);
    const claim = join(cache.directory, ".cf-evict-" + name);
    writeFileSync(record, "");
    truncateSync(record, 64 * 1024 * 1024);
    utimesSync(record, 0, 0);
    writeFileSync(claim, "");
    await cache.reuse("level2d", "active", "", () => "first");
    expect(cache.stats).toMatchObject({ evicted: 0, unavailable: false });
    expect(readdirSync(cache.directory)).toEqual(expect.arrayContaining([name, ".cf-evict-" + name]));
    utimesSync(claim, 0, 0);
    await cache.reuse("level2d", "abandoned", "", () => "second");
    expect(cache.stats).toMatchObject({ evicted: 1, unavailable: false });
    expect(readdirSync(cache.directory)).toHaveLength(2);
    expect(await cache.reuse("level2d", "active", "", () => "rebuilt")).toBe("first");
    expect(await cache.reuse("level2d", "abandoned", "", () => "rebuilt")).toBe("second");
});

test("eviction only touches owned cache records and failed builds do not publish a cache product", async () => {
    const cache = new GameBuildCache(cacheBase);
    mkdirSync(cache.directory, { recursive: true });
    const retained = join(cache.directory, "unrelated.txt");
    writeFileSync(retained, "keep");
    const old = join(cache.directory, "a".repeat(64) + ".cf-cache");
    writeFileSync(old, "");
    truncateSync(old, 64 * 1024 * 1024);
    await cache.reuse("level2d", "fresh", "", () => ["ok"]);
    expect(cache.stats.evicted).toBe(1);
    expect(readFileSync(retained, "utf8")).toBe("keep");
    await expect(cache.reuse("model", "bad", "", () => { throw new Error("invalid model"); })).rejects.toThrow("invalid model");
    expect(readdirSync(cache.directory)).toHaveLength(2);
});

test("package:game flags enable persistent cache reuse across outputs, with clean bypass and no files in a build", async () => {
    const reports: any[] = [];
    const build = async (name: string, flags: string[]) => {
        const output = join(root, name), args = parsePackageArgs([project, output, "--stream", ...flags]);
        await packageGame(project, output, { ...args, onCache: (stats: unknown) => reports.push(stats) });
        expect(readdirSync(output).sort()).toEqual(["app", "game.cfgame.json", "game.provenance.json"]);
        return ["game.cfgame.json", "game.provenance.json", "app/game.html", "app/streams/file1.bin"]
            .map(file => readFileSync(join(output, file)).toString("base64"));
    };
    const cold = await build("first", ["--cache-dir", cacheBase]);
    expect(await build("next", ["--cache-dir", cacheBase])).toEqual(cold);
    expect(reports[0]).toMatchObject({ hits: 0, misses: 3 });
    expect(reports[1]).toMatchObject({ hits: 3, misses: 0 });
    const bypass = join(root, "bypass");
    expect(await build("clean", ["--no-cache", "--cache-dir", bypass])).toEqual(cold);
    expect(reports).toHaveLength(2);
    expect(readdirSync(root)).not.toContain("bypass");
    expect(await build("isolated", ["--cache-dir", join(root, "isolated", "app")])).toEqual(cold);
    expect(reports[2].unavailable).toBe(true);
    expect(readdirSync(join(root, "isolated", "app"))).not.toContain(BUILD_CACHE_FOLDER);
    expect(() => parsePackageArgs(["a", "b", "--cache-dir"])).toThrow(/cache directory/);
}, 60000);
