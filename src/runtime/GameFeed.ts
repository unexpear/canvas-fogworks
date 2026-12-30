/**
 * @module GameFeed
 * @description Verify a signed, single-hop game release announcement against the installed game's trust settings.
 */
import { createHash, createPublicKey, verify } from "node:crypto";
import { desktopIdentity, parseUpdateFeed, type UpdateFeed } from "../core/export/ExportPresets";
import { parseRollout, type GameRollout } from "../core/export/GameRollout";
import { compareGameVersions, UPDATE_LIMIT } from "./GameUpdate";

export type GameIdentity = { mode: "2d" | "3d"; title: string; version: string; gameId: string };
export type Download = { name: string; bytes: number; sha256: string };
export interface Announcement extends GameIdentity {
    format: "canvas-fogworks-game-feed-v1" | "canvas-fogworks-game-feed-v2" | "canvas-fogworks-game-feed-v3";
    rollout?: GameRollout;
    url: string;
    channel?: string;
    fromGameId: string;
    full: Download;
    patch?: Download;
}

export const ANNOUNCEMENT_LIMIT = 8192;
const id = /^[a-f0-9]{64}$/;
export function announcementFile(mode: GameIdentity["mode"], from: string) {
    if (!id.test(from) || (mode !== "2d" && mode !== "3d")) throw new Error("Invalid game update source.");
    return mode + "-" + from + ".json";
}

export function downloadName({ mode, title, version, fromGameId }: GameIdentity & { fromGameId: string }) {
    return desktopIdentity({ title, version }).name + "-" + mode + "-" + version + "-from-" + fromGameId.slice(0, 12);
}

export function describeDownload(name: string, data: Uint8Array): Download {
    return { name, bytes: data.byteLength, sha256: createHash("sha256").update(data).digest("hex") };
}

export function verifyDownload(data: Buffer, expected: Download) {
    if (data.length !== expected.bytes || describeDownload(expected.name, data).sha256 !== expected.sha256) {
        throw new Error("Downloaded game data does not match the signed release.");
    }
}

/** A feed is fixed at packaging time. Neither a manifest nor a content update can replace its key or select another URL. */
export function verifyAnnouncement(bytes: Buffer, config: UpdateFeed, current: GameIdentity): Announcement {
    const feed = parseUpdateFeed(config);
    if (bytes.length > ANNOUNCEMENT_LIMIT) throw new Error("Oversized game release announcement.");
    const envelope = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    // Only the release is signed. Never forward unrelated fields in the
    // enclosing file when an author retries a saved export.
    if (!envelope || typeof envelope !== "object" || Array.isArray(envelope) ||
        Object.keys(envelope).some(key => key !== "release" && key !== "signature")) {
        throw new Error("Unexpected unsigned data in the game release announcement.");
    }
    const { release, signature } = envelope;
    if (!release || typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature) ||
        !verify(null, Buffer.from(JSON.stringify(release)), createPublicKey({
            key: Buffer.from(feed.publicKey, "base64"), format: "der", type: "spki"
        }), Buffer.from(signature, "base64"))) throw new Error("Invalid game release signature.");
    // Older players understand only v1 and would otherwise ignore a new eligibility rule.
    if (release.format === "canvas-fogworks-game-feed-v2" || release.format === "canvas-fogworks-game-feed-v3") {
        const policy = parseRollout(release.rollout).monitor;
        if (!!policy !== (release.format === "canvas-fogworks-game-feed-v3")) throw new Error("Invalid rollout monitor format.");
    } else if (release.format !== "canvas-fogworks-game-feed-v1" || release.rollout !== undefined) {
        throw new Error("Unsupported game release format or rollout.");
    }
    if (release.url !== feed.url || release.channel !== feed.channel ||
        release.mode !== current.mode || release.title !== current.title || release.fromGameId !== current.gameId ||
        typeof release.gameId !== "string" || !id.test(release.gameId) || release.gameId === current.gameId ||
        compareGameVersions(release.version, current.version) <= 0) throw new Error("This release does not update the installed game.");
    const basename = downloadName(release);
    function check(item: Download, suffix: string) {
        if (!item || item.name !== basename + suffix || !Number.isSafeInteger(item.bytes) || item.bytes < 1 ||
            item.bytes > UPDATE_LIMIT || typeof item.sha256 !== "string" || !id.test(item.sha256)) {
            throw new Error("Invalid game release file.");
        }
    }
    check(release.full, ".cfupdate");
    if (release.patch !== undefined) check(release.patch, ".cfpatch");
    return release;
}

/** Native process only. Never follow redirects, pass credentials, or buffer an unbounded response. */
export async function request(url: URL, limit: number, signal: AbortSignal, fetcher: typeof fetch, manifest = false, timeoutMs = manifest ? 12000 : 90000) {
    // Electron and Node 24 implement AbortSignal.any. Our pinned DOM types predate it.
    const signals = AbortSignal as typeof AbortSignal & { any(signals: AbortSignal[]): AbortSignal };
    const response = await fetcher(url, { redirect: "error", credentials: "omit", cache: "no-store",
        headers: { "Accept-Encoding": "identity" },
        signal: signals.any([signal, AbortSignal.timeout(timeoutMs)]) });
    const body = response.body;
    const length = response.headers.get("content-length");
    if (response.status !== 200 || !body || (length !== null && (!/^\d+$/.test(length) || Number(length) > limit))) {
        await body?.cancel();
        if (manifest && response.status === 404) return null;
        throw new Error("Game update unavailable or too large (HTTP " + response.status + ").");
    }
    const reader = body.getReader();
    const result = Buffer.alloc(limit);
    let received = 0;
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (received + value.byteLength > limit) throw new Error("Game update download exceeds its declared size.");
            result.set(value, received);
            received += value.byteLength;
        }
    } finally { await reader.cancel().catch(() => {}); }
    if (length !== null && received !== Number(length)) throw new Error("Incomplete game update download.");
    return result.subarray(0, received);
}
