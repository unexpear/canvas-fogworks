/** @module readBounded
 * @description Size-checked reads shared by linked level loading and package collection. */
const fs = require("fs").promises;

/** Read at most max+1 bytes, even if a file grows after stat. Reject changes during this read. */
async function readBounded(file, max, limitError = "Package source exceeds its file limit.") {
    const handle = await fs.open(file, "r");
    try {
        const before = await handle.stat();
        if (!before.isFile() || before.size > max) throw new Error(limitError);
        const bytes = Buffer.alloc(Math.min(max, before.size) + 1); let used = 0;
        while (used < bytes.length) {
            const next = await handle.read(bytes, used, bytes.length - used, used);
            if (!next.bytesRead) break;
            used += next.bytesRead;
        }
        const after = await handle.stat();
        if (used !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) {
            throw new Error("Source file changed while being read. Please retry.");
        }
        return bytes.subarray(0, used);
    } finally { await handle.close(); }
}
module.exports = { readBounded };
