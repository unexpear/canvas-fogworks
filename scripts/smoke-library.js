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
const timeout = setTimeout(() => { console.error("Project library smoke timed out"); app.exit(1); }, 40000);

function editorBundle() {
    return buildSync({ stdin: { resolveDir: path.resolve(__dirname, ".."), loader: "tsx", contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { App } from "./src/app/App";
        import { gameplayFixture } from "./src/core/tests/fixtures/GameplayFixture";
        import { serializeDocument } from "./src/core/document/Serializer";
        const doc = gameplayFixture();
        for (const node of doc.nodes.values()) delete node.spatial3d;
        doc.nodes.get("lever").name = "Gate";
        doc.nodes.get("lever").entity = {};
        doc.assets3d = [{ id: "key", kind: "mesh", source: "models/key.glb", name: "Brass key" }];
        window.fixture = serializeDocument(doc);
        window.electronAPI = {
            onMenuCommand(fn) { window.menu = fn; return () => {}; },
            onFileOpened(fn) { window.openProject = content => fn({filePath:"scene.vde", content}); return () => {}; },
            reportProjectOpened(path, ok, message) { if (!ok) throw Error(message); },
            onRequestSave() { return () => {}; },
            async saveFile(path, text) { window.saved = text; return true; },
            async readProject3DFile() { throw Error("Source moved"); },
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
        const end = Date.now() + 5000;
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
    await click("Scenes & prefabs");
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
        fs.mkdirSync(process.env.FOGWORKS_SMOKE_ARTIFACTS, { recursive: true });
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
}

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1280, height: 800, useContentSize: true, show: false, enableLargerThanScreen: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
    try { await exercise(win.webContents); } finally { win.destroy(); }
    console.log("Project library smoke passed. Tested failed asset search, prefab placement, inspector edits, propagation, save, reopen, property revert, detach and undo.");
    clearTimeout(timeout);
    app.exit(0);
}).catch(error => { clearTimeout(timeout); console.error(error); app.exit(1); });
