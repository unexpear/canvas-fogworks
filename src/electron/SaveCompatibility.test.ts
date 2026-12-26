/** @module SaveCompatibility.test @description Player parity, campaign regressions and bounded inspection of unsigned game artifacts. */
import { createHash } from "crypto";
import { mkdtempSync, readFileSync, rmSync, truncateSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join, resolve } from "path";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { gameHtml, type GamePackage } from "../core/export/GameExport";
import { worldFrom } from "../core/runtime/World";
import { gameplayFixture } from "../core/tests/fixtures/GameplayFixture";
import { emptyCampaign, rememberLevel, withCampaign } from "../runtime/CampaignProgress";
import { createPackageReader } from "../runtime/GamePackage";
import { captureProgress2D, serializeProgress } from "../runtime/PlayerProgress";
import { PlayerSession3D } from "../runtime/PlayerSession3D";
import { collectGameLevels } from "./GameHtmlExport";
import { collectGamePackage, externalizePackageStreams, game3DHtml, gameProvenance } from "./GamePackageExport";
import { checkSaveCompatibility, checkSaveFile, gameBuildId, SAVE_CHECK_LIMIT, type SaveBuild } from "./SaveCompatibility";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const level = () => ({ content: serializeDocument(gameReference()), links: {} });
const build2D = (game: GamePackage = { entry: "level0", levels: { level0: level() } }) => ({ mode: "2d" as const, game });
const save2D = (id: string, levelKey = "level0") => captureProgress2D(worldFrom(gameReference()), id, levelKey, "player");

test.each([true, false])("2D ID matches the shipped player for unsaved edits and stripped libraries, compact %s", async compact => {
    const doc = gameReference();
    doc.metadata.project_name = "</script> Snow ❄";
    doc.assets3d = [{ kind: "mesh", id: "key", source: "key.glb" }];
    doc.prefabs = [{ id: "finish", name: "Unused", rootId: "goal", nodes: [doc.nodes.get("goal")!], instances: [] }];
    const content = compact ? JSON.stringify(JSON.parse(serializeDocument(doc))) : serializeDocument(doc);
    const build = build2D({ entry: "level0", levels: { level0: { content, links: {} } } });
    const page = gameHtml(build.game, "AA==");
    const shipped = JSON.parse(page.match(/id="project">(.+?)<\/script>/)![1]);
    const id = sha256(JSON.stringify(shipped));
    expect(id).not.toBe(sha256(JSON.stringify(build.game)));
    expect(gameBuildId(build)).toBe(id);
    expect(gameBuildId(build2D(await collectGameLevels(null, content)))).toBe(id);
    const before = JSON.stringify(build);
    await expect(checkSaveCompatibility(build, page)).resolves.toMatchObject({ kind: "build", compatible: true, fromGameId: id });
    await expect(checkSaveCompatibility(build, serializeProgress(save2D(id)))).resolves.toMatchObject({
        kind: "save", compatible: true, gameId: id, fromGameId: id, version: 5
    });
    expect(JSON.stringify(build)).toBe(before);
});

test("previous export requires a declared migration and saves require their exact version", async () => {
    const original = build2D(), fromGameId = gameBuildId(original), page = gameHtml(original.game, "AA==");
    const doc = gameReference(); doc.background = "#123456";
    const current = async () => build2D(await collectGameLevels(null, serializeDocument(doc)));
    const changed = await current();
    expect(gameBuildId(changed)).not.toBe(fromGameId);
    const saved = save2D(fromGameId);
    await expect(checkSaveCompatibility(changed, page)).resolves.toMatchObject({ compatible: false, fromGameId });
    await expect(checkSaveCompatibility(changed, serializeProgress(saved))).resolves.toMatchObject({ compatible: false });
    doc.saveMigrations = [{ fromGameId, versions: [1] }];
    const allowed = await current();
    const policy = await checkSaveCompatibility(allowed, page);
    expect(policy).toMatchObject({ compatible: true, fromGameId, gameId: gameBuildId(allowed) });
    expect(policy.messages.join(" ")).toMatch(/versions 1.*actual saves/);
    const failed = await checkSaveCompatibility(allowed, serializeProgress(saved));
    expect(failed.compatible).toBe(false);
    expect(failed.messages.join(" ")).toMatch(/not covered.*version 5/i);
    const legacy = { ...saved, version: 1, behaviors: undefined, lifecycle: undefined, data: undefined };
    await expect(checkSaveCompatibility(allowed, JSON.stringify(legacy))).resolves.toMatchObject({ compatible: true, version: 1 });
    await expect(checkSaveCompatibility(allowed, JSON.stringify({ ...legacy, power: 9 }))).resolves.toMatchObject({ compatible: false });
});

