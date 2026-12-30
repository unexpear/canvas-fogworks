/**
 * @module PatchSource
 * @description Read only the verified sibling stream files needed to patch a bundled desktop game.
 */
import { constants, promises as fs } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import type { SaveBuild } from "../electron/SaveCompatibility";
import type { PackageStreamFile } from "../runtime/GamePackage";
import { checkUpdateChunk, inspectSpatialUpdate } from "../runtime/GameUpdate";

async function readStream(directory: string, file: PackageStreamFile, bundled: boolean) {
    const name = file.id + ".bin";
    const path = join(directory, name);
    const before = await fs.lstat(path, { bigint: true });
    if (!before.isFile() || (!bundled && before.nlink !== 1n) || relative(directory, await fs.realpath(path)) !== name) {
        throw new Error("A patch source stream is not a regular file in the game's streams folder.");
    }
    // Electron's virtual ASAR stat has a synthetic inode. Opening a file would
    // yield a different temporary inode. Only the player's own packed streams
    // may use the virtual reader, still with a bounded size and digest check.
    if (bundled) {
        if (Number(before.size) !== file.bytes) throw new Error("A bundled patch source stream has the wrong size.");
        return { id: file.id, bytes: checkUpdateChunk(file, await fs.readFile(path)) };
    }
    const handle = await fs.open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
    try {
        const stat = await handle.stat({ bigint: true });
        if (!stat.isFile() || stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== BigInt(file.bytes)) {
            throw new Error("A patch source stream changed or has the wrong size.");
        }
        const bytes = Buffer.alloc(file.bytes);
        let used = 0;
        while (used < bytes.length) {
            const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
            if (!bytesRead) throw new Error("Incomplete patch source stream.");
            used += bytesRead;
        }
        const after = await handle.stat({ bigint: true });
        if (after.size !== stat.size || after.mtimeNs !== stat.mtimeNs || after.nlink !== 1n) {
            throw new Error("A patch source stream changed while reading.");
        }
        return { id: file.id, bytes: checkUpdateChunk(file, bytes) };
    } finally { await handle.close(); }
}

/** The caller supplies readBundledGame's build and the selected HTML path.
 * Already self-contained builds need no files. Validate the whole catalog,
 * including the aggregate byte limit and portable stream IDs, before any I/O. */
export async function readPatchSource(build: SaveBuild, htmlPath: string): Promise<SaveBuild> {
    if (build.mode === "2d" || build.chunks !== undefined) return build;
    const { streams } = inspectSpatialUpdate(build.serialized);
    if (!streams.length) return build;
    const root = await fs.realpath(dirname(htmlPath));
    const directory = join(root, "streams");
    if (!(await fs.lstat(htmlPath)).isFile() || !(await fs.lstat(directory)).isDirectory() ||
        relative(root, await fs.realpath(directory)) !== "streams") {
        throw new Error("Use the original game HTML and its sibling streams folder without redirection.");
    }
    const bundled = !!process.versions.electron && basename(__dirname) === "app.asar" && htmlPath === join(__dirname, "game.html");
    const chunks = [];
    for (const stream of streams) chunks.push(await readStream(directory, stream, bundled));
    return { ...build, chunks };
}
