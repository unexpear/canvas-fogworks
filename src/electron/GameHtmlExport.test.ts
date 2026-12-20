/** @module GameHtmlExport.test @description Offline asset resolution, live return links and exclusive publication. */
import { mkdtempSync, promises as fs, readdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { gameReference } from "../core/examples/ReferenceProjects";
import { serializeDocument } from "../core/document/Serializer";
import { gameHtml } from "../core/export/GameExport";
import { collectGameLevels, publishGameHtml } from "./GameHtmlExport";
const { linkedLevelPath, readLinkedLevel } = require("./linkedLevel");

let temp: string, project: string;
beforeEach(() => {
    temp = mkdtempSync(join(tmpdir(), "fogworks-html-"));
    project = join(temp, "entry.vde");
    writeFileSync(project, serializeDocument(gameReference()));
});
afterEach(() => rmSync(temp, { recursive: true, force: true }));

test("a linked image is self-contained after export and a return link preserves live edits", async () => {
    const entry = gameReference(), next = gameReference();
    entry.nodes.get("goal")!.entity!.transitionTo = "next.vde";
    entry.saveMigrations = [{ fromGameId: "a".repeat(64), versions: [6] }];
    next.nodes.get("goal")!.entity!.transitionTo = "entry.vde";
    Object.assign(next.nodes.get("player")!, { type: "core.image", src: "my%20sprite.png" });
    writeFileSync(join(temp, "my sprite.png"), Buffer.from([1, 2, 3]));
    writeFileSync(join(temp, "next.vde"), serializeDocument(next));
    const live = serializeDocument(entry);
    const transitioned = await readLinkedLevel(linkedLevelPath(project, "next.vde"));
    const game = await collectGameLevels(project, live);
    rmSync(join(temp, "my sprite.png"));
    const html = gameHtml(game, "AA==");
    expect(html).not.toContain("my%20sprite");
    expect(html).toContain("data:image/png;base64,AQID");
    expect(game.saveMigrations).toEqual(entry.saveMigrations);
    expect(Object.keys(game.levels)).toHaveLength(2);
    const second = game.levels[game.levels[game.entry].links["next.vde"]];
    expect(second.content).toEqual(transitioned);
    expect(second.links["entry.vde"]).toBe(game.entry);
    expect(game.levels[game.entry].content).toBe(live);
});

test("transition path and size limits apply before offline packaging", async () => {
    const entry = gameReference();
    entry.nodes.get("goal")!.entity!.transitionTo = "next.vde";
    const content = serializeDocument(entry);
    await expect(collectGameLevels(null, content)).rejects.toThrow(/Save the project/);
    writeFileSync(join(temp, "next.vde"), "");
    truncateSync(join(temp, "next.vde"), 20_000_001);
    await expect(collectGameLevels(project, content)).rejects.toThrow(/20 MB/);
    entry.nodes.get("goal")!.entity!.transitionTo = "../outside.vde";
    await expect(collectGameLevels(project, serializeDocument(entry))).rejects.toThrow(/outside/);
});

test.each(["game.html", "game-3d.html"])("concurrent exports never overwrite %s or leave staging debris", async name => {
    const destination = join(temp, name);
    const results = await Promise.allSettled(["first", "second"].map(text => publishGameHtml(destination, text)));
    expect(results.filter(result => result.status === "fulfilled")).toHaveLength(1);
    const winner = results[0].status === "fulfilled" ? "first" : "second";
    await expect(publishGameHtml(destination, "third")).rejects.toThrow(/already exists/);
    expect(readFileSync(destination, "utf8")).toBe(winner);
    expect(readdirSync(temp).sort()).toEqual(["entry.vde", name]);
});

test("a folder without hard links still refuses replacement and failed writes leave no staging files", async () => {
    const destination = join(temp, "game.html");
    const link = jest.spyOn(fs, "link").mockRejectedValue(Object.assign(new Error("No links"), { code: "ENOTSUP" }));
    try {
        await publishGameHtml(destination, "retained");
        await expect(publishGameHtml(destination, "replacement")).rejects.toThrow(/already exists/);
    } finally { link.mockRestore(); }
    const write = jest.spyOn(fs, "writeFile").mockRejectedValueOnce(new Error("Disk full"));
    try {
        await expect(publishGameHtml(join(temp, "game-3d.html"), "failed")).rejects.toThrow("Disk full");
    } finally { write.mockRestore(); }
    expect(readFileSync(destination, "utf8")).toBe("retained");
    expect(readdirSync(temp).sort()).toEqual(["entry.vde", "game.html"]);
});

test("entry and linked levels omit editor templates before resolving their images", async () => {
    const entry = gameReference(), next = gameReference();
    entry.nodes.get("goal")!.entity!.transitionTo = "next.vde";
    for (const doc of [entry, next]) {
        const goal = doc.nodes.get("goal")!;
        doc.prefabs = [{
            id: "template", name: "Template", rootId: "image",
            nodes: [{ ...goal, type: "core.image", src: "missing.png", id: "image", parent: null, children: [] }],
            instances: [{ rootId: "goal", nodeIds: [{ templateId: "image", nodeId: "goal" }] }]
        }];
    }
    const linked = serializeDocument(next);
    writeFileSync(join(temp, "next.vde"), linked);
    const game = await collectGameLevels(project, serializeDocument(entry));
    expect(Object.keys(game.levels)).toHaveLength(2);
    for (const level of Object.values(game.levels)) {
        const raw = JSON.parse(level.content);
        expect(raw.document.prefabs).toBeUndefined();
        expect(raw.document.nodes.goal.id).toBe("goal");
    }
    expect(readFileSync(join(temp, "next.vde"), "utf8")).toBe(linked);
});
