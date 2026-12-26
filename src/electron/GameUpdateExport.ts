/**
 * @module GameUpdateExport
 * @description Build offline content updates from the same 2D or 3D graph used for a full game export.
 */
import { desktopIdentity, type GameBranding } from "../core/export/ExportPresets";
import { compareGameVersions, createGameUpdate, readBundledGame, readGameUpdate, UPDATE_LIMIT } from "../runtime/GameUpdate";
import { checkSaveCompatibility, gameBuildId, type SaveBuild } from "./SaveCompatibility";
const { readBounded } = require("./readBounded");

async function predecessor(build: SaveBuild, branding: GameBranding, previous: string) {
    if (/^[a-f0-9]{64}$/.test(previous)) return previous;
    const bytes = await readBounded(previous, UPDATE_LIMIT, "Choose a previous build of up to 128 MiB.");
    const newer = (title: string, version: string) => {
        if (title !== branding.title) throw new Error("Use the same game title as the previous release.");
        if (compareGameVersions(branding.version, version) <= 0) throw new Error("Increase the game version before exporting an update.");
    };
    if (/\.cfupdate$/i.test(previous)) {
        const prior = readGameUpdate(bytes);
        if (prior.mode !== build.mode) throw new Error("Choose the previous build for the same player mode.");
        newer(prior.title, prior.version);
        return prior.gameId;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.trimStart().startsWith("<")) {
        const { gameId } = readBundledGame(text, build.mode);
        // Match the branded header emitted by playerBranding, outside the payload.
        const header = text.match(/<strong style="overflow-wrap:anywhere">([^<]+) <small>v(\d+\.\d+\.\d+)<\/small><\/strong>/);
        if (header) newer(header[1].replace(/&amp;/g, "&"), header[2]);
        else {
            const fallback = desktopIdentity();
            newer(fallback.productName, fallback.version);
        }
        return gameId;
    }
    if (build.mode !== "3d") throw new Error("Choose a 2D game HTML file, previous update or game ID.");
    const report = await checkSaveCompatibility(build, text);
    if (report.kind !== "build") throw new Error("Choose the previous game build. Player saves cannot serve as update sources.");
    return report.fromGameId;
}

/** Only the main process file picker and CLI can supply paths here. */
export async function prepareGameUpdate(build: SaveBuild, branding: GameBranding | undefined, previous: string) {
    if (!branding) throw new Error("Set a game title and version in Custom game branding to create an update.");
    const { name, productName: title, version } = desktopIdentity(branding);
    const fromGameId = await predecessor(build, branding, previous);
    const bytes = createGameUpdate({ build, title, version, fromGameId });
    const migrations = build.mode === "2d" ? build.game.saveMigrations : JSON.parse(build.serialized).saveMigrations;
    const accepts = migrations?.find((migration: { fromGameId: string }) => migration.fromGameId === fromGameId);
    const message = accepts ? "Accepts previous saves of versions " + accepts.versions.join(", ") + ". Test a real save before sharing."
        : "No migration from this build. Existing saves stay with the earlier version.";
    const filename = `${name}-${build.mode}-${version}-from-${fromGameId.slice(0, 12)}.cfupdate`;
    return { bytes, filename, message, gameId: gameBuildId(build) };
}
