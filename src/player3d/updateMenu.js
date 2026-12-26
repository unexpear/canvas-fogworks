/**
 * @module updateMenu
 * @description Native game updates, startup recovery and rollback. No file or update authority is exposed to the game renderer.
 */
const fs = require("node:fs");
const { clipboard, dialog, Menu } = require("electron");
const { readBundledGame, renderGameUpdate } = require("../runtime/GameUpdate");
const { createGameWindow } = require("./desktopWindow");
const { DesktopUpdates, readUpdateFile } = require("./DesktopUpdates");

async function firstFrame(win) {
    win.webContents.setBackgroundThrottling(false);
    let timeout;
    try {
        await Promise.race([
            win.webContents.executeJavaScript(`new Promise((resolve, reject) => {
                const check = () => {
                    const status = document.getElementById("status");
                    if (status?.dataset.state === "error") return reject(new Error(status.textContent));
                    if (document.getElementById("game")?.dataset.time !== undefined ||
                        document.getElementById("scene")?.dataset.presented === "true") return resolve(true);
                    setTimeout(check, 50);
                };
                check();
            })`),
            new Promise((_, reject) => { timeout = setTimeout(() => reject(new Error("The game did not display its first frame.")), 30000); })
        ]);
    } finally {
        clearTimeout(timeout);
        if (!win.isDestroyed()) win.webContents.setBackgroundThrottling(true);
    }
}

async function launchDesktopGame({ html, title, version, mode, profile, icon, show = true, progressPreload }) {
    const trusted = fs.readFileSync(html, "utf8");
    const { gameId } = readBundledGame(trusted, mode);
    const store = new DesktopUpdates(profile, { title, version, mode, gameId });
    let busy = false;

    async function open(update) {
        const page = update ? renderGameUpdate(trusted, update) : undefined;
        const chunks = update ? update.build.chunks ?? [] : undefined;
        const win = await createGameWindow(html, { show: false, mode, icon, page, chunks, progressPreload,
            preferredSaveSource: update?.fromGameId });
        try {
            await firstFrame(win);
            return win;
        } catch (error) { win.destroy(); throw error; }
    }

    async function change(win, action) {
        if (busy || win.isDestroyed()) return;
        busy = true;
        try {
            let install, button, target, detail;
            if (action === "install") {
                const choice = await dialog.showOpenDialog(win, {
                    title: "Install game update", properties: ["openFile"],
                    filters: [{ name: "Fogworks game update", extensions: ["cfupdate"] }]
                });
                if (choice.canceled || !choice.filePaths.length) return;
                const bytes = await readUpdateFile(choice.filePaths[0]);
                target = store.inspect(bytes);
                const migration = target.migrations.find(item => item.fromGameId === store.current.gameId);
                detail = "Only install updates from a source you trust. This file is unsigned.\n\n" + (migration
                    ? "This update accepts saves from the current build for save versions " + migration.versions.join(", ") + "."
                    : "No save migration from this build is declared. Your previous saves will remain available after rollback.");
                button = "Install update";
                install = () => store.install(bytes, open);
            } else {
                target = action === "original" ? store.original : await store.previous();
                detail = "The earlier version will use its own save slot. Your current saves will be kept.";
                button = "Roll back";
                install = () => store.rollback(target, open);
            }
            if (win.isDestroyed()) return;
            const confirmation = await dialog.showMessageBox(win, {
                type: "warning", title: button, buttons: ["Cancel", button], defaultId: 0, cancelId: 0, noLink: true,
                message: `${title} · v${store.current.version} → v${target.version}`,
                detail: detail + "\n\nThe game will restart. Save any progress you want to keep before continuing."
            });
            if (confirmation.response !== 1 || win.isDestroyed()) return;
            const next = await install();
            present(next);
            win.destroy();
        } catch (error) {
            if (!win.isDestroyed()) await dialog.showMessageBox(win, {
                type: "error", message: "Could not switch game versions.", detail: error.message
            });
        } finally { busy = false; }
    }

    function present(win) {
        const current = store.current;
        const updated = current.version !== version;
        const menu = Menu.buildFromTemplate([{ label: "Game", submenu: [
            { label: "Version " + current.version, enabled: false },
            { label: "Copy game ID", click: () => clipboard.writeText(current.gameId) },
            { type: "separator" },
            { id: "install-update", label: "Install update…", click: () => change(win, "install") },
            { id: "rollback", label: "Roll back…", enabled: updated, click: () => change(win, "rollback") },
            { id: "original", label: "Restore bundled version " + version + "…", enabled: updated, click: () => change(win, "original") },
            { type: "separator" }, { role: "close" }
        ] }]);
        win.setMenu(menu);
        win.setAutoHideMenuBar(false);
        win.setMenuBarVisibility(true);
        if (show) win.show();
    }

    const { player, warnings } = await store.start(open);
    present(player);
    if (warnings.length) await dialog.showMessageBox(player, {
        type: "warning", message: "An update could not start. Running version " + store.current.version + ".",
        detail: warnings.join("\n")
    });
    return player;
}
module.exports = { launchDesktopGame };
