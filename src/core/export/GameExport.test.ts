/**
 * @module GameExport.test
 * @description Owned game fixture runs to completion, and offline export refuses missing dependencies and safely embeds authored text.
 */
import { gameReference } from "../examples/ReferenceProjects";
import { serializeDocument } from "../document/Serializer";
import { gameDocumentTargets, gameHtml } from "./GameExport";
import { stepGameplay } from "../runtime/GameplaySession";
import { worldFrom, NO_INPUT } from "../runtime/World";

test("owned reference is playable to victory through the shared gameplay session", () => {
    const doc = gameReference(), before = serializeDocument(doc);
    let world = worldFrom(doc);
    for (let i = 0; i < 300 && world.outcome === "running"; i++) world = stepGameplay(doc, world,
        { controlled: "player", input: { ...NO_INPUT, right: true } }).world;
    expect(world.outcome).toBe("won"); expect(serializeDocument(doc)).toBe(before);
});
test("HTML uses a self-contained player and escapes closing-script injection", () => {
    const doc = gameReference(); doc.metadata.project_name = "</script><script>alert(1)</script>";
    const content = serializeDocument(doc);
    expect(gameDocumentTargets(content)).toEqual([]);
    const html = gameHtml({ entry: "first", levels: { first: { content, links: {} } } }, "AA==");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("data:text/javascript;base64,AA==");
    expect(html).toContain('id="input-settings"');
    expect(html).toContain('id="input-summary"');
    expect(html).toContain("connect-src 'none'");
});
test("unpackaged transitions and nonportable image URLs block export", () => {
    const doc = gameReference(); doc.nodes.get("goal")!.entity!.transitionTo = "next.vde";
    expect(() => gameHtml({ entry: "first", levels: { first: { content: serializeDocument(doc), links: {} } } }, "AA==")).toThrow("Unpackaged");
    doc.nodes.get("player")!.src = "https://example.com/image.png";
    doc.nodes.get("player")!.type = "core.image";
    expect(() => gameDocumentTargets(serializeDocument(doc))).toThrow("Embed image assets");
});
test.each([true, false])("editor templates preserve standalone output and progress identity (compact %s)", compact => {
    const doc = gameReference();
    const encode = () => compact ? JSON.stringify(JSON.parse(serializeDocument(doc))) : serializeDocument(doc);
    const before = encode();
    const goal = doc.nodes.get("goal")!;
    doc.prefabs = [{
        id: "finish", name: "Unused image", rootId: "image",
        nodes: [{ ...goal, id: "image", parent: null, children: [], type: "core.image", src: "unplaced.png",
            entity: { transitionTo: "unplaced.vde" } }],
        instances: [{ rootId: "goal", nodeIds: [{ templateId: "image", nodeId: "goal" }] }]
    }];
    const content = encode();
    const game = { entry: "first", levels: { first: { content, links: {} } } };
    expect(gameDocumentTargets(content)).toEqual([]);
    const html = gameHtml(game, "AA==");
    const payload = JSON.parse(html.match(/id="project">(.+?)<\/script>/)![1]);
    expect(payload.levels.first.content).toBe(before);
    const exported = JSON.parse(payload.levels.first.content).document;
    expect(exported.prefabs).toBeUndefined();
    expect(exported.nodes.goal).toEqual(goal);
    expect(game.levels.first.content).toBe(content);
});

test("an unplaced 3D prefab and its mesh stay outside a playable 2D export", () => {
    const doc = gameReference();
    const render = () => gameHtml({ entry: "first", levels: { first: { content: serializeDocument(doc), links: {} } } }, "AA==");
    const original = render();
    doc.assets3d = [{ kind: "mesh", id: "key", source: "key.glb" }];
    const spatial3d = { transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 },
        scale: { x: 1, y: 1, z: 1 } }, renderable: { meshAssetId: "key" } };
    doc.prefabs = [{ id: "door", name: "Door", rootId: "door", instances: [],
        nodes: [{ ...doc.nodes.get("goal")!, id: "door", parent: null, children: [], spatial3d }] }];
    expect(render()).toBe(original);
    doc.nodes.get("goal")!.spatial3d = spatial3d;
    expect(render).toThrow(/2D games only/);
});
