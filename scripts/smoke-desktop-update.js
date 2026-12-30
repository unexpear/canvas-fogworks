/**
 * @module smoke-desktop-update
 * @description Drive the real native update menu in an exported desktop player with a private app-data directory.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { setTimeout: pause } = require("node:timers/promises");
const { app, dialog } = require("electron");

const [gameDir, file, fromGameId, toGameId, data, step, rollbackSignature] = process.argv.slice(2);
const mode = JSON.parse(fs.readFileSync(path.join(gameDir, "package.json"), "utf8")).gameMode;
app.setPath("appData", data);
const fetched = [];
const reports = [];
// Check the same signed announcement before its first stage, then after it on the next launch.
if (step === "scheduled") {
    const now = Date.now, offset = now() - Date.parse("2024-12-31T00:00:00Z");
    Date.now = () => now() - offset;
}
// Deliver the actual signed release over an in-memory transport. No external service is needed in CI.
globalThis.fetch = async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(url.origin, "https://updates.example.org");
    const name = path.basename(url.pathname);
    if (url.pathname.startsWith("/copper/rollouts/")) {
        assert.equal(mode, "2d");
        assert.match(name, /^[0-9a-f]{64}$/);
        assert.equal(options.credentials, "omit");
        if (options.method === "POST") {
            reports.push(JSON.parse(options.body));
            return new Response(null, { status: 204 });
        }
        const held = step === "held";
        return Response.json({ id: name, check: url.searchParams.get("check"), state: held ? "automatic" : "active",
            ...(step === "withdrawn" && { state: "rollback", rollbackSignature }),
            epoch: 1, healthy: held ? 18 : 0, failed: held ? 2 : 0, triggerFailures: held ? 2 : 0,
            recent: held ? 20 : 0, recentFailed: held ? 2 : 0 });
    }
    const channel = mode === "2d" ? "" : step === "beta" ? "beta/" : "stable/";
    assert.equal(url.pathname, "/copper/" + channel + name);
    fetched.push(name);
    if (step === "beta") return new Response(null, { status: 404 });
    const target = path.join(path.dirname(file), name);
    return fs.existsSync(target) ? new Response(fs.readFileSync(target)) : new Response(null, { status: 404 });
};
const slots = path.join(data, "canvas-fogworks-game", "player-progress");
let current, error, restored, confirmed = false;
app.on("browser-window-created", (_, win) => {
    win.show = () => {};
    const apply = win.setMenu.bind(win);
    win.setMenu = menu => {
        apply(menu);
        if (menu?.getMenuItemById("install-update")) current = { win, menu };
    };
});
dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [mode === "3d" ? file.replace(/\.cfupdate$/, ".cfpatch") : file] });
dialog.showMessageBox = async (_, options) => {
    if (options.title === "Fleet rollback" && step === "withdrawn") {
        restored = options;
        return { response: 0 };
    }
    if (options.title === "Automatic rollback" && options.type === "warning" && step === "activate" && mode === "2d") {
        restored = options;
        return { response: 0 };
    }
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
async function switchChannel(name) {
    const command = current.menu.getMenuItemById("channel-" + name);
    confirmed = false;
    command.click(null, current.win);
    await wait(() => current.menu.getMenuItemById("update-status")?.label === "Restart to use " + name);
    assert.equal(confirmed, true);
    assert.equal(current.menu.getMenuItemById("check").enabled, false);
}
async function run() {
    await wait(() => current);
    assert.equal(current.menu.getMenuItemById("rollback").enabled, step === "activate" || step === "accepted");
    if (mode === "3d") {
        assert.equal(current.menu.getMenuItemById(step === "beta" ? "channel-beta" : "channel-stable").checked, true);
    } else assert.ok(!current.menu.getMenuItemById("channel"));
    if (step === "held") {
        assert.match(current.menu.getMenuItemById("update-status").label, /Rollout paused/);
        assert.equal(current.menu.getMenuItemById("automatic").checked, true);
        assert.equal(await js('document.querySelector("header small").textContent'), "v2.1.3");
        assert.deepEqual(fetched, []);
        assert.deepEqual(reports, []);
        return;
    }
    if (step === "scheduled") {
        await wait(() => current.menu.getMenuItemById("check").enabled);
        assert.match(current.menu.getMenuItemById("update-status").label, /Scheduled/);
        assert.deepEqual(fetched, ["3d-" + fromGameId + ".json"]);
        assert.equal(await js('document.querySelector("header small").textContent'), "v2.1.3");
        return;
    }
    if (step === "beta" || step === "back") {
        await wait(() => current.menu.getMenuItemById("check").enabled);
        assert.equal(current.menu.getMenuItemById("automatic").checked, step === "beta");
        assert.deepEqual(fetched, step === "beta" ? ["3d-" + fromGameId + ".json"] : []);
        assert.equal(await js('document.querySelector("header small").textContent'), "v2.1.3");
        if (step === "beta") {
            assert.equal(current.menu.getMenuItemById("update-status").label, "Up to date");
            await switchChannel("stable");
        }
        return;
    }
    const slot = id => path.join(slots, id + ".json");
    const progress = async button => {
        await js(`document.getElementById("progress-note").textContent = ""; document.getElementById("${button}-progress").click()`);
        await wait(() => js('document.getElementById("progress-note").textContent'));
        assert.equal(await js('document.getElementById("progress-note").textContent'),
            button === "save" ? "Progress saved." : "Progress restored.");
    };
    if (step === "download") {
        if (mode === "2d") {
            await js('document.getElementById("start").click()');
            await progress("save");
            assert.equal(JSON.parse(fs.readFileSync(slot(fromGameId))).gameId, fromGameId);
        }
        await wait(() => current.menu.getMenuItemById("check").enabled);
        assert.match(current.menu.getMenuItemById("update-status").label, /ready for next launch/);
        assert.deepEqual(fetched, [mode + "-" + fromGameId + ".json", path.basename(file).replace(/\.cfupdate$/, ".cfpatch")]);
        const share = current.menu.getMenuItemById("startup-reports");
        assert.equal(share.checked, false);
        if (mode === "2d") {
            share.click(null, current.win);
            // Electron toggles the old checkbox before invoking the async click handler.
            // Only the rebuilt menu reflects consent read back from disk.
            await wait(() => current.menu.getMenuItemById("startup-reports") !== share &&
                current.menu.getMenuItemById("startup-reports").checked);
        }
        assert.equal(await js('document.querySelector("header small").textContent'), "v2.1.3");
        return;
    }
    if (step === "withdrawn" || step === "restored") {
        if (step === "withdrawn") {
            await wait(() => restored);
            assert.match(restored.message, /withdrew v2\.2\.0.*v2\.1\.3/);
        }
        assert.equal(current.menu.getMenuItemById("automatic").checked, false);
        assert.equal(await js('document.querySelector("header small").textContent'), "v2.1.3");
        assert.deepEqual(fetched, []);
        await progress("load");
        assert.ok(fs.existsSync(slot(toGameId)));
        return;
    }
    if (step === "paused") {
        assert.equal(current.menu.getMenuItemById("automatic").checked, false);
        assert.deepEqual(fetched, []);
        await change("install-update", "v2.2.0");
    }
    assert.equal(current.win.webContents.getURL(), "fogworks-game://player/game.html");
    if (mode === "2d") {
        await progress("load");
        await progress("save");
        assert.equal(JSON.parse(fs.readFileSync(slot(toGameId))).gameId, toGameId);
    } else {
        assert.equal(await js('document.getElementById("game-data").dataset.sha256'), toGameId);
        assert.equal(await js('document.getElementById("scene").dataset.presented'), "true");
    }
    if (step === "accepted") {
        assert.ok(current.menu.getMenuItemById("startup-check"));
        console.log("UPDATE_ROLLBACK_READY", mode, step);
        current.win.close();
        await wait(() => current.win.isDestroyed());
        return;
    }
    if (mode === "2d" && step === "activate") {
        assert.equal(current.menu.getMenuItemById("startup-reports").checked, true);
        const failed = current.win;
        failed.webContents.forcefullyCrashRenderer();
        await wait(() => restored && current.win !== failed && failed.isDestroyed());
        await wait(() => reports.length);
        assert.deepEqual(reports.map(r => r.outcome), ["failed"]);
        assert.deepEqual(Object.keys(reports[0]).sort(), ["epoch", "outcome", "receipt"]);
        assert.match(restored.message, /v2\.1\.3/);
        assert.match(restored.detail, /Automatic updates are paused/);
        assert.equal(await js('document.querySelector("header small").textContent'), "v2.1.3");
    } else await change("rollback", "v2.1.3");
    if (mode === "2d") {
        await progress("load");
        assert.ok(fs.existsSync(slot(toGameId)));
    } else assert.equal(await js('document.getElementById("game-data").dataset.sha256'), fromGameId);
    assert.equal(current.menu.getMenuItemById("automatic").checked, false);
    if (mode === "3d" && step === "paused") await switchChannel("beta");
}
require(path.join(gameDir, "main.cjs"));
run().then(() => { console.log("UPDATE_ROLLBACK_READY " + mode + " " + step); app.exit(0); }, e => { console.error(e); app.exit(1); });
