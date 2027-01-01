/**
 * @module publish-release
 * @description Publish one verified tag, resuming interrupted GitHub uploads and ambiguous writes.
 */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { setTimeout: sleep } = require("node:timers/promises");
const { versionFromTag, filenames, checksums, readManifest } = require("./release");

const attempts = 5;
const bot = "github-actions[bot]";
const digest = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");

class Retry extends Error {
    constructor(message, wait = 0) {
        super(message);
        this.wait = wait;
    }
}

// Recompute the entire manifest, including the names, before making any requests.
async function readBuild(directory, version, manifestDigest) {
    const downloads = path.join(directory, "downloads");
    const sums = await checksums(downloads, version);
    const folder = path.join(directory, "manifest");
    const signed = fs.existsSync(path.join(folder, "SHA256SUMS.asc"));
    const manifest = readManifest(folder,version,signed);
    if (manifest.digest !== manifestDigest) throw new Error("Release manifest changed after verification.");
    if (sums !== manifest.files.get("SHA256SUMS").toString("utf8"))
        throw new Error("Release files do not match the verified manifest.");
    const lines = sums.split("\n");
    const files = new Map(filenames(version).map((name, i) => {
        const file = path.join(downloads, name);
        return [name, { file, size: fs.statSync(file).size, digest: "sha256:" + lines[i].slice(0, 64) }];
    }));
    for (const [name,bytes] of manifest.files) {
        if (name !== "NOTES.md") files.set(name, { file:path.join(folder,name), size:bytes.length, digest:digest(bytes) });
    }
    return { files, notes:manifest.files.get("NOTES.md").toString("utf8") };
}

function retryDelay(response) {
    const after = response.headers.get("retry-after");
    if (after) return /^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now();
    if (response.headers.get("x-ratelimit-remaining") === "0") {
        const reset = Number(response.headers.get("x-ratelimit-reset"));
        return reset ? reset * 1000 - Date.now() : 60000;
    }
    return response.status === 429 ? 60000 : 0;
}

function github(repo, token, request) {
    return async function api(resource, method = "GET", data) {
        const upload = data instanceof Blob;
        const host = upload ? "uploads.github.com" : "api.github.com";
        const headers = { Accept: "application/vnd.github+json", Authorization: "Bearer " + token };
        if (data) headers["Content-Type"] = upload ? "application/octet-stream" : "application/json";
        const label = method + " " + resource;
        let response, text;
        try {
            response = await request("https://" + host + "/repos/" + repo + "/" + resource, {
                method, headers, redirect: "error", signal: AbortSignal.timeout(upload ? 180000 : 30000),
                body: upload ? data : JSON.stringify(data)
            });
            text = await response.text();
        } catch (error) {
            if (error instanceof TypeError || ["TimeoutError", "AbortError"].includes(error.name))
                throw new Retry(label + " lost its response.");
            throw error;
        }
        if (!response.ok) {
            const { status } = response;
            const message = label + " returned HTTP " + status;
            const wait = retryDelay(response);
            const limited = status === 403 && (wait || /rate limit/i.test(text));
            if (status >= 500 || status === 408 || status === 429 || limited ||
                (status === 422 && /already_exists/.test(text) && method === "POST")) {
                throw new Retry(message, limited && !wait ? 60000 : wait);
            }
            throw new Error(message);
        }
        if (response.status === 204) return;
        try { return JSON.parse(text); }
        catch { throw new Retry(label + " returned an incomplete response."); }
    };
}

function checkAssets(release, files) {
    const seen = new Set(), starters = [];
    for (const asset of release.assets) {
        const file = files.get(asset.name);
        if (!file || seen.has(asset.name)) throw new Error("Unexpected or duplicate release asset.");
        seen.add(asset.name);
        if (release.draft && asset.state === "starter" && asset.size === 0 &&
            asset.uploader?.login === bot && Number.isSafeInteger(asset.id)) {
            starters.push(asset.id);
            continue;
        }
        if (asset.state !== "uploaded" || asset.size !== file.size || asset.digest !== file.digest) {
            throw new Error("Release asset conflicts with the tested build: " + asset.name);
        }
    }
    if (!release.draft && seen.size !== files.size) throw new Error("Published release is incomplete.");
    return { seen, starters };
}

