/**
 * @module UpdateTrial
 * @description Bind the desktop game's initial health check to the newly installed release generation.
 */
import { lstatSync, promises as fs, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BrowserWindow } from "electron";
const { readBounded } = require("../electron/readBounded") as { readBounded(file: string, max: number): Promise<Buffer> };

export const TRIAL = "startup-pending";
const TRIAL_MS = 30000;
const PROBE_MS = 2000;
const TIMEOUT_MS = 15000;

/** Write inside the unpublished stage so a process death at the moment of
 * activation is recoverable. Confirmation is synchronous for window close.
 * A stale observer must never clear another installation's marker. */
export async function stageTrial(stage: string, destination: string) {
    const file = join(stage, TRIAL);
    await fs.writeFile(file, String(process.pid), { flag: "wx", mode: 0o600, flush: true });
    const expected = await fs.lstat(file, { bigint: true });
    return () => {
        const parent = dirname(destination);
        for (const dir of [dirname(parent), parent, destination]) {
            if (!lstatSync(dir).isDirectory()) throw new Error("The update directory was redirected.");
        }
        const path = join(destination, TRIAL);
        const current = lstatSync(path, { bigint: true });
        if (!current.isFile() || current.dev !== expected.dev || current.ino !== expected.ino) {
            throw new Error("The update being checked has changed.");
        }
        unlinkSync(path);
    };
}

/** Only a live owner can complete its trial. Limit the effect of recycled process IDs. */
export async function trialState(folder: string) {
    if (!(await fs.lstat(folder)).isDirectory()) throw new Error("Invalid game update directory.");
    const path = join(folder, TRIAL);
    try {
        const stat = await fs.lstat(path);
        if (!stat.isFile() || stat.size > 10 || Date.now() - stat.mtimeMs > 5 * 60000) return "interrupted";
        const raw = (await readBounded(path, 10)).toString();
        if (!/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > 0x7fffffff) return "interrupted";
        const pid = Number(raw);
        try { process.kill(pid, 0); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ESRCH") return "interrupted"; }
        return "live";
    } catch (error) {
        // A healthy window can confirm between lstat and read.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return "confirmed";
        throw error;
    }
}

/** Only a newly installed build is observed. Normal closes, including a quick
 * quit, are successful. A process kill never gets to remove the marker. */
export function watchStartup(win: BrowserWindow, confirm: (closing: boolean) => void, rollback: (reason: string) => void) {
    const contents = win.webContents;
    const deadline = performance.now() + TRIAL_MS;
    let finished = false;
    let timer: ReturnType<typeof setTimeout>;
    function stop() {
        finished = true;
        clearTimeout(timer);
        win.removeListener("closed", close);
        contents.removeListener("render-process-gone", crash);
    }
    function fail(reason: string) {
        if (finished) return;
        stop();
        rollback(reason);
    }
    function crash() { fail("The updated game process stopped unexpectedly."); }
    function close() { accept(true); }
    function accept(closing: boolean) {
        if (finished) return;
        stop();
        try { confirm(closing); }
        catch (error) {
            // Keep the marker if the app is quitting. Next launch can recover.
            if (!closing && !win.isDestroyed()) rollback(error instanceof Error ? error.message : String(error));
        }
    }
    async function probe() {
        timer = setTimeout(() => fail("The updated game stopped responding."), TIMEOUT_MS);
        let healthy;
        try {
            healthy = await contents.executeJavaScript(`document.getElementById("status")?.dataset.state !== "error" &&
                !!(document.getElementById("game") || document.getElementById("scene"))`);
        } catch { crash(); return; }
        if (finished) return;
        clearTimeout(timer);
        if (!healthy) fail("The updated game reported a player error.");
        else if (performance.now() >= deadline) accept(false);
        else timer = setTimeout(probe, PROBE_MS);
    }
    if (contents.isCrashed()) { crash(); return; }
    contents.once("render-process-gone", crash);
    win.once("closed", close);
    timer = setTimeout(probe, PROBE_MS);
}