test("v6 migration checks every visited level, including stale player, tile and missing-level references", async () => {
    const fromGameId = "a".repeat(64);
    const build = build2D({ entry: "level0", levels: { level0: level(), level1: level(), level2: level() },
        saveMigrations: [{ fromGameId, versions: [6] }] });
    let campaign = rememberLevel(emptyCampaign(), save2D(fromGameId, "level1"));
    campaign = rememberLevel(campaign, save2D(fromGameId, "level2"));
    const save = withCampaign(save2D(fromGameId), campaign);
    const text = serializeProgress(save);
    await expect(checkSaveCompatibility(build, text)).resolves.toMatchObject({ compatible: true, version: 6 });
    save.playerId = "deleted";
    save.campaign!.levels[0].cells = [["removed-map", 0, 0, 1]];
    save.campaign!.levels[1].level = "constructor";
    const failed = await checkSaveCompatibility(build, serializeProgress(save));
    expect(failed.compatible).toBe(false);
    expect(failed.messages).toEqual([
        expect.stringMatching(/Active.*level0.*player/), expect.stringMatching(/Visited.*level1.*tile cell/),
        expect.stringMatching(/Visited.*constructor.*Missing/)
    ]);
    save.campaign!.levels[0].gameId = "b".repeat(64);
    expect((await checkSaveCompatibility(build, JSON.stringify(save))).messages.join(" ")).toMatch(/snapshot build/);
});

test("a structurally valid save still needs its gameplay declarations and pending behavior owner", async () => {
    const build = build2D({ entry: "level0", levels: { level0: level(), level1: level() } });
    const id = gameBuildId(build);
    const active = save2D(id), other = save2D(id, "level1");
    active.data!.game.push(["lostCounter", 9]);
    other.behaviors!.push({ owner: "deleted", other: null, event: "start", cursor: "next", stack: [], remaining: 1, steps: 1 });
    const saved = serializeProgress(withCampaign(active, rememberLevel(emptyCampaign(), other)));
    const report = await checkSaveCompatibility(build, saved);
    expect(report.compatible).toBe(false);
    expect(report.messages).toEqual([
        expect.stringMatching(/Active.*Undeclared gameplay variable.*lostCounter/),
        expect.stringMatching(/Visited.*behavior owner/)
    ]);
});

test("previous HTML catches removed levels and changed player IDs even when migration is allowed", async () => {
    const old = build2D({ entry: "level0", levels: { level0: level(), level1: level() } });
    const doc = gameReference();
    delete doc.nodes.get("player")!.entity!.player;
    doc.nodes.get("floor")!.entity = { player: true, body: "dynamic" };
    const current = build2D({ entry: "level0", levels: { level0: { content: serializeDocument(doc), links: {} } },
        saveMigrations: [{ fromGameId: gameBuildId(old), versions: [5, 6] }] });
    const check = await checkSaveCompatibility(current, gameHtml(old.game, "AA=="));
    expect(check.compatible).toBe(false);
    expect(check.messages.join(" ")).toMatch(/level0.*player.*Missing.*level1/);
});

function spatialGame() {
    const doc = gameplayFixture();
    const second = serializeDocument(doc);
    doc.nodes.get("lever")!.entity!.transitionTo = "next.vde";
    return { format: "canvas-fogworks-game", version: 1, entry: "level0", requiredCapabilities: ["spatial3d-v1"], files: [],
        levels: [{ id: "level0", links: [{ target: "next.vde", level: "level1" }], resources: [], content: serializeDocument(doc) },
            { id: "level1", links: [], resources: [], content: second }] };
}

test("3D checks run the real player restore for active and migrated campaign actors", async () => {
    const previous = JSON.stringify(spatialGame()), fromGameId = sha256(previous);
    const session = new PlayerSession3D(createPackageReader(previous), "level0", fromGameId);
    await session.start(); session.interact();
    const active = JSON.parse(session.saveProgress());
    expect(active.spawns).toHaveLength(1);
    session.stop();
    const visited = { ...active, level: "level1" };
    const save = withCampaign(active, rememberLevel(emptyCampaign(), visited));
    const build: SaveBuild = { mode: "3d", serialized: JSON.stringify({ ...spatialGame(), saveMigrations: [{ fromGameId, versions: [6] }] }) };
    await expect(checkSaveCompatibility(build, previous)).resolves.toMatchObject({ compatible: true, kind: "build", fromGameId });
    await expect(checkSaveCompatibility(build, serializeProgress(save))).resolves.toMatchObject({ compatible: true });
    save.campaign!.levels[0].spawns[0].templateId = "deleted";
    const broken = await checkSaveCompatibility(build, serializeProgress(save));
    expect(broken.compatible).toBe(false);
    expect(broken.messages).toEqual([expect.stringMatching(/Visited.*level1.*reference/)]);
    const wrongProfile = await checkSaveCompatibility(build, serializeProgress(save2D(fromGameId)));
    expect(wrongProfile.compatible).toBe(false);
    expect(wrongProfile.messages.join(" ")).toMatch(/profile/);
});

