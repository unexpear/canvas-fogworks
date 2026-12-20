/** @module smoke-logic @description Electron visual scripting check for node creation, real pin drags, preview and project round trips. */
const { app, BrowserWindow } = require("electron");
const { buildSync } = require("esbuild");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "fogworks-logic-"));
app.setPath("userData", path.join(temp, "profile"));
app.on("quit", () => {
    try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* Chromium can hold the temporary profile open. */ }
});
const timeout = setTimeout(() => { console.error("Visual scripting smoke timed out"); app.exit(1); }, 30_000);

function editorBundle() {
    return buildSync({ stdin: { resolveDir: path.resolve(__dirname, ".."), loader: "tsx", contents: `
        import React from "react";
        import { createRoot } from "react-dom/client";
        import { LogicEditor } from "./src/app/LogicEditor";
        import { ActionDispatcher } from "./src/core/actions/ActionDispatcher";
        import { gameReference } from "./src/core/examples/ReferenceProjects";
        import { deserializeDocument, serializeDocument } from "./src/core/document/Serializer";

        const doc = window.savedProject ? deserializeDocument(window.savedProject) : gameReference();
        if (!window.savedProject) doc.nodes.get("goal")!.entity = {};
        const dispatcher = new ActionDispatcher(doc);
        const root = createRoot(document.getElementById("root")!);
        const serialize = () => serializeDocument(dispatcher.getDocument());
        function render() {
            root.render(<LogicEditor dispatcher={dispatcher} initialId="goal"
                onClose={() => root.unmount()} onSave={() => { window.savedProject = serialize(); }}/>);
        }
        dispatcher.onChange(render);
        window.logicSmoke = {
            serialize,
            node: id => dispatcher.getDocument().nodes.get("goal")?.entity?.behavior?.nodes.find(n => n.id === id)
        };
        render();
    ` }, bundle: true, platform: "browser", format: "iife", write: false }).outputFiles[0].text;
}

