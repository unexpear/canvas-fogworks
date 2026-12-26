/**
 * @module projectSources
 * @description Confined desktop scene links and bounded metadata polling for models, sidecars, HDR images and scenes.
 */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { resolveConfined } = require("./confine");
const { readBounded } = require("./readBounded");
const { MAX_PROJECT_CHARS, assertProjectSize } = require("../core/document/projectSize");
const { validPrefabPath } = require("../core/document/prefabPath");

const MAX_BATCH = 128;
const MAX_PATH = 4096;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

function relativePath(value, sidecar = false) {
    if (typeof value !== "string" || !value.trim() || value.length > MAX_PATH || /[\x00-\x1f:?*]|^[\\/]/.test(value)) {
        throw new Error("Choose a relative source under the project folder.");
    }
    const parts = value.split(/[\\/]/);
    if (!sidecar && parts.some(part => !part || part === ".." || part === ".")) {
        throw new Error("Project sources must use normalized relative paths.");
    }
    return parts.join(path.sep);
}

function projectSource(root, source, allowed) {
    if (typeof source === "string" && /\.vde$/i.test(source) && !validPrefabPath(source)) {
        throw new Error("Choose a project-relative scene path.");
    }
    const relative = relativePath(source);
    if (!allowed.test(relative)) throw new Error("Unsupported project source type.");
    const target = resolveConfined(root, root, relative, "a project source");
    if (!allowed.test(target)) throw new Error("Unsupported project source type.");
    return target;
}

/** Parent segments are legal for glTF URIs only while the resolved file remains under the project. */
function modelSidecar(root, model, uri) {
    if (typeof uri !== "string" || uri.length > MAX_PATH || /[?#]/.test(uri)) throw new Error("Invalid glTF dependency URI.");
    const relative = relativePath(decodeURIComponent(uri), true);
    return resolveConfined(root, path.dirname(model), relative, "a glTF dependency");
}

async function fileIdentity(file) {
    const stat = await fs.promises.stat(file, { bigint: true });
    if (!stat.isFile()) throw new Error("The source must be a regular file.");
    return stat;
}

// Changes to the inode catch atomic replacement. ctime catches many tools that restore mtime.
function stamp(stat) {
    return hash([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join("/"));
}

/** The caller validates the renderer and project authority before any path access. */
async function projectSourceStamps(root, sources, modelSource) {
    if (!Array.isArray(sources) || sources.length > MAX_BATCH) throw new Error("Check at most 128 project sources at once.");
    const result = [];
    let model;
    if (modelSource !== undefined) {
        try { model = projectSource(root, modelSource, /\.(glb|gltf)$/i); }
        catch { return sources.map(() => "unavailable"); }
    }
    // Bound concurrent stat calls and yield between batches even for a large asset library.
    for (let i = 0; i < sources.length; i += 8) {
        const batch = await Promise.all(sources.slice(i, i + 8).map(async source => {
            try {
                const target = model ? modelSidecar(root, model, source)
                    : projectSource(root, source, /\.(glb|gltf|hdr|vde)$/i);
                return stamp(await fileIdentity(target));
            } catch { return "unavailable"; }
        }));
        result.push(...batch);
    }
    return result;
}

async function sceneTarget(project, source) {
    const root = path.dirname(project);
    const target = projectSource(root, source, /\.vde$/i);
    const stat = await fileIdentity(target);
    // Save As may have selected a project that does not yet exist.
    const host = await fs.promises.stat(project, { bigint: true }).catch(error => {
        if (error.code !== "ENOENT") throw error;
        return undefined;
    });
    if (host && stat.dev === host.dev && stat.ino === host.ino) throw new Error("A project cannot link to itself.");
    return { target, stamp: stamp(stat) };
}

async function selectedProjectScene(project, selected) {
    const relative = path.relative(path.dirname(project), selected).split(path.sep).join("/");
    await sceneTarget(project, relative);
    return relative;
}

async function readProjectScene(project, source) {
    const before = await sceneTarget(project, source);
    const bytes = await readBounded(before.target, MAX_PROJECT_CHARS * 3, "Scene exceeds the editor's size limit.");
    const after = await sceneTarget(project, source);
    if (before.target !== after.target || before.stamp !== after.stamp) throw new Error("Scene changed during import. Please retry.");
    const content = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    assertProjectSize(content);
    return { content, digest: hash(bytes), stamp: after.stamp };
}

module.exports = { projectSource, projectSourceStamps, selectedProjectScene, readProjectScene, sceneTarget, modelSidecar };
