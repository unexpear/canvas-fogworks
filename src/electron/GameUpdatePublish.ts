/**
 * @module GameUpdatePublish
 * @description Publish an immutable signed desktop update to a static directory or HTTPS host, announcing it only after its payloads are readable.
 */
import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import { join, relative, resolve } from "node:path";
import { parseUpdateFeed, updateFeedUrl, type UpdateFeed } from "../core/export/ExportPresets";
import { ANNOUNCEMENT_LIMIT, announcementFile, verifyAnnouncement, verifyDownload } from "../runtime/GameFeed";
import { inspectGamePatch } from "../runtime/GamePatch";
import { readGameUpdate, UPDATE_LIMIT } from "../runtime/GameUpdate";

const { syncDirectory } = require("./atomicWrite") as { syncDirectory(directory: string): Promise<boolean> };
const { readBounded } = require("./readBounded") as { readBounded(file: string, max: number): Promise<Buffer> };

type File = { filename: string; bytes: Buffer };
type PublishOptions = { directory?: string; token?: string; signal?: AbortSignal; fetcher?: typeof fetch };
type Destination = {
    matches(file: File): Promise<boolean>;
    create(file: File): Promise<void>;
};

function conflict(file: File) {
    return new Error(`Publishing conflict for ${file.filename}. The existing file differs and cannot be replaced.`);
}

/** Take private copies before the first asynchronous step. Only exact signed
 * names reach path.join or URL, including on retries from a local export. */
function checkedFiles(input: readonly File[], feed: UpdateFeed) {
    if (input.length !== 2 && input.length !== 3) throw new Error("Publish a signed update with its complete set of files.");
    const take = (suffix: string, limit: number): File => {
        const file = input.find(f => f.filename.endsWith(suffix));
        if (!file || !Buffer.isBuffer(file.bytes) || !file.bytes.length || file.bytes.length > limit) {
            throw new Error(`Missing or invalid ${suffix} update file.`);
        }
        return { filename: file.filename, bytes: Buffer.from(file.bytes) };
    };
    const announcement = take(".json", ANNOUNCEMENT_LIMIT);
    const full = take(".cfupdate", UPDATE_LIMIT);
    const { title, version, gameId, fromGameId, mode } = readGameUpdate(full.bytes);
    // Only the player has the installed version. Require a positive target
    // here and check every identity encoded in the complete update.
    const release = verifyAnnouncement(announcement.bytes, feed, { title, mode, gameId: fromGameId, version: "0.0.0" });
    if (announcement.filename !== announcementFile(mode, fromGameId) || release.version !== version ||
        release.gameId !== gameId || release.full.name !== full.filename || input.length !== (release.patch ? 3 : 2)) {
        throw new Error("Game update files disagree with their signed announcement.");
    }
    verifyDownload(full.bytes, release.full);
    const files = [full];
    if (release.patch) {
        const patch = take(".cfpatch", UPDATE_LIMIT);
        verifyDownload(patch.bytes, release.patch);
        const info = inspectGamePatch(patch.bytes);
        if (release.patch.name !== patch.filename || patch.bytes.length >= full.bytes.length ||
            info.fromGameId !== fromGameId || info.resultBytes !== full.bytes.length || info.resultSha256 !== release.full.sha256) {
            throw new Error("Incremental patch does not match this game update.");
        }
        files.push(patch);
    }
    return { announcement, files, version };
}

function httpsDestination(url: string, { token, signal, fetcher = fetch }: PublishOptions): Destination {
    if (token !== undefined && (typeof token !== "string" || token.length > 8192 || !/^[a-zA-Z0-9._~+/-]+=*$/.test(token))) {
        throw new Error("Invalid game publishing bearer token.");
    }

    async function request(file: File, method: "GET" | "PUT") {
        // GET must work anonymously, as it does in the desktop player. A token
        // is only sent on a conditional PUT to the configured HTTPS origin.
        const headers: Record<string, string> = { "Accept-Encoding": "identity" };
        if (method === "PUT") {
            headers["If-None-Match"] = "*";
            headers["Content-Type"] = file.filename.endsWith(".json") ? "application/json" : "application/octet-stream";
            if (token) headers.Authorization = "Bearer " + token;
        }
        const timeout = AbortSignal.timeout(file.filename.endsWith(".json") ? 15000 : 120000);
        const signals = AbortSignal as typeof AbortSignal & { any(signals: AbortSignal[]): AbortSignal };
        const active = signal ? signals.any([signal, timeout]) : timeout;
        active.throwIfAborted();
        try {
            return await fetcher(new URL(file.filename, url), {
                method, headers, signal: active, redirect: "error", credentials: "omit", cache: "no-store",
                body: method === "PUT" ? file.bytes : undefined
            });
        } catch {
            // Neither transport exceptions nor server response text are fit
            // for display because they may include credentials.
            active.throwIfAborted();
            throw new Error(`Could not ${method} ${file.filename}. Check HTTPS access and retry.`);
        }
    }

    return {
        async matches(file) {
            const response = await request(file, "GET");
            const body = response.body;
            if (response.status !== 200 || !body) {
                await body?.cancel().catch(() => {});
                if (response.status === 404) return false;
                throw new Error(`Could not verify ${file.filename} (HTTP ${response.status}).`);
            }
            const reader = body.getReader();
            let offset = 0;
            try {
                const length = response.headers.get("content-length");
                if (length !== null && length !== String(file.bytes.length)) throw conflict(file);
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done) break;
                    const end = offset + value.byteLength;
                    if (end > file.bytes.length || !file.bytes.subarray(offset, end).equals(value)) throw conflict(file);
                    offset = end;
                }
                if (offset !== file.bytes.length) throw conflict(file);
                return true;
            } finally { await reader.cancel().catch(() => {}); }
        },
        async create(file) {
            const response = await request(file, "PUT");
            await response.body?.cancel().catch(() => {});
            // A racing writer might have installed the exact same file.
            // All accepted responses still require a byte-for-byte public GET.
            if (!response.ok && response.status !== 412 && response.status !== 409) {
                throw new Error(`Could not upload ${file.filename} (HTTP ${response.status}). Check write access and retry.`);
            }
        }
    };
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code;