async function check(page) {
    const html = '<!doctype html><style>body{margin:0;font:14px system-ui,sans-serif}</style><div id="root"></div>';
    const bundle = editorBundle();
    const run = script => page.executeJavaScript(script);
    const open = async content => {
        await page.loadURL("data:text/html," + encodeURIComponent(html));
        await run("window.savedProject = " + JSON.stringify(content) + ";\n" + bundle);
    };
    const frame = () => run("new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))");
    const wait = async condition => {
        const deadline = Date.now() + 4000;
        while (!await run("Boolean(" + condition + ")")) {
            if (Date.now() > deadline) throw new Error("Visual scripting check failed at " + condition
                + " in " + await run("document.body.innerText.slice(-350)"));
            await new Promise(resolve => setTimeout(resolve, 25));
        }
    };
    const element = selector => "document.querySelector(" + JSON.stringify(selector) + ")";
    const click = async selector => {
        const button = element(selector);
        await wait(button + " && !" + button + ".disabled");
        await run(button + ".click()");
    };
    const testRecipe = async () => {
        const before = await run("logicSmoke.serialize()");
        for (let i = 1; i <= 3; i++) {
            const message = "uses = " + i + " · " + (i === 3 ? "Win" : "Checkpoint");
            await click('[aria-label="Test event"]');
            await wait(element("[data-logic-result]") + "?.textContent.includes(" + JSON.stringify(message) + ")");
        }
        if (before !== await run("logicSmoke.serialize()")) throw new Error("Preview modified the project");
    };
    // Use Chromium's actual hit testing and pointer capture, including the current canvas scale.
    const center = async selector => run(`(() => {
        const button = ${element(selector)};
        const box = button.getBoundingClientRect();
        const x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height / 2);
        if (!button.contains(document.elementFromPoint(x, y))) throw new Error("Pin is obscured: " + button.ariaLabel);
        return { x, y };
    })()`);
    const wire = async (output, target) => {
        await frame();
        const from = await center('[data-output="' + output + '"]');
        const to = await center('[data-input="' + target + '"]');
        page.sendInputEvent({ type: "mouseMove", ...from });
        page.sendInputEvent({ type: "mouseDown", button: "left", clickCount: 1, ...from });
        page.sendInputEvent({ type: "mouseMove", modifiers: ["leftButtonDown"], ...to });
        page.sendInputEvent({ type: "mouseUp", button: "left", clickCount: 1, ...to });
        const [id, port] = output.split(".");
        await wait(`logicSmoke.node("${id}")?.${port} === "${target}"`);
    };

    await open(null);
    await click('[data-logic-preset="interact"]');
    await wait(element('[data-logic-node="check"]'));
    await click('[data-logic-node="check"] button');
    await testRecipe();
    if (process.env.FOGWORKS_SMOKE_ARTIFACTS) {
        await frame();
        const screenshot = await page.capturePage();
        if (screenshot.isEmpty()) throw new Error("Empty visual scripting capture");
        fs.mkdirSync(process.env.FOGWORKS_SMOKE_ARTIFACTS, { recursive: true });
        fs.writeFileSync(path.join(process.env.FOGWORKS_SMOKE_ARTIFACTS, "logic.png"), screenshot.toPNG());
    }

    await click('[data-logic-item="delay"]');
    await wait(element('[data-logic-node="delay1"]'));
    await wait('logicSmoke.node("check")?.onTrue === "win" && logicSmoke.node("delay1")?.next === null');
    await wire("check.onTrue", "delay1");
    await wire("delay1.next", "win");
    await click('[aria-label="Undo"]');
    await wait('logicSmoke.node("delay1")?.next === null && logicSmoke.node("check")?.onTrue === "delay1"');
    await click('[aria-label="Redo"]');
    await wait('logicSmoke.node("delay1")?.next === "win"');
    await click('[aria-label="Save project"]');
    await wait("window.savedProject");
    const file = path.join(temp, "logic.vde");
    fs.writeFileSync(file, await run("window.savedProject"));
    await open(fs.readFileSync(file, "utf8"));
    await wait('logicSmoke.node("check")?.onTrue === "delay1" && logicSmoke.node("delay1")?.next === "win"');
    await wait(element('[data-wire="delay1.next"]'));
    await testRecipe();
    await wait(element('[data-logic-node="delay1"].visited'));
    await wait(element('[data-logic-result]') + '.textContent.includes("1 s")');
    const beforeGroup = await run("logicSmoke.serialize()");
    await click('[data-logic-node="check"] .lg-caption');
    await run(element('[data-logic-node="delay1"] .lg-caption')
        + ".dispatchEvent(new MouseEvent('click', { shiftKey: true, bubbles: true }))");
    await wait('document.querySelectorAll("[data-logic-node].chosen").length === 2');
    await click('[aria-label="Copy nodes"]');
    await click('[aria-label="Paste nodes"]');
    await wait('logicSmoke.node("branch1")?.onTrue === "delay2" && logicSmoke.node("branch1").onFalse === null && logicSmoke.node("delay2")?.next === null');
    await click('[aria-label="Delete nodes"]');
    await wait('!logicSmoke.node("branch1") && !logicSmoke.node("delay2")');
    await click('[aria-label="Undo"]');
    await wait('logicSmoke.node("branch1")?.onTrue === "delay2"');
    await click('[aria-label="Undo"]');
    await wait('!logicSmoke.node("branch1") && !logicSmoke.node("delay2")');
    if (await run("logicSmoke.serialize()") !== beforeGroup) throw new Error("Group undo changed the original graph");
}

app.whenReady().then(async () => {
    const win = new BrowserWindow({ width: 1440, height: 850, show: false, useContentSize: true, enableLargerThanScreen: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, offscreen: true, backgroundThrottling: false } });
    win.setContentSize(1440, 850);
    try { await check(win.webContents); }
    finally { win.destroy(); }
    console.log("Visual scripting smoke passed. Tested three interactions, two wire drags, group copy/paste and deletion, undo, redo, save, reopen and delayed victory.");
    clearTimeout(timeout);
    app.exit(0);
}).catch(error => {
    clearTimeout(timeout);
    console.error(error);
    app.exit(1);
});
