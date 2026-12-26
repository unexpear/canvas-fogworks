/**
 * @module GameUpdate.test
 * @description Desktop update round trips, package and stream integrity, and separation of game content from player code.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { gameReference } from "../core/examples/ReferenceProjects";
import { serializeDocument } from "../core/document/Serializer";
import { gameHtml, type GamePackage } from "../core/export/GameExport";
import { collectGamePackage, externalizePackageStreams, game3DHtml, gameProvenance } from "../electron/GamePackageExport";
import { gameBuildId, type SaveBuild } from "../electron/SaveCompatibility";
import { compareGameVersions, createGameUpdate, readBundledGame, readGameUpdate, renderGameUpdate } from "./GameUpdate";

const brand = { title: "Copper & Snow ☃", version: "1.0.0" };
const updatedBrand = { title: brand.title, version: "1.0.1" };
const next = { ...updatedBrand, fromGameId: "0".repeat(64) };
const bundle = Buffer.from("trustedPlayerCode()");
const script = bundle.toString("base64");
const level = () => ({ content: serializeDocument(gameReference()), links: {} });
const twoD = (game: GamePackage = { entry: "level0", levels: { level0: level() } }) => ({ mode: "2d" as const, game });

async function spatial() {
    const file = resolve(__dirname, "../../reference-projects/animated-3d.vde");
    const serialized = await collectGamePackage(file, readFileSync(file, "utf8"));
    return { inline: { mode: "3d" as const, serialized },
        streamed: { mode: "3d" as const, ...externalizePackageStreams(serialized) } };
}

test("2D updates strip unplaced libraries, preserve the player code and match the real save identity", () => {
    const installed = gameHtml(twoD().game, script, brand);
    const { gameId: fromGameId } = readBundledGame(installed, "2d");
    const document = gameReference();
    document.metadata.project_name = "</script><script>malicious()</script> $& $' $`";
    document.assets3d = [{ kind: "mesh", id: "new", source: "editor-only.glb" }];
    const build = twoD({ entry: "level0", levels: { level0: { content: serializeDocument(document), links: {} } },
        saveMigrations: [{ fromGameId, versions: [5, 6] }] });
    const before = JSON.stringify(build);
    const data = createGameUpdate({ ...next, fromGameId, build });
    expect(JSON.stringify(build)).toEqual(before);
    expect(data.includes("editor-only.glb")).toBe(false);
    expect(data.includes(script)).toBe(false);
    const update = readGameUpdate(data);
    expect(update).toMatchObject({ ...next, fromGameId, mode: "2d", gameId: gameBuildId(build),
        migrations: [{ fromGameId, versions: [5, 6] }] });
    const html = renderGameUpdate(installed, update);
    expect(html).toBe(gameHtml(build.game, script, updatedBrand));
    expect(html).not.toContain("<script>malicious()");
    expect(readBundledGame(html, "2d")).toEqual({ gameId: update.gameId, build: update.build });
});

test("3D updates reconstruct the exact tagged manifest and provenance with or without streamed buffers", async () => {
    const { inline, streamed } = await spatial();
    expect(streamed.chunks.length).toBeGreaterThan(0);
    for (const [source, build] of [[inline, streamed], [streamed, inline]]) {
        const appVersion = "0.0.15";
        const original = gameProvenance(source.serialized, { appVersion, sourceRevision: "abc0123" });
        const installed = game3DHtml(source.serialized, bundle, original, brand);
        const { gameId: fromGameId } = readBundledGame(installed, "3d");
        expect(fromGameId).toBe(original.manifestSha256);
        const file = createGameUpdate({ ...next, fromGameId, build });
        const padded = Buffer.concat([Buffer.from("prefix"), file, Buffer.from("suffix")]);
        const update = readGameUpdate(padded.subarray(6, 6 + file.length));
        padded.fill(0);
        expect(update.gameId).toBe(gameBuildId(build));
        expect(update.build).toMatchObject(build);
        const html = renderGameUpdate(installed, update);
        const expected = gameProvenance(build.serialized, { appVersion, sourceRevision: null });
        expect(html).toBe(game3DHtml(build.serialized, bundle, expected, updatedBrand));
        expect(readBundledGame(html, "3d")).toEqual({ gameId: update.gameId, build: { mode: "3d", serialized: build.serialized } });
    }
});

test("damaged metadata, manifest and stream data are detected before activation", async () => {
    const { streamed } = await spatial();
    const bytes = createGameUpdate({ ...next, build: streamed });
    for (const at of [0, 9, bytes.indexOf(brand.title), bytes.indexOf("canvas-fogworks-game"), bytes.length - 1]) {
        expect(at).toBeGreaterThanOrEqual(0);
        const bad = Buffer.from(bytes);
        bad[at] ^= 1;
        expect(() => readGameUpdate(bad)).toThrow(/format|checksum/);
    }
    expect(() => readGameUpdate(bytes.subarray(0, 2))).toThrow(/size/);
    expect(() => readGameUpdate(bytes.subarray(0, -1))).toThrow(/checksum/);
    expect(() => readGameUpdate(Buffer.concat([bytes, Buffer.of(0)]))).toThrow(/checksum/);
});

test("a valid envelope digest cannot bypass inner package, stream and length validation", async () => {
    const { streamed } = await spatial();
    const bytes = createGameUpdate({ ...next, build: streamed });
    const checked = (input: Buffer) => {
        createHash("sha256").update(input.subarray(41)).digest().copy(input, 9);
        return readGameUpdate(input);
    };
    const badLength = Buffer.from(bytes);
    badLength.writeUInt32LE(0xffffffff, 41);
    expect(() => checked(badLength)).toThrow(/header size/);
    const badManifest = Buffer.from(bytes);
    badManifest[badManifest.indexOf("canvas-fogworks-game")] ^= 1;
    expect(() => checked(badManifest)).toThrow(/package ID/);
    const badStream = Buffer.from(bytes);
    badStream[badStream.length - 1] ^= 1;
    expect(() => checked(badStream)).toThrow(/stream/);
    expect(() => checked(Buffer.concat([bytes, Buffer.of(0)]))).toThrow(/extra/);
});

test("a creator cannot package an undeclared, missing or mismatched stream, nor override a virtual path", async () => {
    const { streamed } = await spatial();
    const create = (build: SaveBuild) => createGameUpdate({ ...next, build });
    expect(() => create({ ...streamed, chunks: [] })).toThrow(/stream/);
    expect(() => create({ ...streamed, chunks: [...streamed.chunks, ...streamed.chunks] })).toThrow(/stream/);
    const original = streamed.chunks[0];
    expect(() => create({ ...streamed, chunks: [{ ...original, id: "../other" }] })).toThrow(/stream/);
    const data = JSON.parse(streamed.serialized);
    data.levels[0].resources[0].path = "../outside";
    expect(() => create({ ...streamed, serialized: JSON.stringify(data) })).toThrow(/path/);
    original.bytes[0] ^= 1;
    expect(() => create(streamed)).toThrow(/stream/);
});

test("2D transitions and migration declarations must name valid levels and identities", () => {
    const campaign = twoD();
    const first = gameReference();
    first.nodes.get("goal")!.entity!.transitionTo = "next.vde";
    campaign.game.levels.level0.content = serializeDocument(first);
    const create = () => createGameUpdate({ ...next, build: campaign });
    expect(create).toThrow(/transition/);
    campaign.game.levels.level1 = level();
    campaign.game.levels.level0.links["next.vde"] = "level1";
    expect(readGameUpdate(create()).gameId).toBe(gameBuildId(campaign));
    campaign.game.saveMigrations = [{ fromGameId: next.fromGameId, versions: [999] }];
    expect(create).toThrow(/migration/);
});

test("configuration requires a valid title, distinct package hash, canonical version and numeric ordering", () => {
    const build = twoD();
    for (const patch of [{ title: "../external" }, { title: " Foo" }, { version: "1.1" }, { version: "00.2.0" },
        { version: "1.0.65536" }, { fromGameId: "deadbeef" }, { fromGameId: gameBuildId(build) }]) {
        expect(() => createGameUpdate({ ...next, build, ...patch })).toThrow();
    }
    expect(compareGameVersions("1.10.0", "1.9.99")).toBeGreaterThan(0);
    expect(compareGameVersions("0.1.65535", "1.0.0")).toBeLessThan(0);
    expect(compareGameVersions("1.0.0", "1.0.0")).toBe(0);
    expect(() => compareGameVersions("1.2.0-rc.1", "1.2.0")).toThrow();
});

test("wrong template modes, duplicate data elements and invalid 3D identities are rejected", async () => {
    const { inline } = await spatial();
    const page = game3DHtml(inline.serialized, bundle);
    const update = readGameUpdate(createGameUpdate({ ...next, build: twoD() }));
    expect(() => readBundledGame(page, "2d")).toThrow(/mode/);
    expect(() => readBundledGame(page + page, "3d")).toThrow(/ambiguous/);
    expect(() => readBundledGame(page.replace(gameBuildId(inline), next.fromGameId), "3d")).toThrow(/digest/);
    expect(() => readBundledGame(page.replace('data-sha256="' + gameBuildId(inline), 'data-sha256="' + next.fromGameId), "3d")).toThrow(/digest/);
    expect(() => renderGameUpdate(page, update)).toThrow(/mode/);
    expect(() => renderGameUpdate(gameHtml(twoD().game, script), { ...update, version: "</small>" })).toThrow(/version/);
});
