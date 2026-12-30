/**
 * @module StartupReports
 * @description Optional, per-channel reports for monitored installs. No progress, account, error text or machine identifier leaves the player.
 */
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { lstatSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { monitorUrl, type MonitorSnapshot } from "../runtime/RolloutMonitor";
import type { UpdateFeed } from "../core/export/ExportPresets";
import type { DesktopUpdates } from "./DesktopUpdates";

const preference = "share-update-health";
const namePattern = /^trial-([a-f0-9]{64})\.(pending|healthy|failed)$/;
const lifetime = 7 * 86400000;
const nonce = () => randomBytes(32).toString("hex");
const valid = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);

function local(dir: string, name: string, limit: number) {
    const path = join(dir, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size <= limit) return readFileSync(path, "utf8");
}

function disconnected(pid: number) {
    try { process.kill(pid, 0); }
    catch (error) { return (error as NodeJS.ErrnoException).code === "ESRCH"; }
    return false;
}

/** Each attempt gets an independent random receipt. Only retries reuse it.
 * Revoking consent invalidates every outstanding receipt, even after re-enabling. */
export class StartupReports {
    private controller = new AbortController();
    constructor(private readonly store: DesktopUpdates, private readonly feed: UpdateFeed,
                private readonly fetcher = fetch) {}

    private consent() {
        const dir = this.store.directory;
        if (!lstatSync(dirname(dir)).isDirectory() || !lstatSync(dir).isDirectory()) return;
        const value = local(dir, preference, 64);
        if (valid(value)) return value;
    }

    enabled(): boolean {
        try { return !!this.consent(); } catch { return false; }
    }

    async setEnabled(enabled: boolean) {
        const dir = await this.store.checkedDirectory();
        const flag = join(dir, preference);
        if (enabled) {
            if (!this.enabled()) writeFileSync(flag, nonce(), { flag: "wx", mode: 0o600, flush: true });
        } else {
            this.controller.abort();
            this.controller = new AbortController();
            if (this.consent()) unlinkSync(flag);
            for (const name of readdirSync(dir)) {
                if (namePattern.test(name)) {
                    try { unlinkSync(join(dir, name)); } catch { /* The revoked token is no longer accepted. */ }
                }
            }
        }
    }

    /** Synchronous rename covers normal window close. Reporting failures never
     * block startup or affect rollback, even if the player's disk fills up. */
    begin(monitor?: MonitorSnapshot) {
        if (!monitor || monitor.state !== "active") return;
        try {
            const consent = this.consent();
            if (!consent) return;
            const dir = this.store.directory;
            if (readdirSync(dir).filter(name => namePattern.test(name)).length >= 32) return;
            const path = join(dir, "trial-" + nonce());
            const data = { id: monitor.id, epoch: monitor.epoch, pid: process.pid, consent };
            writeFileSync(path + ".pending", JSON.stringify(data), { flag: "wx", mode: 0o600, flush: true });
            return (outcome: "healthy" | "failed" | "cancel") => {
                try {
                    if (consent !== this.consent()) return;
                    if (outcome === "cancel") return unlinkSync(path + ".pending");
                    renameSync(path + ".pending", path + "." + outcome);
                    void this.flush();
                } catch { /* Optional reporting cannot change the update decision. */ }
            };
        } catch { return; }
    }

    async flush() {
        try {
            const consent = this.consent();
            if (!consent) return;
            const dir = await this.store.checkedDirectory();
            const cancel = this.controller.signal;
            for (const name of readdirSync(dir).filter(n => namePattern.test(n)).slice(0, 32)) {
                if (cancel.aborted || consent !== this.consent()) return;
                const [, receipt, status] = namePattern.exec(name)!;
                const path = join(dir, name);
                try {
                    const { id, epoch, pid, consent: token } = JSON.parse(local(dir, name, 512) ?? "null");
                    const age = Date.now() - lstatSync(path).mtimeMs;
                    if (token !== consent || age > lifetime) { unlinkSync(path); continue; }
                    if (!valid(id) || !Number.isSafeInteger(epoch) || epoch < 1 ||
                        !Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff) continue;
                    if (status === "pending" && !disconnected(pid)) continue;
                    const outcome = status === "healthy" ? "healthy" : "failed";
                    const signals = AbortSignal as typeof AbortSignal & { any(signals: AbortSignal[]): AbortSignal };
                    const response = await this.fetcher(monitorUrl(this.feed, id), {
                        method: "POST", headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ receipt, epoch, outcome }), credentials: "omit", redirect: "error",
                        cache: "no-store", signal: signals.any([cancel, AbortSignal.timeout(4000)])
                    });
                    await response.body?.cancel();
                    if ((response.status === 204 || response.status === 409) && consent === this.consent()) unlinkSync(path);
                } catch { /* Retry a missing acknowledgement on the next launch with the same receipt. */ }
            }
        } catch { /* The player may already be closing or switching releases. */ }
    }
}