async function staticDirectory(root: string, channel: string | undefined, signal?: AbortSignal): Promise<Destination> {
    if (!root || !(await fs.lstat(resolve(root))).isDirectory()) throw new Error("Choose an existing, unlinked publishing folder.");
    // Resolve system aliases above the user's chosen directory once. Neither
    // the directory itself nor a channel inside it may be redirected.
    const base = await fs.realpath(root);
    const dir = channel ? join(base, channel) : base;
    if (channel) {
        try {
            await fs.mkdir(dir);
            await syncDirectory(base);
        } catch (error) { if (code(error) !== "EEXIST") throw error; }
    }
    const original = await fs.lstat(dir, { bigint: true });
    async function checkDirectory() {
        const current = await fs.lstat(dir, { bigint: true });
        if (!original.isDirectory() || !current.isDirectory() || current.ino !== original.ino ||
            current.dev !== original.dev || relative(base, await fs.realpath(dir)) !== (channel ?? "")) {
            throw new Error("The publishing folder changed or is redirected.");
        }
    }
    await checkDirectory();

    return {
        async matches(file) {
            await checkDirectory();
            const target = join(dir, file.filename);
            const stat = await fs.lstat(target).catch(error => {
                if (code(error) !== "ENOENT") throw error;
            });
            if (!stat) return false;
            if (!stat.isFile() || stat.size !== file.bytes.length ||
                !(await readBounded(target, file.bytes.length)).equals(file.bytes)) throw conflict(file);
            return true;
        },
        async create(file) {
            await checkDirectory();
            const temp = join(dir, ".publishing-" + randomUUID());
            const handle = await fs.open(temp, "wx", 0o644);
            try {
                try {
                    await handle.writeFile(file.bytes, { signal });
                    await handle.sync();
                } finally { await handle.close(); }
                await checkDirectory();
                signal?.throwIfAborted();
                // Publish a complete inode exclusively, even with simultaneous
                // publishers. Cross-volume copies or replacing renames are unsafe.
                try { await fs.link(temp, join(dir, file.filename)); }
                catch (error) {
                    const reason = code(error);
                    if (reason && ["ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EPERM", "EXDEV"].includes(reason)) {
                        throw new Error("Use a writable publishing folder with hard link support or publish via HTTPS.");
                    }
                    if (reason !== "EEXIST") throw error;
                }
            } finally {
                await checkDirectory();
                await fs.unlink(temp);
                await syncDirectory(dir);
            }
        }
    };
}

/** Preflight existing files before any write. Every payload must be readable
 * in full before players can discover the announcement. A retry can reuse
 * identical files left behind by an interrupted upload. */
export async function publishGameUpdate(prepared: { files: readonly File[] }, config: UpdateFeed,
                                        options: PublishOptions = {}): Promise<string> {
    const { directory, token, signal } = options;
    signal?.throwIfAborted();
    const feed = parseUpdateFeed(config);
    const { announcement, files, version } = checkedFiles(prepared.files, feed);
    const url = updateFeedUrl(feed);
    if (directory !== undefined && token !== undefined) throw new Error("A static folder does not use a publishing token.");
    const destination = directory !== undefined ? await staticDirectory(directory, feed.channel, signal) :
        httpsDestination(url, options);
    const missing = new Set<File>();
    for (const file of [announcement, ...files]) {
        signal?.throwIfAborted();
        if (!await destination.matches(file)) missing.add(file);
    }
    for (const file of [...files, announcement]) {
        if (!missing.has(file)) continue;
        signal?.throwIfAborted();
        await destination.create(file);
        signal?.throwIfAborted();
        if (!await destination.matches(file)) throw new Error(`Published ${file.filename} is not readable. Check the host and retry.`);
    }
    const where = directory === undefined ? url : join(directory, feed.channel ?? "");
    const result = missing.size ? "Published" : "Already published";
    return `${result} v${version} to ${where}. Verified ${files.length + 1} files including ${announcement.filename}.`;
}
