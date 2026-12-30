/**
 * @module smoke-library
 * @description Exercises the real editor's library controls, inspector, undo, persistence and reopening with a temporary project.
 */
const { app, BrowserWindow } = require("electron");
const { buildSync } = require("esbuild");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const assert = require("node:assert/strict");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fogworks-library-"));
app.setPath("userData", path.join(temp, "profile"));
app.on("quit", () => {
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* Chromium can retain a profile lock. */ }
});
const timeout = setTimeout(() => { console.error("Project library smoke timed out"); app.exit(1); }, 60000);

function editorBundle() {
    return buildSync({ stdin: { resolveDir: path.resolve(__dirname, ".."), loader: "tsx", contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { App } from "./src/app/App";
        import { gameplayFixture } from "./src/core/tests/fixtures/GameplayFixture";
        import { createEmptyDocument } from "./src/core/document/Document";
        import { serializeDocument } from "./src/core/document/Serializer";
        const doc = gameplayFixture();
        for (const node of doc.nodes.values()) delete node.spatial3d;
        doc.nodes.get("lever").name = "Gate";
        doc.nodes.get("lever").entity = {};
        doc.assets3d = [{ id: "key", kind: "mesh", source: "models/key.gltf", name: "Brass key" }];
        window.fixture = serializeDocument(doc);
        const linked = createEmptyDocument();
        linked.metadata.project_name = "Control panel";
        const panel = { ...doc.nodes.get("lever"), id: "panel", name: "Panel" };
        linked.nodes.set(panel.id, panel);
        linked.rootNodeUuids.push(panel.id);
        window.sourceVersion = 1;
        window.modelReady = false;
        window.electronAPI = {
            desktopTarget: "linux",
            async pickFolder() { return "output"; },
            async exportDesktopGame(folder, doc, file, options, mode, fonts, stream, installer) {
                window.desktopOptions = { options, mode, stream, installer };
                return { path: "output/Copper", cache: "Build cache", cook: "Linux cook" };
            },
            async gameUpdateKey() { return "MCowBQYDK2VwAyEA" + "A".repeat(43) + "="; },
            async exportGameUpdate(folder, doc, file, options, mode, fromId, fonts, stream, incremental, publish, rollout) {
                window.updateOptions = { options, mode, fromId, stream, incremental, ...(publish && { publish }), ...(rollout && { rollout }) };
                return { path: "output/Copper.cfupdate", cache: "Build cache" };
            },
            async exportGame3D(folder, doc, file, fonts, options) {
                window.exportOptions = options;
                return { path: "output/game.html", cache: "Build cache", cook: "Linux cook" };
            },
            async projectSourceStamps(_, files) {
                return files.map(file => file.endsWith(".vde") ? String(window.sourceVersion) :
                    window.modelReady ? "present" : "unavailable");
            },
            async pickProjectScene() { return "scenes/panel.vde"; },
            async readProjectScene() {
                panel.style = { ...panel.style, opacity: window.sourceVersion / 10 };
                if (window.sourceVersion === 2) {
                    panel.children = ["indicator"];
                    linked.nodes.set("indicator", { ...panel, id: "indicator", name: "Indicator", parent: "panel", children: [] });
                }
                window.lastRead = window.sourceVersion;
                return { content: serializeDocument(linked), stamp: String(window.sourceVersion),
                    digest: String(window.sourceVersion).repeat(64) };
            },
            onMenuCommand(fn) { window.menu = fn; return () => {}; },
            onFileOpened(fn) { window.openProject = content => fn({filePath:"scene.vde", content}); return () => {}; },
            reportProjectOpened(path, ok, message) { if (!ok) throw Error(message); },
            onRequestSave() { return () => {}; },
            async saveFile(path, text) { window.saved = text; return true; },
            async readProject3DFile() {
                if (!window.modelReady) throw Error("Source moved");
                return "${fs.readFileSync(path.join(__dirname, "../src/core/tests/fixtures/triangle.gltf")).toString("base64")}";
            },
            async readRecovery() { return null; }, async writeRecovery() {}, confirmDiscard() { return true; }
        };
        createRoot(document.getElementById("root")).render(<App/>);
        window.field = name => document.querySelector('[aria-label="' + name + '"]');
        window.button = label => [...document.querySelectorAll('dialog button')].find(b => b.textContent.trim() === label);
        window.enter = (input, value) => {
            Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value").set.call(input, value);
            input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
        };
    ` }, bundle: true, platform: "browser", format: "iife", write: false }).outputFiles[0].text;
}

async function exercise(page) {
    const run = source => page.executeJavaScript(source);
    const wait = async condition => {
        const end = Date.now() + 8500;
        while (!await run("Boolean(" + condition + ")")) {
            if (Date.now() > end) throw new Error("Library check failed at " + condition + " in " +
                await run("(document.querySelector('dialog')||document.body).innerText.slice(0,600)"));
            await new Promise(done => setTimeout(done, 35));
        }
    };
    const act = async script => {
        await run(script + "; void 0");
        await run("new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true))))");
    };
    const click = async label => {
        const button = 'button(' + JSON.stringify(label) + ')';
        await wait(button + " && !" + button + ".disabled");
        await act(button + ".click()");
    };
    const library = () => act('field("Open project library").click()');
    const select = id => act('enter(document.querySelector("#cf-scene-node"),' + JSON.stringify(id) + ')');
    const save = async () => {
        await act('window.saved = null; menu("file.save")');
        await wait("window.saved");
        return JSON.parse(await run("window.saved")).document;
    };
    await page.loadFile(path.resolve(__dirname, "../src/app/index.html"));
    await run(editorBundle());
    await wait("window.openProject");
    await act("openProject(fixture)");
    await library();
    await wait('document.querySelector("dialog[open]")?.innerText.includes("1 failed")');
    await act('enter(field("Search project assets"), "brass")');
    await wait('document.querySelector("dialog").innerText.includes("Brass key")');
    await act('enter(field("Search project assets"), "absent")');
    await wait('document.querySelector("dialog").innerText.includes("0 of 1 assets")');
    await wait('button("Check now")');
    await act("window.modelReady = true");
    await wait('button("Assets")');
    await act('enter(field("Search project assets"), "")');
    await act(`document.querySelector('[aria-label="Project assets"] button[aria-expanded]').click()`);
    await click("Import settings");
    await act('enter(field("Model unit scale"), "0.01")');
    await act('enter(field("Source up axis"), "Z")');
    await act('enter(field("Near mesh"), "100")');
    await act('enter(field("Mesh LODs"), "custom")');
    await act('enter(field("Model LOD 1 error"), "0.015")');
    await act('enter(field("Model LOD 1 pixels"), "192")');
    await act('enter(field("Skeletal LODs"), "2")');
    await act('enter(field("Skeletal LOD 1 joints"), "24")');
    await act('enter(field("Skeletal LOD 1 pixels"), "144")');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        fs.mkdirSync(process.env.FOGWORKS_SMOKE_ARTIFACTS, { recursive: true });
        await act('field("Model LOD 1 triangles (%)").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "model-lods.png"), (await page.capturePage()).toPNG());
        await act('field("Skeletal LOD 1 joints").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "skeletal-lods.png"), (await page.capturePage()).toPNG());
    }
    await click("Apply & reimport");
    await wait('document.querySelector("dialog").innerText.includes("Applied import settings")');
    const modelSettings = { unitScale: 0.01, upAxis: "Z", meshRatio: 100,
        skeletalLods: [{ pixels: 144, joints: 24 }, { pixels: 64, joints: 8 }],
        lodLevels: [{ ratio: 50, error: 0.015, pixels: 192 }, { ratio: 25, error: 0.04, pixels: 64 }] };
    assert.deepEqual((await save()).assets3d[0].importSettings, modelSettings);
    await click("Scenes & prefabs");
    await click("Link .vde…");
    await wait('button("Sync now")');
    await click("Place instance");
    const panelId = await run('document.querySelector("#cf-scene-node").value');
    await act("window.sourceVersion = 2");
    await wait('window.lastRead === 2');
    const synced = await save();
    assert.equal(synced.nodes[panelId].style.opacity, 0.2);
    assert.equal(synced.nodes[synced.nodes[panelId].children[0]].name, "Indicator");
    await act('menu("edit.undo")');
    await wait('document.querySelector("dialog").innerText.includes("Local snapshot retained")');
    const undone = await save();
    assert.equal(undone.nodes[panelId].style.opacity, 0.1);
    assert.deepEqual(undone.nodes[panelId].children, []);
    await click("Sync now");
    const resynced = await save();
    assert.equal(resynced.nodes[panelId].style.opacity, 0.2);
    assert.equal(resynced.nodes[panelId].children.length, 1);
    await select(panelId);
    await click("Edit in scene");
    await act('enter(field("Node opacity"), "0.75")');
    await library();
    await act("window.sourceVersion = 3");
    await click("Review conflicts");
    await wait('field("Decision 1")');
    assert.equal((await save()).nodes[panelId].style.opacity, 0.75);
    assert.ok(await run('button("Apply and sync").disabled'));
    await act('enter(field("Decision 1"), "incoming")');
    await click("Apply and sync");
    await wait('!field("Decision 1")');
    assert.equal((await save()).nodes[panelId].style.opacity, 0.3);
    await act('menu("edit.undo")');
    assert.equal((await save()).nodes[panelId].style.opacity, 0.75);
    await act('menu("edit.redo")');
    assert.equal((await save()).nodes[panelId].style.opacity, 0.3);
    await click("Unlink");
    await click("Remove");
    await click("Remove prefab");
    await select("lever");
    await act('enter(field("Prefab name"), "Vault door")');
    await click("Create prefab");
    await click("Place instance");
    const id = await run('document.querySelector("#cf-scene-node").value');
    assert.ok(id && id !== "lever");
    await click("Edit in scene");
    await act('enter(field("Node opacity"), "0.35")');
    await library();
    await wait('document.querySelector("dialog")?.innerText.includes("style.opacity")');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "library.png"), (await page.capturePage()).toPNG());
    }
    await click("Apply to all");
    const first = await save();
    assert.equal(first.nodes.lever.style.opacity, 0.35);
    assert.equal(first.nodes[id].geometry.x, 32);
    assert.equal(first.prefabs[0].instances.length, 2);
    const file = path.join(temp, "saved.vde");
    fs.writeFileSync(file, await run("window.saved"));
    await act("openProject(" + JSON.stringify(fs.readFileSync(file, "utf8")) + ")");
    await wait("!document.querySelector('dialog')");
    await library();
    await click("Scenes & prefabs");
    await select(id);
    await click("Edit in scene");
    await act('enter(field("Node opacity"), "0.6")');
    await library();
    await click("Revert");
    await click("Detach");
    assert.equal((await save()).prefabs[0].instances.length, 1);
    await act('menu("edit.undo")');
    const last = await save();
    assert.equal(last.prefabs[0].instances.length, 2);
    assert.equal(last.nodes[id].style.opacity, 0.35);
    await select(id);
    await click("Edit in scene");
    await act('enter(field("Node opacity"), "0.7")');
    await library();
    await select("lever");
    await click("Edit in scene");
    await act('enter(field("Node opacity"), "0.5")');
    await library();
    await click("Apply to all");
    await wait('field("Decision 1")');
    await click("Cancel review");
    assert.equal((await save()).prefabs[0].nodes[0].style.opacity, 0.35);
    await click("Apply to all");
    await act('enter(field("Decision 1"), "local")');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "conflict.png"), (await page.capturePage()).toPNG());
    }
    await click("Apply decisions");
    const resolved = await save();
    assert.equal(resolved.nodes[id].style.opacity, 0.7);
    assert.equal(resolved.prefabs[0].nodes[0].style.opacity, 0.5);
    await select("camera");
    await act('enter(field("Prefab name"), "Hinge")');
    await click("Create prefab");
    await act('enter(document.querySelector("#cf-place-parent"), "lever")');
    await click("Nest in Vault door");
    const nested = await save();
    assert.equal(nested.prefabs[0].nested[0].prefabId, nested.prefabs[1].id);
    assert.equal(nested.nodes.lever.children.length, 1);
    assert.equal(nested.nodes[id].children.length, 1);
    await click("Vault door");
    await act('document.querySelector(".cl-hierarchy summary").click()');
    await act('enter(field("Nested child prefab"), ' + JSON.stringify(nested.prefabs[1].id) + ')');
    await click("Add branch");
    const branches = (await save()).nodes.lever.children;
    assert.equal(branches.length, 2);
    const rows = `document.querySelectorAll('[aria-label="Prefab hierarchy"] button')`;
    await act(rows + '[2].click()');
    await click("Move up");
    assert.deepEqual((await save()).nodes.lever.children, [branches[1], branches[0]]);
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await act('document.querySelector(".cl-hierarchy").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "hierarchy.png"), (await page.capturePage()).toPNG());
    }
    await click("Remove branch…");
    await click("Remove branch");
    const reduced = await save();
    assert.deepEqual(reduced.nodes.lever.children, [branches[0]]);
    assert.deepEqual(reduced.nodes[id].children, nested.nodes[id].children);
    assert.deepEqual(reduced.assets3d[0].importSettings, modelSettings);
    await click("Place spawn template");
    const prepared = await save();
    const template = prepared.prefabs[0].instances.find(i => i.spawnTemplate);
    assert.ok(template && prepared.nodes[template.rootId].hidden);
    assert.equal(prepared.nodes[template.rootId].children.length, 1);
    await act("openProject(window.saved)");
    await wait("!document.querySelector('dialog')");
    await act('menu("file.export")');
    const showExport = async () => {
        if (!await run('!!field("Game export preset")')) {
            await act('[...document.querySelectorAll("button")].find(b => b.textContent === "Export").click()');
        }
        await wait('field("Game export preset")');
    };
    await showExport();
    await act('enter(field("Game export preset"), "linux")');
    await act('document.querySelector("[data-export-preset-settings] summary").click()');
    await act('enter(field("3D texture limit"), "512")');
    await act('enter(field("GPU texture compression"), "etc1")');
    await act('field("Automatic mesh LODs").click()');
    await act('enter(field("LOD 1 triangles (%)"), "58")');
    await act('enter(field("LOD 1 error"), "0.015")');
    await act('enter(field("LOD 1 pixels"), "192")');
    await act('enter(field("LOD 2 pixels"), "48")');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await act('field("LOD 1 pixels").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "lods.png"), (await page.capturePage()).toPNG());
    }
    await act('field("Build desktop installer").click()');
    await act('enter(field("Mesh simplification"), "50")');
    await act('field("Stream 3D assets in desktop and CLI").click()');
    await act('field("Custom game branding").click()');
    await act('enter(field("Game title"), "Copper")');
    await run(`new Promise(resolve => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 32;
        const ctx = canvas.getContext("2d");
        ctx.fillStyle = "#e79961";
        ctx.fillRect(4,4,24,24);
        canvas.toBlob(blob => {
            const data = new DataTransfer();
            data.items.add(new File([blob], "icon.png", { type: "image/png" }));
            const input = field("Game icon PNG");
            input.files = data.files;
            input.dispatchEvent(new Event("change", { bubbles: true }));
            resolve(true);
        });
    })`);
    await wait(`document.querySelector('[alt="Game icon"]')?.naturalWidth === 256`);
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await act('field("Game title").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "export.png"), (await page.capturePage()).toPNG());
    }
    await act('field("Automatic game updates").click()');
    await act('enter(field("HTTPS update folder"), "https://games.example.org/copper/")');
    await act('enter(field("Available channels"), "stable,beta,nightly")');
    await act('enter(field("Update channel"), "beta")');
    await act('[...document.querySelectorAll("button")].find(b => b.textContent === "Create key…").click()');
    await wait('field("Public verification key").value.length === 60');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await act('field("HTTPS update folder").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "automatic-updates.png"), (await page.capturePage()).toPNG());
    }
    await act('enter(field("Preset name"), "Handheld")');
    await act('[...document.querySelectorAll("button")].find(b => b.textContent === "Save as new").click()');
    await wait('field("Game export preset").value === "user:Handheld"');
    await act('menu("dev.folders")');
    await act('menu("file.export")');
    await showExport();
    assert.equal(await run('field("Game export preset").value'), "user:Handheld");
    await act('document.querySelector("[data-export-game-3d]").click()');
    await wait("window.exportOptions");
    const { branding, ...settings } = await run("window.exportOptions");
    assert.deepEqual(settings, { cache: true, cook: { target: "linux", maxTextureSize: 512, optimize: true,
        textureCompression: "etc1", meshRatio: 50, autoLod: true, lodLevels: [
            { ratio: 58, error: 0.015, pixels: 192 }, { ratio: 25, error: 0.04, pixels: 48 }
        ] } });
    assert.equal(branding.title, "Copper");
    assert.equal(branding.updates.url, "https://games.example.org/copper/");
    assert.equal(branding.updates.channel, "beta");
    assert.deepEqual(branding.updates.channels, ["stable", "beta", "nightly"]);
    assert.equal(branding.updates.publicKey.length, 60);
    assert.match(branding.icon, /^iVBORw0KGgoAAAANSUhEUgAAAQAAAAEA/);
    await act(`document.querySelector('[data-export-desktop="3d"]').click()`);
    await wait("window.desktopOptions");
    await act('field("Game update target").closest("details").open = true');
    await act('enter(field("Game update target"), "3d")');
    await act('enter(field("Previous game ID"), "ab".repeat(32))');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await act('field("Game update target").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "game-update.png"), (await page.capturePage()).toPNG());
    }
    await act('[...document.querySelectorAll("button")].find(b => b.textContent === "Export game update…").click()');
    await wait("window.updateOptions");
    assert.deepEqual(await run("window.updateOptions"), { options: { ...settings, branding }, mode: "3d",
        fromId: "ab".repeat(32), stream: true, incremental: false });
    await act('window.updateOptions = null; enter(field("Patch publishing"), "folder")');
    await act('field("Staged rollout").click()');
    await act('enter(field("Initial rollout (%)"), "5")');
    await act('field("Monitor and pause automatically").click()');
    await act('enter(field("Recent startup reports"), "40")');
    await act('enter(field("Pause at failure rate (%)"), "15")');
    await act('field("Resume automatically").click()');
    await act('enter(field("Quiet period (minutes)"), "90")');
    await act('enter(field("Maximum automatic resumes"), "2")');
    await act('[...document.querySelectorAll("button")].find(b => b.textContent === "Add stage").click()');
    await act('enter(field("Stage 1 total (%)"), "40")');
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await act('field("Stage 1 time (UTC)").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "rollout.png"), (await page.capturePage()).toPNG());
        await act('field("Pause at failure rate (%)").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "monitor.png"), (await page.capturePage()).toPNG());
        await act('field("Maximum automatic resumes").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "resume.png"), (await page.capturePage()).toPNG());
        await act('field("Patch publishing").scrollIntoView({block:"center"})');
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "update-channels.png"), (await page.capturePage()).toPNG());
    }
    await act('[...document.querySelectorAll("button")].find(b => b.textContent === "Export and publish…").click()');
    await wait("window.updateOptions");
    assert.equal(await run("window.updateOptions.publish"), "folder");
    assert.deepEqual(await run("window.updateOptions.rollout.monitor"), { sampleSize: 40, failurePercent: 15,
        resume: { minutes: 90, maxAttempts: 2 } });
    assert.deepEqual(await run("[window.updateOptions.rollout.initial, ...window.updateOptions.rollout.stages.map(s => s.percent)]"),
        [5, 40, 100]);
    assert.equal(await run("window.updateOptions.options.branding.updates.channel"), "beta");
    assert.deepEqual(await run("window.desktopOptions"), { options: { ...settings, branding }, mode: "3d", stream: true, installer: true });
    await act('menu("dev.folders")');
    await act('field("Open Logic editor").click()');
    await wait(`document.querySelector('[data-logic-item="action-spawn"]')`);
    await act(`document.querySelector('[data-logic-item="action-spawn"]').click()`);
    await wait('field("Behavior template ID")');
    assert.match(await run('field("Behavior template ID").innerText'), /Spawn · Vault door · 2 nodes/);
    await act('enter(field("Behavior template ID"), ' + JSON.stringify(template.rootId) + ')');
    assert.equal(await run('field("Behavior template ID").value'), template.rootId);
}

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, enableLargerThanScreen: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
    try { await exercise(win.webContents); } finally { win.destroy(); }
    console.log("Project library smoke passed. Tested import settings, automatic reimport, linked scene and prefab conflicts, cancel, undo, redo, overrides, branch edits, save, reopen, export preset persistence and spawn templates in Logic.");
    clearTimeout(timeout);
    app.exit(0);
}).catch(error => { clearTimeout(timeout); console.error(error); app.exit(1); });