test("streamed builds use their own hash and verify real model dependencies in memory", async () => {
    const project = resolve(__dirname, "../../reference-projects/animated-3d.vde");
    const raw = JSON.parse(readFileSync(project, "utf8"));
    raw.document.nodes.triangle.entity = { player: true, body: "dynamic" };
    raw.document.nodes.triangle.spatial3d.collider = { kind: "box", halfExtents: { x: 1, y: 1, z: 1 } };
    const inline = await collectGamePackage(project, JSON.stringify(raw));
    const session = new PlayerSession3D(createPackageReader(inline), "level0", sha256(inline));
    await session.start();
    const text = session.saveProgress();
    session.stop();
    const streamed: SaveBuild = { mode: "3d", ...externalizePackageStreams(inline) };
    expect(streamed.chunks).toHaveLength(1);
    expect(gameBuildId(streamed)).not.toBe(sha256(inline));
    await expect(checkSaveCompatibility({ mode: "3d", serialized: inline }, text)).resolves.toMatchObject({ compatible: true });
    await expect(checkSaveCompatibility(streamed, text)).resolves.toMatchObject({ compatible: false });
    const native = JSON.stringify({ ...JSON.parse(text), gameId: sha256(streamed.serialized) });
    await expect(checkSaveCompatibility(streamed, native)).resolves.toMatchObject({ compatible: true });
    const html = game3DHtml(streamed.serialized, Buffer.from("throw Error('must never run')"));
    await expect(checkSaveCompatibility(streamed, html)).resolves.toMatchObject({ compatible: true });
    streamed.chunks![0].bytes[0] ^= 1;
    const broken = await checkSaveCompatibility(streamed, native);
    expect(broken.compatible).toBe(false);
    expect(broken.messages.join(" ")).toMatch(/stream hash mismatch/);
});

test("previous 3D HTML, raw manifest and unsigned provenance identify the same exact build", async () => {
    const serialized = JSON.stringify(spatialGame()), build: SaveBuild = { mode: "3d", serialized };
    const provenance = gameProvenance(serialized, { appVersion: "0.0.14", sourceRevision: null });
    const html = game3DHtml(serialized, Buffer.from("unused"));
    for (const input of [serialized, html, JSON.stringify(provenance)]) {
        const report = await checkSaveCompatibility(build, input);
        expect(report).toMatchObject({ compatible: true, fromGameId: sha256(serialized), kind: "build" });
        expect(report.messages.join(" ")).toMatch(/actual save/);
        await expect(checkSaveCompatibility(build2D(), input)).resolves.toMatchObject({ compatible: false });
    }
    await expect(checkSaveCompatibility(build, html.replace(`data-sha256="${sha256(serialized)}"`, `data-sha256="${"0".repeat(64)}"`))).rejects.toThrow(/integrity/);
    await expect(checkSaveCompatibility(build, JSON.stringify({ ...provenance, manifestSha256: "bad" }))).rejects.toThrow(/provenance/);
    await expect(checkSaveCompatibility(build, serialized + "\n")).resolves.toMatchObject({ compatible: false });
});

test("unrelated files, ambiguous HTML and oversized UTF-8 save records are refused", async () => {
    const build = build2D(), html = gameHtml(build.game, "AA==");
    for (const input of ["broken", "null", "{}", serializeDocument(gameReference()), html + html, "<script>throw 1</script>"]) {
        await expect(checkSaveCompatibility(build, input)).rejects.toThrow();
    }
    const oversized = JSON.stringify({ ...save2D(gameBuildId(build)), junk: "雪".repeat(700000) });
    expect(oversized.length).toBeLessThan(2 * 1024 * 1024);
    await expect(checkSaveCompatibility(build, oversized)).rejects.toThrow(/2MiB/);
    await expect(checkSaveCompatibility(build, oversized.slice(0, -1))).rejects.toThrow(/2MiB/);
});

test("file checks leave player data untouched and refuse invalid encoding and oversized inputs", async () => {
    const directory = mkdtempSync(join(tmpdir(), "fogworks-save-check-"));
    try {
        const file = join(directory, "save.json"), build = build2D();
        const text = serializeProgress(save2D(gameBuildId(build)));
        writeFileSync(file, text);
        await expect(checkSaveFile(build, file)).resolves.toMatchObject({ compatible: true, version: 5 });
        expect(readFileSync(file, "utf8")).toBe(text);
        writeFileSync(file, Buffer.from([0xff]));
        await expect(checkSaveFile(build, file)).rejects.toThrow();
        truncateSync(file, SAVE_CHECK_LIMIT + 1);
        await expect(checkSaveFile(build, file)).rejects.toThrow(/128 MiB/);
    } finally { rmSync(directory, { recursive: true, force: true }); }
});
