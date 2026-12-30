/** @module desktopWindow @description Sandboxed game window with a bounded progress slot and declared package-stream reads; no editor, network or arbitrary filesystem authority. */
const { app, BrowserWindow, session, ipcMain } = require("electron");
const fs = require("fs"), path = require("path");
const { createProgressFile, saveMigrationsFromHtml } = require("./progressFile");
const { createPackageStreamReader, streamCatalogFromHtml } = require("./packageStream");
const { pathToFileURL } = require("url");
const { validateSaveMigrationTable } = require("../runtime/saveMigrationTable");
const { randomUUID, createHash } = require("crypto");

const progressWindows = new Map(); let handlersInstalled = false;
function installProgressHandlers() {
    if (handlersInstalled) return; handlersInstalled = true;
    const slot = event => {
        const value = progressWindows.get(event.sender.id);
        if (!value || event.senderFrame !== event.sender.mainFrame || event.sender.getURL() !== value.url) throw new Error("Unapproved progress sender.");
        return value;
    };
    ipcMain.handle("fogworks-progress-read", event => slot(event).store.read());
    ipcMain.handle("fogworks-progress-write", (event, content) => slot(event).store.write(content));
    ipcMain.handle("fogworks-stream-read", (event, id) => slot(event).streams.read(id));
}
/** Match the browser player's JSON hash, including its treatment of escaped markup. */
function desktopGameInfo(header, mode) {
    if (mode === "2d") {
        const payload = header.match(/<script type="application\/json" id="project">([^<]*)<\/script>/);
        if (!payload) throw new Error("2D game identity is missing.");
        const game = JSON.parse(payload[1]);
        const gameId = createHash("sha256").update(JSON.stringify(game)).digest("hex");
        return { gameId, migrations: validateSaveMigrationTable(game.saveMigrations, gameId), catalog: [] };
    }
    const gameId = header.match(/data-sha256="([a-f0-9]{64})"/)?.[1];
    if (!gameId) throw new Error("Game package identity is missing.");
    return { gameId, migrations: saveMigrationsFromHtml(header, gameId), catalog: streamCatalogFromHtml(header) };
}

async function createGameWindow(html, { show = true, mode = "3d", icon, page, chunks, preferredSaveSource,
    progressProfile = app.getPath("userData"),
    progressPreload = path.join(__dirname, "progressPreload.js") } = {}) {
    const { gameId, migrations, catalog } = desktopGameInfo(page ?? fs.readFileSync(html, "utf8"), mode);
    const fromGameIds = migrations.map(item => item.fromGameId);
    const streams = createPackageStreamReader(path.join(path.dirname(html), "streams"), catalog, chunks);
    const allowed = page ? "fogworks-game://player/game.html" : pathToFileURL(html).href;
    const isolated = session.fromPartition(`fogworks-player-${randomUUID()}`);
    // An update can replace game data only. Keep the rebuilt page in this
    // isolated session so there is no writable HTML or script to load later.
    if (page) isolated.protocol.handle("fogworks-game", request => request.url === allowed
        ? new Response(page, { headers: { "Content-Type": "text/html; charset=utf-8" } })
        : new Response(null, { status: 404 }));
    isolated.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    isolated.setPermissionCheckHandler(() => false);
    isolated.on("will-download", event => event.preventDefault());
    isolated.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: details.url !== allowed && !/^(data:|blob:)/.test(details.url) });
    });
    const win = new BrowserWindow({ show, icon, width: 1100, height: 760, backgroundColor: "#17191f",
        autoHideMenuBar: true, webPreferences: { session: isolated, sandbox: true, contextIsolation: true, preload: progressPreload,
            nodeIntegration: false, webSecurity: true, webviewTag: false } });
    win.removeMenu();
    installProgressHandlers();
    const windowId = win.webContents.id;
    const store = createProgressFile(path.join(progressProfile, "player-progress"), gameId, { fromGameIds, preferredSaveSource });
    progressWindows.set(windowId, { url: allowed, store, streams });
    win.on("closed", () => {
        progressWindows.delete(windowId);
        if (page) isolated.protocol.unhandle("fogworks-game");
    });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", event => event.preventDefault());
    win.webContents.on("will-frame-navigate", event => event.preventDefault());
    win.webContents.on("will-attach-webview", event => event.preventDefault());
    // loadFile can encode paths differently (e.g. a Windows short name with "~").
    // Navigate to the exact URL checked by the request filter and the IPC handlers.
    try { await win.loadURL(allowed); return win; }
    catch (error) { win.destroy(); throw error; }
}
// Native startup uses the exact slot the old player would read, including
// a migration source when the player has not saved since the last update.
function readWindowProgress(win) {
    return progressWindows.get(win.webContents.id).store.read();
}
module.exports = { createGameWindow, readWindowProgress };
