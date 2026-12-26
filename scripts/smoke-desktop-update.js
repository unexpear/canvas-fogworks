/**
 * @module smoke-desktop-update
 * @description Drive the real native update menu in an exported desktop player with a private app-data directory.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { app, dialog } = require("electron");

const [gameDir, file, fromGameId, toGameId] = process.argv.slice(2);
const mode = JSON.parse(fs.readFileSync(path.join(gameDir, "package.json"), "utf8")).gameMode;
const data = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "update-smoke-"));
app.setPath("appData", data);
const slots = path.join(data, "canvas-fogworks-game", "player-progress");
let current, error, confirmed = false;
app.on("browser-window-created", (_, win) => {
    win.show = () => {};
    const apply = win.setMenu.bind(win);
    win.setMenu = menu => {
        apply(menu);
        if (menu?.getMenuItemById("install-update")) current = { win, menu };
    };
});
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
dialog.showMessageBox = async (_, options) => {
    if (!options.buttons) error = new Error(options.message + " " + options.detail);
    else confirmed = true;
    return { response: 1 };
};
dialog.showErrorBox = (_, message) => { console.error(message); app.exit(1); };

async function wait(check) {
    for (let n = 0; n < 800; n++) {
        if (error) throw error;
        if (await check()) return;
        await pause(50);
    }
    throw new Error("Timed out waiting for desktop update. " + check);
}
const js = source => current.win.webContents.executeJavaScript(source);
async function change(id, version) {
    const old = current;
    const command = old.menu.getMenuItemById(id);
    assert.equal(command.enabled, true);
    confirmed = false;
    command.click(null, old.win);
    await wait(() => current !== old && old.win.isDestroyed());
    assert.equal(confirmed, true);
    assert.equal(await js('document.querySelector("header small").textContent'), version);
    assert.equal(await js("typeof require === 'undefined' && !window.electronAPI && !!window.playerProgress"), true);
}
async function run() {
    await wait(() => current);
    assert.equal(current.menu.getMenuItemById("rollback").enabled, false);
    const slot = id => path.join(slots, id + ".json");
    const progress = async button => {
        await js(`document.getElementById("progress-note").textContent = ""; document.getElementById("${button}-progress").click()`);
        await wait(() => js('document.getElementById("progress-note").textContent'));
        assert.equal(await js('document.getElementById("progress-note").textContent'),
            button === "save" ? "Progress saved." : "Progress restored.");
    };
    if (mode === "2d") {
        await js('document.getElementById("start").click()');
        await progress("save");
        assert.equal(JSON.parse(fs.readFileSync(slot(fromGameId))).gameId, fromGameId);
    }
    await change("install-update", "v2.2.0");
    assert.equal(current.win.webContents.getURL(), "fogworks-game://player/game.html");
    if (mode === "2d") {
        await progress("load");
        await progress("save");
        assert.equal(JSON.parse(fs.readFileSync(slot(toGameId))).gameId, toGameId);
    } else {
        assert.equal(await js('document.getElementById("game-data").dataset.sha256'), toGameId);
        assert.equal(await js('document.getElementById("scene").dataset.presented'), "true");
    }
    await change("rollback", "v2.1.3");
    if (mode === "2d") {
        await progress("load");
        assert.ok(fs.existsSync(slot(toGameId)));
    } else assert.equal(await js('document.getElementById("game-data").dataset.sha256'), fromGameId);
    console.log("UPDATE_ROLLBACK_READY " + mode);
}
require(path.join(gameDir, "main.cjs"));
run().then(() => app.exit(0), e => { console.error(e); app.exit(1); });