async function publishRelease({ repo, token, tag, commit, version, manifestDigest, directory = ".", request = fetch,
    delay = sleep, log = console.log }) {
    if (!token || !/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[a-f0-9]{40}$/.test(commit) ||
        versionFromTag(tag) !== version) throw new Error("Invalid release inputs.");
    const { files, notes } = await readBuild(directory, version, manifestDigest);
    const api = github(repo, token, request);
    const name = "Canvas Fogworks " + version, prerelease = version.includes("-");
    let id, publishRequested = false;
    async function checkTag() {
        const current = await api("commits/refs/tags/" + tag);
        if (current.sha !== commit) throw new Error("The tag no longer points to the tested commit.");
    }
    function validate(release) {
        if (!Number.isSafeInteger(release.id) || (id !== undefined && id !== release.id) ||
            release.tag_name !== tag || release.author?.login !== bot || release.name !== name ||
            release.prerelease !== prerelease || typeof release.draft !== "boolean" ||
            release.body !== notes || !Array.isArray(release.assets)) {
            throw new Error("Release identity or notes conflict with this build.");
        }
        id = release.id;
        return checkAssets(release, files);
    }
    async function findRelease() {
        // The tag endpoint omits drafts. Search all pages, including private drafts visible to the writer.
        let found;
        for (let page = 1; ; page++) {
            const entries = await api("releases?per_page=100&page=" + page);
            if (!Array.isArray(entries)) throw new Error("Invalid release listing.");
            for (const release of entries) {
                if (release.tag_name !== tag) continue;
                if (found) throw new Error("Multiple releases use the same tag.");
                found = release;
            }
            if (entries.length < 100) return found;
        }
    }
    async function isPublished() {
        const release = await api("releases/" + id);
        validate(release);
        return !release.draft;
    }
    async function reconcile() {
        await checkTag();
        let release = id ? await api("releases/" + id) : await findRelease();
        if (!release) {
            log("Creating draft for " + tag);
            release = await api("releases", "POST", {
                tag_name: tag, target_commitish: commit, name, body: notes, prerelease, draft: true
            });
        }
        let { seen, starters } = validate(release);
        if (!release.draft) return;

        // A failed GitHub upload can leave an empty 'starter'. Never remove uploaded assets.
        for (const starter of starters) {
            const current = await api("releases/" + id);
            if (!validate(current).starters.includes(starter)) throw new Retry("Upload state changed.");
            await api("releases/assets/" + starter, "DELETE");
        }
        if (starters.length) {
            release = await api("releases/" + id);
            const cleaned = validate(release);
            if (!release.draft) return;
            if (cleaned.starters.length) throw new Retry("Incomplete upload still visible.");
            seen = cleaned.seen;
        }
        for (const [filename, file] of files) {
            if (seen.has(filename)) continue;
            log("Uploading " + filename);
            await api("releases/" + id + "/assets?name=" + encodeURIComponent(filename), "POST",
                await fs.openAsBlob(file.file));
        }

        // Check all server-side digests and the tag again immediately before making anything public.
        release = await api("releases/" + id);
        const uploaded = validate(release);
        if (!release.draft) return;
        if (uploaded.seen.size !== files.size || uploaded.starters.length) throw new Retry("Uploads are incomplete.");
        await checkTag();
        publishRequested = true;
        await api("releases/" + id, "PATCH", { draft: false });
        if (!await isPublished()) throw new Retry("Release is still a draft.");
    }

    // Re-read remote state on every retry. A lost response can mean the write succeeded.
    for (let i = 0; i < attempts; i++) {
        try {
            await reconcile();
            break;
        } catch (error) {
            if (!(error instanceof Retry)) throw error;
            const ms = Math.max(2000 * 2 ** i, error.wait);
            if (i === attempts - 1 || !Number.isFinite(ms) || ms > 120000) {
                // Even the final PATCH may have committed. Only observe, never send a sixth write.
                if (publishRequested && error.wait === 0) {
                    try {
                        await checkTag();
                        if (await isPublished()) break;
                    } catch (check) {
                        if (!(check instanceof Retry)) throw check;
                    }
                }
                throw new Error(error.message + ". Re-run failed jobs on the original tag run to resume safely.");
            }
            log(error.message + " Checking release state again in " + ms / 1000 + "s.");
            await delay(ms);
        }
    }
    log("Published and verified " + tag + " (release " + id + ").");
    return id;
}

if (require.main === module) {
    const { GITHUB_REPOSITORY: repo, GH_TOKEN: token, RELEASE_TAG: tag, COMMIT: commit, VERSION: version } = process.env;
    publishRelease({ repo, token, tag, commit, version, manifestDigest:process.env.MANIFEST_DIGEST }).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { publishRelease };
