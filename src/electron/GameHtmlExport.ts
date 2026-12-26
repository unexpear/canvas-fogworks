/**
 * @module GameHtmlExport
 * @description Builds portable 2D level graphs and publishes standalone HTML without replacing an existing build.
 */
import { constants, promises as fs, realpathSync } from "fs";
import * as path from "path";
import type { GameBuildCache } from "./GameBuildCache";
import { GameAssetCook } from "./GameAssetCook";
import type { CookOptions } from "../core/export/ExportPresets";
import { gameLevelContent, prepareGameLevel, GamePackage } from "../core/export/GameExport";
const { linkedLevelPath, readLinkedLevel } = require("./linkedLevel");
const { embedProjectImages } = require("./projectImages");
const { saveMigrationsFromDocument } = require("../runtime/saveMigrationTable");

async function prepareLevel(source: string, cache?: GameBuildCache) {
    if (!cache) return prepareGameLevel(source);
    // Keep only the validated transition plan in the cache, never a playable
    // copy of an unsaved project. The final HTML writer validates every level.
    let content: string | undefined;
    const targets = await cache.reuse("level2d", source, "", () => {
        const result = prepareGameLevel(source);
        content = result.content;
        return result.targets;
    });
    return { content: content ?? gameLevelContent(source), targets };
}

export async function collectGameLevels(project: string | null, liveContent: string, cache?: GameBuildCache,
                                        cook?: CookOptions, onCook?: (summary: string) => void): Promise<GamePackage> {
    const cooker = cook === undefined ? undefined : new GameAssetCook(cook, cache);
    const levels: GamePackage["levels"] = Object.create(null);
    const seen = new Map<string, string>();
    let total = 0;
    async function visit(file: string, live?: string): Promise<string> {
        const prior = seen.get(file);
        if (prior) return prior;
        if (seen.size >= 32) throw new Error("Game export exceeds 32 levels.");
        const options = { includePrefabs: false };
        const source: string = live === undefined ? await readLinkedLevel(file, options)
            : project ? await embedProjectImages(file, live, options) : live;
        // Embed on every build so edits to an image also invalidate its owning level.
        const prepared = await prepareLevel(source, cache);
        const { targets } = prepared;
        const content = cooker ? await cooker.level(prepared.content) : prepared.content;
        total += content.length;
        if (total > 64 * 1024 * 1024) throw new Error("Game export exceeds 64MB.");
        const id = `level${seen.size}`;
        seen.set(file, id);
        levels[id] = { content, links: Object.create(null) };
        for (const target of targets) {
            if (!project) throw new Error("Save the project before exporting linked levels.");
            levels[id].links[target] = await visit(linkedLevelPath(file, target));
        }
        return id;
    }
    const entry = await visit(project ? realpathSync.native(project) : "entry", liveContent);
    const migrations = saveMigrationsFromDocument(liveContent);
    if (cooker) onCook?.(cooker.summary());
    return migrations.length ? { entry, levels, saveMigrations: migrations } : { entry, levels };
}

/** Stage the complete HTML beside its destination. A competing writer always keeps its file. */
export async function publishGameHtml(destination: string, html: string): Promise<string> {
    return publishGameFile(destination, html);
}

export async function publishGameFile(destination: string, content: string | Buffer): Promise<string> {
    const stage = await fs.mkdtemp(path.join(path.dirname(destination), ".fogworks-export-"));
    const prepared = path.join(stage, "payload");
    try {
        await fs.writeFile(prepared, content, { flag: "wx" });
        try {
            await fs.link(prepared, destination);
        } catch (error) {
            // FAT and some shared folders do not provide hard links.
            if (!["ENOSYS", "ENOTSUP", "EOPNOTSUPP", "EPERM", "EXDEV"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            await fs.copyFile(prepared, destination, constants.COPYFILE_EXCL);
        }
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") {
            throw new Error(`${path.basename(destination)} already exists. Choose an empty export folder to preserve it.`);
        }
        throw error;
    } finally {
        await fs.rm(stage, { recursive: true, force: true });
    }
    return destination;
}
