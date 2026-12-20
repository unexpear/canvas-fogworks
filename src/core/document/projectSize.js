/** @module projectSize
 * @description One serialized project limit shared by native and browser save, open and recovery. */
const MAX_PROJECT_CHARS = 64 * 1024 * 1024;

function assertProjectSize(content) {
    if (content.length > MAX_PROJECT_CHARS) {
        throw new Error("Embedded project exceeds 64MB. Reduce embedded images before saving.");
    }
}

module.exports = { MAX_PROJECT_CHARS, assertProjectSize };
