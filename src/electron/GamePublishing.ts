/**
 * @module GamePublishing
 * @description Bind credentials to an explicit upload folder and safely retry already signed 2D/3D exports.
 */
import { promises as fs } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, sep } from "node:path";
import { parseGameBranding, updateFeedUrl, type GameBranding, type UpdateFeed } from "../core/export/ExportPresets";
import { ANNOUNCEMENT_LIMIT, verifyAnnouncement } from "../runtime/GameFeed";
import { publishGameUpdate } from "./GameUpdatePublish";
import { monitorId, monitorUrl, readMonitor } from "../runtime/RolloutMonitor";
const { readBounded } = require("./readBounded") as { readBounded(file: string, limit: number): Promise<Buffer> };

export type Publication = { kind: "https" } | { kind: "folder"; directory: string };

function contains(parent: string, file: string) {
    const child = relative(parent, file);
    return !isAbsolute(child) && child !== ".." && !child.startsWith(".." + sep);
}

/** A shared preset alone must never cause an upload or select where to send an environment secret. */
export async function publicationOptions(feed: UpdateFeed, target: Publication, output: string, key?: string,
                                         env: NodeJS.ProcessEnv = process.env) {
    const url = updateFeedUrl(feed);
    if (target.kind === "https") {
        const token = env.FOGWORKS_PUBLISH_TOKEN;
        const expected = env.FOGWORKS_PUBLISH_URL;
        if ((token || expected) && expected !== url) {
            throw new Error("Set FOGWORKS_PUBLISH_URL to the exact HTTPS release folder, including channel and trailing slash.");
        }
        return token ? { token } : {};
    }
    if (target.kind !== "folder" || !target.directory) throw new Error("Choose an HTTPS or folder publishing destination.");
    const site = await fs.realpath(target.directory);
    if (key && contains(site, await fs.realpath(key))) {
        throw new Error("Move the private signing key outside the publishing folder.");
    }
    const local = await fs.realpath(output);
    if (contains(site, local) || contains(local, site)) {
        throw new Error("Keep the local export and the public site in separate folders.");
    }
    return { directory: target.directory };
}

async function signedExport(file: string, value: GameBranding) {
    const branding = parseGameBranding(value);
    const feed = branding.updates;
    if (!feed) throw new Error("Choose a preset with automatic game updates.");
    const name = basename(file);
    const match = /^(2d|3d)-([a-f0-9]{64})\.json$/.exec(name);
    if (!match) throw new Error("Choose a signed 2d- or 3d- game announcement JSON file.");
    const directory = await fs.realpath(dirname(file));
    const read = async (filename: string, limit: number) => {
        const path = join(directory, filename);
        if (!(await fs.lstat(path)).isFile() || relative(directory, await fs.realpath(path)) !== filename) {
            throw new Error("Expected a regular file in the game update export folder.");
        }
        return { filename, bytes: await readBounded(path, limit) };
    };
    const manifest = await read(name, ANNOUNCEMENT_LIMIT);
    // Verify signature, channel and generated basenames before resolving any referenced paths.
    const entry = verifyAnnouncement(manifest.bytes, feed, {
        mode: match[1] as "2d" | "3d", gameId: match[2], version: "0.0.0", title: branding.title
    });
    if (entry.version !== branding.version) throw new Error("Choose the preset for this release version.");
    return { directory, entry, manifest, read, feed };
}

/** Local operator tools register only announcements verified with the public preset. */
export async function monitorRegistration(file: string, value: GameBranding) {
    const { feed, entry } = await signedExport(file, value);
    const id = monitorId(entry);
    return { id, url: monitorUrl(feed, id).href, publicKey: feed.publicKey, title: entry.title, version: entry.version,
        channel: feed.channel ?? "", mode: entry.mode, rollout: entry.rollout! };
}

export async function inspectRollout(file: string, value: GameBranding) {
    const { feed, entry } = await signedExport(file, value);
    const snapshot = await readMonitor(feed, entry, new AbortController().signal);
    return { ...snapshot, rollout: entry.rollout!, version: entry.version, mode: entry.mode, channel: feed.channel };
}

/** A retry needs the public preset and the complete local export, without the private signing key. */
export async function publishExportedUpdate(file: string, value: GameBranding, target: Publication) {
    const { directory, entry, manifest, read, feed } = await signedExport(file, value);
    const files = [await read(entry.full.name, entry.full.bytes)];
    if (entry.patch) files.push(await read(entry.patch.name, entry.patch.bytes));
    files.push(manifest);
    return publishGameUpdate({ files }, feed, await publicationOptions(feed, target, directory));
}
