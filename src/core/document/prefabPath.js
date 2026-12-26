/** @module prefabPath
 * @description Portable external prefab paths shared by the document validator and desktop scene reader. */
function validPrefabPath(path) {
    return typeof path === "string" && path.length <= 4096 && /\.vde$/i.test(path)
        && !/[\\:\x00-\x1f\x7f?#]/.test(path)
        && path.split("/").every(part => !!part && part.trim() !== "." && part.trim() !== ".." && part.trim() === part);
}

module.exports = { validPrefabPath };
