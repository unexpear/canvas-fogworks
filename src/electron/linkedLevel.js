/**
 * @module linkedLevel
 * @description Shared local level transition and offline export loading.
 */
const path = require("path");
const { resolveConfined } = require("./confine");
const { embedProjectImages } = require("./projectImages");
const { readBounded } = require("./readBounded");

/** Resolve first so a cyclic export can reuse the live entry without rereading it from disk. */
function linkedLevelPath(currentFilePath, target) {
    if (typeof target !== "string" || target.trim() === "" || path.isAbsolute(target)) {
        throw new Error("A level transition must name a relative project path.");
    }
    const folder = path.dirname(path.resolve(currentFilePath));
    const filePath = resolveConfined(folder, folder, target, "a level project");
    if (!/\.(vde|json)$/i.test(filePath)) throw new Error("A level transition must target a .vde or .json project.");
    return filePath;
}

async function readLinkedLevel(filePath, imageOptions) {
    const bytes = await readBounded(filePath, 20_000_000, "The level project must be a file of at most 20 MB.");
    return embedProjectImages(filePath, bytes.toString("utf8"), imageOptions);
}

module.exports = { linkedLevelPath, readLinkedLevel };
