/**
 * @module crash-writer-io
 * @description Pauses the project and gameplay save writers at real atomic-write checkpoints.
 */
const fs = require("fs");
const { syncDirectory } = require("../src/electron/atomicWrite");

function crashWriterIO(dir, phase, pause) {
    let renamed = false;
    return {
        ...fs.promises,
        open: async (file, ...args) => {
            if (file === dir) {
                if (renamed && phase === "directory-sync-attempted") {
                    // A host can refuse the directory open itself. Pause after the
                    // production attempt in either case and propagate real I/O errors.
                    await syncDirectory(dir);
                    return pause();
                }
                return fs.promises.open(file, ...args);
            }
            const handle = await fs.promises.open(file, ...args);
            return {
                close: () => handle.close(),
                writeFile: async data => {
                    if (phase === "partial-write") {
                        await handle.writeFile(data.slice(0, 19));
                        return pause();
                    }
                    await handle.writeFile(data);
                },
                sync: async () => {
                    await handle.sync();
                    if (phase === "flushed" && !renamed) await pause();
                }
            };
        },
        rename: async (...args) => {
            if (phase === "before-rename") await pause();
            await fs.promises.rename(...args);
            renamed = true;
            if (phase === "after-rename") await pause();
        }
    };
}

module.exports = { crashWriterIO };
