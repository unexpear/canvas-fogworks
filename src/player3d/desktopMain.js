/** @module desktopMain @description Dedicated unsigned player executable entry; runs bundled or updated game data with the installed player. */
const { app, dialog, protocol } = require("electron");
const path = require("path"), fs = require("fs");
const { launchDesktopGame } = require("./updateMenu");
protocol.registerSchemesAsPrivileged([{ scheme: "fogworks-game", privileges: { standard: true, secure: true } }]);
let launched = false;
const smoke = process.env.FOGWORKS_PLAYER_SMOKE === "1";
// The historical CLI player used its package name for the profile. Keep
// those hash-named slots accessible across branding changes, and never let
// a game title select the editor's (or another app's) user data directory.
const profile = smoke ? fs.mkdtempSync(path.join(require("os").tmpdir(), "fogworks-player-startup-"))
    : path.join(app.getPath("appData"), "canvas-fogworks-game");
fs.mkdirSync(profile, { recursive: true });
app.setPath("userData", profile);
app.setPath("sessionData", profile);
app.whenReady().then(async () => {
    const { gameMode, name, productName, version, updateFeed } = JSON.parse(fs.readFileSync(path.join(__dirname, "package.json"), "utf8"));
    if (process.platform === "win32") app.setAppUserModelId("com.canvasfogworks.game." + name);
    const icon = path.join(__dirname, "icon.png");
    const win = await launchDesktopGame({
        html: path.join(__dirname, "game.html"), mode: gameMode, title: productName, version, profile, updateFeed: smoke ? undefined : updateFeed,
        icon: fs.existsSync(icon) ? icon : undefined, show: !smoke
    });
    launched = true;
    if (!smoke) return;
    win.webContents.setBackgroundThrottling(false);
    const ready = await win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
        const deadline = performance.now() + 15000;
        const check = () => {
            const status = document.getElementById('status');
            if (status.dataset.state === 'error') return reject(new Error(status.textContent));
            if (typeof require !== 'undefined' || window.electronAPI) return reject(new Error('Unexpected player authority'));
            const canvas = document.getElementById('game');
            if (canvas && canvas.dataset.time !== undefined) {
                const note = document.getElementById('progress-note');
                if (note.textContent.startsWith('Progress error')) return reject(new Error(note.textContent));
                if (note.textContent === 'Progress restored.') return resolve(true);
                if (note.textContent === 'Progress saved.') {
                    note.textContent = 'Loading';
                    document.getElementById('load-progress').click();
                } else if (!note.textContent) {
                    document.getElementById('start').click();
                    note.textContent = 'Saving';
                    document.getElementById('save-progress').click();
                }
            }
            if (document.getElementById('scene')?.dataset.presented === 'true') {
                document.getElementById('stop').click();
                if (status.dataset.state !== 'stopped') return reject(new Error('Stop failed'));
                return resolve(true);
            }
            if (performance.now() > deadline) return reject(new Error('Player startup timed out'));
            setTimeout(check, 30);
        }; check();
    })`);
    if (!ready) throw new Error("Player startup failed");
    console.log("FOGWORKS_PLAYER_STARTUP_READY"); app.exit(0);
}).catch(error => {
    if (smoke) console.error(error.message); else dialog.showErrorBox("Cannot start game", error.message);
    app.exit(1);
});
app.on("window-all-closed", () => { if (launched) app.quit(); });
