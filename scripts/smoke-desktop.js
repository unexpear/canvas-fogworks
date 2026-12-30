/**
 * @module smoke-desktop
 * @description Exercise the editor's real export bridge, then launch both unsigned desktop games in fresh profiles.
 */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const root = path.resolve(__dirname, "..");

function launch(executable, args, cwd) {
    const run = spawnSync(executable, args, {
        cwd: root, encoding: "utf8", windowsHide: true, timeout: 180000,
        env: { ...process.env, TMPDIR: cwd, TMP: cwd, TEMP: cwd }
    });
    if (run.error) throw run.error;
    if (run.status !== 0) throw new Error((run.stdout + run.stderr).slice(-6000));
    return run.stdout;
}

function verify() {
    const destination = path.join(root, "release");
    fs.mkdirSync(destination, { recursive: true });
    const folder = fs.mkdtempSync(path.join(destination, "desktop-smoke-"));
    try {
        launch(require("electron"), [__filename, folder], folder);
        const files = JSON.parse(fs.readFileSync(path.join(folder, "players.json"), "utf8"));
        assert.equal(files.length, 2);
        for (const { executable, update, from, to, mode } of files) {
            assert.equal(path.dirname(path.dirname(executable)), fs.realpathSync.native(path.join(folder, "exports")));
            const output = launch(process.execPath, [path.join(__dirname, "smoke-player-startup.js"), executable], folder);
            assert.match(output, /Packaged player startup passed/);
            const data = fs.mkdtempSync(path.join(folder, "isolated-player-"));
            const steps = ["download", "activate", "paused"];
            if (mode === "2d") steps.splice(1, 0, "held");
            if (mode === "3d") {
                steps.unshift("scheduled");
                steps.push("beta", "back");
            }
            for (const step of steps) {
                const switched = launch(require("electron"), [path.join(__dirname, "smoke-desktop-update.js"),
                    path.join(path.dirname(executable), "resources", "app"), update, from, to, data, step], folder);
                assert.match(switched, /UPDATE_ROLLBACK_READY/);
            }
            if (mode === "2d") verifyFleetRollback(folder, executable, update, from, to);
        }
        console.log("Desktop installers, save checks, signed patch publishing, staged updates, channel switching and automatic rollback passed. Launched branded 2D and streamed 3D games, including 2D progress save and restore.");
    } finally {
        fs.rmSync(folder, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    }
}

function verifyFleetRollback(folder, executable, update, from, to) {
    // Independent installation. Confirm the update with a clean exit and
    // withdraw it on the next launch, without exposing the key to the player.
    const { createHash, createPrivateKey } = require("node:crypto");
    const { signRollback } = require("../src/runtime/rollbackOrder");
    const data = fs.mkdtempSync(path.join(folder, "fleet-player-"));
    const { release } = JSON.parse(fs.readFileSync(path.join(folder, "site", "2d-" + from + ".json")));
    const id = createHash("sha256").update(JSON.stringify(release)).digest("hex");
    const signature = signRollback(createPrivateKey(fs.readFileSync(path.join(folder, "private.cfkey"))), id);
    for (const step of ["download", "accepted", "withdrawn", "restored"]) {
        const result = launch(require("electron"), [path.join(__dirname, "smoke-desktop-update.js"),
            path.join(path.dirname(executable), "resources", "app"), update, from, to, data, step,
            step === "withdrawn" ? signature : ""], folder);
        assert.match(result, /UPDATE_ROLLBACK_READY/);
    }
    console.log("Fleet rollback passed. Verified both saves and the next offline launch.");
}

function editor() {
    const { app, dialog, ipcMain, Menu } = require("electron");
    const base = process.argv[2];
    const out = path.join(base, "exports");
    fs.mkdirSync(out);
    const site = path.join(base, "site");
    fs.mkdirSync(site);
    const key = path.join(base, "private.cfkey");
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: key });
    const profile = path.join(base, "profile");
    fs.mkdirSync(profile);
    app.setPath("userData", profile);
    app.setPath("sessionData", profile);
    let source, previous;
    dialog.showOpenDialog = async (_, options) => ({
        canceled: false, filePaths: [options.title === "Open Project" ? source :
            ["Check save compatibility", "Choose previous game build"].includes(options.title) ? previous :
                options.title?.startsWith("Sign the update") ? key : options.title === "Choose the public site folder" ? site : out]
    });
    dialog.showMessageBox = async (_, options) => {
        assert.equal(options.title, "Publish game update");
        assert.equal(options.defaultId, 0);
        assert.ok(options.detail.includes(site));
        return { response: 1 };
    };
    dialog.showErrorBox = (title, text) => { console.error(title, text); app.exit(1); };
    app.once("browser-window-created", (_, window) => {
        window.show = () => {};
        window.webContents.setBackgroundThrottling(false);
        window.webContents.once("did-finish-load", () => {
            setTimeout(() => exportBoth(window).then(() => app.exit(0), error => {
                console.error(error); app.exit(1);
            }), 200);
        });
    });
    async function exportBoth(window) {
        const files = [];
        const run = code => window.webContents.executeJavaScript(code);
        const host = process.platform === "win32" ? "windows" : "linux";
        assert.equal(await run("window.electronAPI.desktopTarget"), host);
        const publicKey = await run('window.electronAPI.gameUpdateKey("create")');
        assert.ok(fs.existsSync(key));
        for (const file of ["game.vde", "animated-3d.vde", "triangle.gltf", "triangle.bin"]) {
            fs.copyFileSync(path.join(root, "reference-projects", file), path.join(base, file));
        }
        for (const mode of ["2d", "3d"]) {
            source = path.join(base, mode === "2d" ? "game.vde" : "animated-3d.vde");
            const opened = new Promise(resolve => ipcMain.once("project-open-result", (_, result) => resolve(result)));
            Menu.getApplicationMenu().items[0].submenu.items.find(item => item.label === "Open...").click(null, window);
            assert.equal((await opened).ok, true);
            const game = fs.readFileSync(source, "utf8");
            const result = await run(`(async () => {
                const canvas = document.createElement("canvas");
                canvas.width = canvas.height = 256;
                canvas.getContext("2d").fillRect(0, 0, 128, 128);
                const api = window.electronAPI;
                const options = { cache: true, branding: { title: "Copper & Sky", version: "2.1.3",
                    updates: { url: "https://updates.example.org/copper/", publicKey: ${JSON.stringify(publicKey)},
                        ...(${mode === "3d"} ? { channel: "stable", channels: ["stable", "beta"] } : {}) },
                    icon: canvas.toDataURL().split(",")[1] }, cook: { target: api.desktopTarget,
                    optimize: true, meshRatio: 50, autoLod: true, textureCompression: "bc1", maxTextureSize: 1024 } };
                const args = [${JSON.stringify(game)}, ${JSON.stringify(source)}, options, "${mode}", [], ${mode === "3d"}];
                window.checkSave = () => api.checkGameSave(...args);
                const folder = await api.pickFolder();
                window.makeUpdate = fromGameId => {
                    const changed = JSON.parse(args[0]);
                    changed.document.saveMigrations = [{ fromGameId, versions: [1, 2, 3, 4, 5, 6] }];
                    const next = { ...options, branding: { ...options.branding, version: "2.2.0" } };
                    const rollout = { initial: 0, stages: [{ percent: 100, at: "2025-01-01T00:00Z" }],
                        ...(args[3] === "2d" && { monitor: { sampleSize: 20, failurePercent: 10 } }) };
                    return api.exportGameUpdate(folder, JSON.stringify(changed, null, 2), args[1], next, args[3], "", [], args[5], true, "folder", rollout);
                };
                window.installGame = () => api.exportDesktopGame(folder, ...args, true);
                return api.exportDesktopGame(folder, ...args);
            })()`);
            const appFolder = path.join(path.dirname(result.path), "resources", "app");
            const metadata = JSON.parse(fs.readFileSync(path.join(appFolder, "package.json"), "utf8"));
            assert.equal(metadata.version, "2.1.3");
            assert.equal(metadata.productName, "Copper & Sky");
            assert.equal(metadata.gameMode, mode);
            assert.equal(metadata.updateFeed.publicKey, publicKey);
            assert.match(fs.readFileSync(path.join(appFolder, "game.html"), "utf8"), /<title>Copper &amp; Sky<\/title>/);
            assert.ok(fs.statSync(path.join(appFolder, "icon.png")).size > 0);
            if (mode === "3d") assert.ok(fs.readdirSync(path.join(appFolder, "streams")).length > 0);
            assert.equal(fs.readFileSync(source, "utf8"), game);
            previous = path.join(appFolder, "game.html");
            const check = await run("window.checkSave()");
            assert.equal(check.compatible, true, check.messages.join(" "));
            assert.match(result.gameId, /^[a-f0-9]{64}$/);
            assert.equal(check.gameId, result.gameId);
            assert.equal(check.fromGameId, result.gameId);
            if (mode === "3d") {
                const installer = await run("window.installGame()");
                assert.equal(installer.gameId, result.gameId);
                assert.equal(path.extname(installer.path), host === "linux" ? ".run" : ".exe");
                assert.ok(fs.statSync(installer.path).size > 1024 * 1024);
                assert.ok(!fs.readdirSync(out).some(file => file.startsWith(".fogworks-")));
            }
            const update = await run(`window.makeUpdate("${result.gameId}")`);
            assert.notEqual(update.gameId, result.gameId);
            assert.match(update.update, /Accepts previous saves/);
            assert.match(update.update, /Incremental patch/);
            assert.ok(fs.existsSync(path.join(out, mode + "-" + result.gameId + ".json")));
            assert.ok(!fs.readdirSync(out).some(file => file.endsWith(".cfkey")));
            assert.ok(fs.statSync(update.path).size > 0);
            assert.match(update.update, /Published/);
            if (mode === "3d") assert.match(update.update, /Staged rollout/);
            const published = mode === "3d" ? path.join(site, "stable") : site;
            const names = fs.readdirSync(published);
            assert.equal(names.length, 3);
            for (const name of names) assert.deepEqual(fs.readFileSync(path.join(published, name)), fs.readFileSync(path.join(out, name)));
            files.push({ executable: result.path, mode, update: path.join(published, path.basename(update.path)), from: result.gameId, to: update.gameId });
        }
        fs.writeFileSync(path.join(base, "players.json"), JSON.stringify(files));
    }
    require("../dist/electron/main.js");
}

if (process.versions.electron) editor();
else if (["win32", "linux"].includes(process.platform)) verify();
else console.log("Desktop games are supported on Windows and Linux. Skipping desktop export.");
