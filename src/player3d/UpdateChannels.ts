/**
 * @module UpdateChannels
 * @description Select a packaged game channel at launch and keep preview saves out of other channels.
 */
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import { join } from "node:path";
import { parseUpdateFeed, selectUpdateChannel, type UpdateFeed } from "../core/export/ExportPresets";

const { atomicWrite } = require("../electron/atomicWrite");
const { readBounded } = require("../electron/readBounded");

export async function gameChannel(profile: string, title: string, mode: "2d" | "3d", config?: UpdateFeed) {
    const pinned = config && parseUpdateFeed(config);
    if (!pinned?.channel) return { feed: pinned, progressProfile: profile };

    // The channel choice and its progress survive a full game upgrade. The existing
    // game IDs inside each channel still control which saves can be migrated.
    const scope = (channel: string) => createHash("sha256")
        .update(JSON.stringify([mode, title, pinned.url, pinned.publicKey, channel])).digest("hex");
    const file = join(profile, "channel-" + scope(pinned.channel));
    let feed = pinned;
    const choices = pinned.channels;
    if (choices && choices.length > 1) {
        try {
            const stat = await fs.lstat(file);
            if (stat.isFile() && stat.size <= 32) {
                const name = (await readBounded(file, 32)).toString("utf8");
                if (choices.includes(name)) feed = selectUpdateChannel(pinned, name);
            }
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
    }

    return {
        feed,
        progressProfile: join(profile, "channel-saves-" + scope(feed.channel!)),
        select: async (name: string) => {
            const selected = selectUpdateChannel(pinned, name);
            await atomicWrite(file, selected.channel!);
        }
    };
}
