/**
 * @module GameUpdateExport
 * @description Build complete game updates, optional incremental patches and signed announcements.
 */
import { sign } from "node:crypto";
import { parseRollout, rolloutSummary, type GameRollout } from "../core/export/GameRollout";
import { desktopIdentity, parseGameBranding, updateFeedUrl, type GameBranding } from "../core/export/ExportPresets";
import { announcementFile, describeDownload, downloadName, type Announcement } from "../runtime/GameFeed";
import { createGamePatch } from "../runtime/GamePatch";
import { readPatchSource } from "../player3d/PatchSource";
import { compareGameVersions, createGameUpdate, readBundledGame, readGameUpdate, UPDATE_LIMIT } from "../runtime/GameUpdate";
import { checkSaveCompatibility, gameBuildId, type SaveBuild } from "./SaveCompatibility";
const { readBounded } = require("./readBounded");
const { readUpdateKey, verificationKey } = require("./updateKeys");

async function predecessor(build: SaveBuild, branding: GameBranding, previous: string):
    Promise<{ gameId: string; build?: SaveBuild }> {
    if (/^[a-f0-9]{64}$/.test(previous)) return { gameId: previous };
    const bytes = await readBounded(previous, UPDATE_LIMIT, "Choose a previous build of up to 128 MiB.");
    const newer = (title: string, version: string) => {
        if (title !== branding.title) throw new Error("Use the same game title as the previous release.");
        if (compareGameVersions(branding.version, version) <= 0) throw new Error("Increase the game version before exporting an update.");
    };
    if (/\.cfupdate$/i.test(previous)) {
        const prior = readGameUpdate(bytes);
        if (prior.mode !== build.mode) throw new Error("Choose the previous build for the same player mode.");
        newer(prior.title, prior.version);
        return prior;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.trimStart().startsWith("<")) {
        const source = readBundledGame(text, build.mode);
        // Match the branded header emitted by playerBranding, outside the payload.
        const header = text.match(/<strong style="overflow-wrap:anywhere">([^<]+) <small>v(\d+\.\d+\.\d+)<\/small><\/strong>/);
        if (header) newer(header[1].replace(/&amp;/g, "&"), header[2]);
        else {
            const fallback = desktopIdentity();
            newer(fallback.productName, fallback.version);
        }
        return source;
    }
    if (build.mode !== "3d") throw new Error("Choose a 2D game HTML file, previous update or game ID.");
    const report = await checkSaveCompatibility(build, text);
    if (report.kind !== "build") throw new Error("Choose the previous game build. Player saves cannot serve as update sources.");
    return { gameId: report.fromGameId };
}

/** Only the main process file picker and CLI can supply paths here. */
export async function prepareGameUpdate(build: SaveBuild, branding: GameBranding | undefined, previous: string,
                                        options: { signingKey?: string; incremental?: boolean; rollout?: GameRollout } = {}) {
    if (!branding) throw new Error("Set a game title and version in Custom game branding to create an update.");
    const { title, version, updates } = parseGameBranding(branding);
    const rollout = options.rollout === undefined ? undefined : parseRollout(options.rollout);
    if (rollout && !updates) throw new Error("Staged rollouts require a signed automatic update feed.");
    if (version === "0.0.0") throw new Error("Increase the game version before exporting an update.");
    if (updates && !options.signingKey) throw new Error("Choose this game's private signing key with --sign-key.");
    if (!updates && options.signingKey) throw new Error("Set up automatic updates in the preset before signing.");
    const key = options.signingKey ? await readUpdateKey(options.signingKey) : undefined;
    if (key && verificationKey(key) !== updates?.publicKey) throw new Error("The signing key does not match this game's public key.");
    const { gameId: fromGameId, build: base } = await predecessor(build, branding, previous);
    const bytes = createGameUpdate({ build, title, version, fromGameId });
    const migrations = build.mode === "2d" ? build.game.saveMigrations : JSON.parse(build.serialized).saveMigrations;
    const accepts = migrations?.find((migration: { fromGameId: string }) => migration.fromGameId === fromGameId);
    let message = accepts ? "Accepts previous saves of versions " + accepts.versions.join(", ") + ". Test a real save before sharing."
        : "No migration from this build. Existing saves stay with the earlier version.";
    const identity = { title, version, mode: build.mode, fromGameId, gameId: gameBuildId(build) };
    const basename = downloadName(identity);
    const filename = basename + ".cfupdate";
    const files = [{ filename, bytes }];
    let patch;
    if (options.incremental !== false && base) {
        const delta = createGamePatch(await readPatchSource(base, previous), bytes);
        if (delta.length < bytes.length) {
            patch = describeDownload(basename + ".cfpatch", delta);
            files.push({ filename: patch.name, bytes: delta });
            message += " Incremental patch " + patch.name + " saves " +
                (100 * (1 - delta.length / bytes.length)).toFixed(1) + "% (" + delta.length + " of " + bytes.length + " bytes).";
        } else message += " Full update only. The patch would not save space.";
    } else if (options.incremental !== false) message += " Full update only. A patch needs the previous HTML or full update.";
    if (rollout) message += " " + rolloutSummary(rollout) + ".";
    const summary = message;
    if (updates && key) {
        const release: Announcement = { format: rollout?.monitor ? "canvas-fogworks-game-feed-v3" :
            rollout ? "canvas-fogworks-game-feed-v2" : "canvas-fogworks-game-feed-v1",
            url: updates.url, ...(rollout && { rollout }),
            ...(updates.channel && { channel: updates.channel }),
            ...identity, full: describeDownload(filename, bytes), ...(patch && { patch }) };
        const signature = sign(null, Buffer.from(JSON.stringify(release)), key).toString("base64");
        const manifest = announcementFile(build.mode, fromGameId);
        files.push({ filename: manifest, bytes: Buffer.from(JSON.stringify({ release, signature }, null, 2) + "\n") });
        message += " Upload the update files to " + updateFeedUrl(updates) + " and publish " + manifest + " last.";
    }
    return { bytes, filename, files, message, summary, gameId: identity.gameId };
}
