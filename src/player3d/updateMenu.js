/**
 * @module updateMenu
 * @description Native game updates, startup recovery and rollback. No file or update authority is exposed to the game renderer.
 */
const fs = require("node:fs");
const { clipboard, dialog, Menu } = require("electron");
const { readBundledGame, renderGameUpdate } = require("../runtime/GameUpdate");
const { createGameWindow, readWindowProgress } = require("./desktopWindow");
const { DesktopUpdates, readUpdateFile } = require("./DesktopUpdates");
const { AutomaticUpdates, needsSaveConfirmation } = require("./AutomaticUpdates");
const { readPatchSource } = require("./PatchSource");
const { gameChannel } = require("./UpdateChannels");
const { watchStartup } = require("./UpdateTrial");
const { StartupReports } = require("./StartupReports");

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

async function launchDesktopGame({ html, title, version, mode, profile, icon, show = true, progressPreload, updateFeed }) {
    const trusted = fs.readFileSync(html, "utf8");
    const { gameId, build } = readBundledGame(trusted, mode);
    const channel = await gameChannel(profile, title, mode, updateFeed);
    const { feed, progressProfile } = channel;
    let nextChannel = feed?.channel;
    const store = new DesktopUpdates(profile, { title, version, mode, gameId }, feed);
    const base = () => readPatchSource(build, html);
    const online = feed && new AutomaticUpdates(store, feed, base);
    const reports = feed && new StartupReports(store, feed);
    let outcome;
    let busy = false, automatic = false, request, queued = false, status = "", player, failure;

    async function open(update) {
        const page = update ? renderGameUpdate(trusted, update) : undefined;
        const chunks = update ? update.build.chunks ?? [] : undefined;
        const win = await createGameWindow(html, { show: false, mode, icon, page, chunks, progressPreload,
            progressProfile, preferredSaveSource: update?.fromGameId });
        try {
            await firstFrame(win);
            return win;
        } catch (error) { win.destroy(); throw error; }
    }

    // The active window remains playable during downloads. Nothing can replace
    // that window until the player confirms or starts the game again.
    async function check(win, background) {
        if (!online || request || busy || win.isDestroyed()) return;
        const controller = request = new AbortController();
        const cancel = () => controller.abort();
        win.once("closed", cancel);
        status = "Checking for updates…";
        menu(win);
        let found, recalled;
        try {
            recalled = !background && store.currentRollout &&
                await online.withdrawn(store.currentRollout, true, controller.signal);
            if (!recalled) found = await online.download(controller.signal);
            if (controller.signal.aborted) return;
            if (recalled) {
                status = "Release withdrawn · Roll back or restart";
                queued = false;
                await online.discard();
            } else if (!found) status = online.rolloutStatus || "Up to date";
            else if (background) {
                await online.stage(found, controller.signal);
                queued = true;
                status = `v${found.update.version} ready for next launch`;
            } else status = "Update available";
        } catch (error) {
            if (!controller.signal.aborted) {
                status = "Update check failed";
                if (!background && !win.isDestroyed()) await dialog.showMessageBox(win, {
                    type: "error", message: status, detail: error.message
                });
            }
            return;
        } finally {
            win.removeListener("closed", cancel);
            if (request === controller) {
                request = undefined;
                if (!win.isDestroyed()) menu(win);
            }
        }
        if (!background && !win.isDestroyed()) {
            if (recalled) await change(win, "recall");
            else if (found) await change(win, "online", found);
            else await dialog.showMessageBox(win, { type: "info",
                message: online.rolloutStatus || "No newer game update is available." });
        }
    }

    function cancelCheck() {
        request?.abort();
        request = undefined;
        status = "";
    }

    async function pauseDelivery() {
        automatic = queued = false;
        await online?.setEnabled(false);
    }

    async function installChecked(bytes, delivery) {
        if (store.confirmStartup) throw new Error("Wait for the current game update to finish its startup checks.");
        const admission = delivery && await online.admission(delivery.announcement);
        if (admission === false) {
            status = online.rolloutStatus;
            queued = false;
            return null;
        }
        // A whole-process crash while opening a candidate must not replay the
        // queue forever. After the commit the slot's own marker guards startup.
        let resume;
        if (automatic) {
            automatic = queued = false;
            resume = await online.beginActivation();
        }
        let next;
        try {
            next = await store.install(bytes, async candidate => {
                outcome = typeof admission === "object" ? reports.begin(admission) : undefined;
                try { return await open(candidate); }
                catch (error) { outcome?.("failed"); outcome = undefined; throw error; }
            }, { checkStartup: true, monitored: typeof admission === "object" ? delivery.announcement : undefined });
        }
        catch (error) {
            outcome?.("cancel");
            outcome = undefined;
            if (resume) await pauseDelivery().catch(() => {});
            throw error;
        }
        if (resume) {
            try { automatic = await resume(); }
            catch { status = "Automatic updates could not resume"; }
        }
        return next;
    }

    function present(next) {
        const previous = player;
        player = next;
        menu(next);
        if (show) next.show();
        if (previous && previous !== next) previous.destroy();
        const confirm = store.confirmStartup;
        const report = outcome;
        outcome = undefined;
        if (confirm) watchStartup(next, closing => {
            confirm();
            report?.(closing ? "cancel" : "healthy");
            if (!closing && player === next && !next.isDestroyed()) menu(next);
        }, reason => {
            if (player !== next) return;
            report?.("failed");
            failure = { win: next, reason };
            if (!busy) void recover();
        });
    }

    function notifyRollback(win, warnings, recalled) {
        const note = online ? " Automatic updates are paused." : "";
        return dialog.showMessageBox(win, {
            type: "warning", title: recalled ? "Fleet rollback" : "Automatic rollback",
            message: recalled ? `The publisher withdrew v${recalled}. Restored ${title} v${store.current.version}.`
                : `Restored ${title} v${store.current.version} after an update failed.`,
            detail: warnings.join("\n") + "\n\nSaves from both versions are kept." + note
        });
    }

    // A renderer may exit while a native dialog is open. Serialize recovery
    // with the command and ignore failures from a window it already replaced.
    async function recover() {
        const { win, reason } = failure;
        failure = undefined;
        if (player !== win) return;
        busy = true;
        cancelCheck();
        try {
            const result = await store.recover(open, reason, pauseDelivery, checkWithdrawal);
            present(result.player);
            await notifyRollback(player, result.warnings);
        } catch (error) {
            if (!win.isDestroyed()) await dialog.showMessageBox(win, {
                type: "error", title: "Automatic rollback", message: "Restart the game to try recovery again.", detail: error.message
            });
        } finally { busy = false; }
    }

    async function changeChannel(win, name) {
        if (busy || request || win.isDestroyed() || nextChannel === name) return;
        busy = true;
        try {
            const choice = await dialog.showMessageBox(win, {
                type: "question", title: "Update channel", message: "Use " + name + " on the next launch?",
                detail: "Each channel keeps its own progress, downloads and rollback history. Save before closing. " +
                    "Switch back to " + feed.channel + " to return to this version and its saves.",
                buttons: ["Cancel", "Use " + name], defaultId: 0, cancelId: 0, noLink: true
            });
            if (choice.response !== 1 || win.isDestroyed()) return;
            await channel.select(name);
            nextChannel = name;
        } catch (error) {
            if (!win.isDestroyed()) await dialog.showMessageBox(win, {
                type: "error", message: "Could not change the update channel.", detail: error.message
            });
        } finally {
            busy = false;
            if (failure) void recover();
            if (!win.isDestroyed()) menu(win);
        }
    }

    async function change(win, action, delivery) {
        if (busy || win.isDestroyed()) return;
        busy = true;
        if (action !== "reports") cancelCheck();
        try {
            if (action === "reports") {
                const share = !reports.enabled();
                if (share) {
                    const choice = await dialog.showMessageBox(win, {
                        type: "question", message: "Share update startup results with the publisher?",
                        detail: "For monitored updates only, send success or failure and a random one-use receipt to " +
                            new URL(feed.url).host + ". No saves, error messages or device IDs. You can turn this off at any time.",
                        buttons: ["Cancel", "Share results"], defaultId: 0, cancelId: 0, noLink: true
                    });
                    if (choice.response !== 1 || win.isDestroyed()) return;
                }
                await reports.setEnabled(share);
                return;
            }
            if (action === "toggle") {
                await online.setEnabled(!automatic);
                automatic = !automatic;
                queued = false;
                return;
            }
            let install, button, target, detail;
            if (action === "online" && !delivery && store.currentRollout && await online.withdrawn(store.currentRollout, true)) {
                action = "recall";
                queued = false;
                await online.discard();
            }
            if (action === "install" || action === "online") {
                let bytes;
                if (action === "install") {
                    const choice = await dialog.showOpenDialog(win, {
                        title: "Install game update", properties: ["openFile"],
                        filters: [{ name: "Fogworks game update or incremental patch", extensions: ["cfupdate", "cfpatch"] }]
                    });
                    if (choice.canceled || !choice.filePaths.length) return;
                    bytes = await store.expand(await readUpdateFile(choice.filePaths[0]), base);
                    detail = "Only install local files from a source you trust. This file is unsigned.";
                } else {
                    if (!delivery) {
                        try {
                            delivery = await online.queued();
                            if (!delivery && online.rolloutStatus) {
                                status = online.rolloutStatus;
                                queued = false;
                                return;
                            }
                            if (!delivery) throw new Error("No update is ready. Check for updates again.");
                        } catch (error) {
                            queued = false;
                            await online.discard().catch(() => {});
                            throw error;
                        }
                    }
                    bytes = delivery.bytes;
                    detail = "Verified the publisher's signature and the downloaded content.";
                }
                target = store.inspect(bytes);
                const migration = target.migrations.find(item => item.fromGameId === store.current.gameId);
                if (await needsSaveConfirmation(progressProfile, target, () => readWindowProgress(win))) {
                    detail += "\n\nCould not confirm that your saved progress will load in this version. " +
                        "You may need to start over. Roll back to use your previous save.";
                } else if (migration) {
                    detail += "\n\nThis update supports migration from this build for save versions " + migration.versions.join(", ") + ".";
                } else {
                    detail += "\n\nNo save migration from this build is declared. Your previous saves will remain available after rollback.";
                }
                button = "Install update";
                install = () => installChecked(bytes, delivery);
            } else {
                target = action === "original" ? store.original :
                    await store.previous(online && (release => online.withdrawn(release, action === "recall")));
                detail = (action === "recall" ? "The publisher has withdrawn this version. " : "") +
                    "The earlier version will use its own save slot. Your current saves will be kept.";
                if (online) detail += " Automatic updates will be paused until you turn them back on.";
                button = "Roll back";
                install = async () => {
                    await pauseDelivery();
                    return store.rollback(target, open);
                };
            }
            if (win.isDestroyed()) return;
            const confirmation = await dialog.showMessageBox(win, {
                type: "warning", title: button, buttons: ["Cancel", button], defaultId: 0, cancelId: 0, noLink: true,
                message: `${title} · v${store.current.version} → v${target.version}`,
                detail: detail + "\n\nThe game will restart. Save any progress you want to keep before continuing."
            });
            if (confirmation.response !== 1 || win.isDestroyed() || failure) return;
            const next = await install();
            if (!next) return;
            if (online) await online.discard().catch(() => {});
            queued = false;
            present(next);
        } catch (error) {
            if (!win.isDestroyed()) await dialog.showMessageBox(win, {
                type: "error", message: "Could not switch game versions.", detail: error.message
            });
        } finally {
            busy = false;
            if (failure) void recover();
            if (!win.isDestroyed()) {
                menu(win);
                if (action === "toggle" && automatic) void check(win, true);
            }
        }
    }

    function menu(win) {
        const current = store.current;
        const updated = current.version !== version;
        const items = [
            { label: "Version " + current.version, enabled: false },
            { label: "Copy game ID", click: () => clipboard.writeText(current.gameId) },
            { type: "separator" }
        ];
        if (store.confirmStartup) items.push({ id: "startup-check", label: "Checking update stability…", enabled: false });
        if (online) {
            const switching = nextChannel !== feed.channel;
            if (feed.channel) {
                const options = feed.channels ?? [feed.channel];
                items.push({ id: "channel", label: "Update channel · " + feed.channel, enabled: !request && options.length > 1,
                    submenu: options.map(name => ({ id: "channel-" + name, type: "radio", label: name,
                        checked: nextChannel === name, click: () => changeChannel(win, name) })) });
            }
            if (switching || status) items.push({ id: "update-status",
                label: switching ? "Restart to use " + nextChannel : status, enabled: false });
            items.push({ id: "automatic", label: "Automatic updates", type: "checkbox", checked: automatic,
                enabled: !switching, click: () => change(win, "toggle") });
            items.push({ id: "startup-reports", label: "Share update startup results", type: "checkbox",
                enabled: !request && !switching, checked: reports.enabled(), click: () => change(win, "reports") });
            items.push({ id: "check", label: queued ? "Install downloaded update…" : "Check for updates…",
                enabled: !request && !switching, click: () => queued ? change(win, "online") : check(win, false) });
        }
        items.push(
            { id: "install-update", label: "Install update…", enabled: !store.confirmStartup, click: () => change(win, "install") },
            { id: "rollback", label: "Roll back…", enabled: updated, click: () => change(win, "rollback") },
            { id: "original", label: "Restore bundled version " + version + "…", enabled: updated, click: () => change(win, "original") },
            { type: "separator" }, { role: "close" }
        );
        win.setMenu(Menu.buildFromTemplate([{ label: "Game", submenu: items }]));
        win.setAutoHideMenuBar(false);
        win.setMenuBarVisibility(true);
    }

    const checkWithdrawal = online && (release => online.withdrawn(release));
    const initial = await store.start(open, pauseDelivery, checkWithdrawal);
    player = initial.player;
    const { warnings } = initial;
    if (online) {
        void reports.flush();
        try {
            if (warnings.length) await online.setEnabled(false);
            automatic = await online.enabled();
            if (!automatic && await online.activationPending()) status = "Update interrupted · Automatic updates paused";
            const ready = automatic && await online.queued();
            if (ready && await needsSaveConfirmation(progressProfile, ready.update, () => readWindowProgress(player))) {
                queued = true;
                status = "Review save compatibility before installing";
            } else if (ready) {
                const next = await installChecked(ready.bytes, ready);
                if (next) {
                    player.destroy();
                    player = next;
                    await online.discard();
                }
            } else if (online.rolloutStatus) status = online.rolloutStatus;
        } catch (error) {
            automatic = false;
            await online.setEnabled(false).catch(() => {});
            warnings.push("Automatic updates paused. " + error.message);
        }
    }
    present(player);
    if (initial.rolledBack) await notifyRollback(player, warnings, initial.recalled);
    else if (warnings.length) await dialog.showMessageBox(player, {
        type: "warning", message: "An update could not start. Running version " + store.current.version + ".",
        detail: warnings.join("\n")
    });
    if (automatic && !queued && !status) void check(player, true);
    return player;
}
module.exports = { launchDesktopGame };
