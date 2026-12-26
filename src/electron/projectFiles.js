/**
 * @module projectFiles
 * @description Compare desktop saves with the accepted disk revision, coordinate writers and preflight Open limits.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { atomicWrite, syncDirectory } = require("./atomicWrite");
const { copyProjectDependencies } = require("./projectDependencies");
const { embedProjectImages } = require("./projectImages");
const { MAX_PROJECT_CHARS } = require("../core/document/projectSize");
const { readBounded } = require("./readBounded");

// UTF-8 needs at most three bytes per JavaScript string unit.
const readProject = file => readBounded(file, MAX_PROJECT_CHARS * 3, "Project exceeds the editor's size limit.");

const digest = bytes => crypto.createHash("sha256").update(bytes).digest("hex");

async function readIfPresent(file) {
    try { return await readProject(file); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
}

function upgradingProject(previous, nextVersion) {
    if (!previous || !/^\d+$/.test(nextVersion)) return false;
    let old;
    try { old = JSON.parse(previous.toString("utf8")); }
    catch { return false; } // A separately approved Save As may replace a non-project.
    return !!old?.document && (Number(old.version) < Number(nextVersion)
        || /^\d+\.\d+\.\d+$/.test(old.version));
}

// Preserve the exact old envelope, including relative asset references. Never replace
// an earlier backup. A failed backup stops the upgrade before the project is touched.
async function backupProject(file, bytes, nextVersion) {
    for (let n = 0; n < 100; n++) {
        const name = file + ".pre-v" + nextVersion + (n ? "." + n : "") + ".bak";
        let handle;
        try { handle = await fs.promises.open(name, "wx", 0o600); }
        catch (error) { if (error.code === "EEXIST") continue; throw error; }
        try {
            await handle.writeFile(bytes);
            await handle.sync();
        } catch (error) {
            await handle.close();
            await fs.promises.unlink(name).catch(() => {});
            throw error;
        }
        await handle.close();
        await syncDirectory(path.dirname(file));
        return;
    }
    throw new Error("No free project backup name. Save a copy in a new folder.");
}

// Save As shares a dependency journal with other projects in the destination folder.
// Publish our claim before looking for peers, so two cooperating processes cannot both
// enter. Unique names let a crashed process leave a harmless, identifiable stale claim.
async function withProjectWriter(folder, write) {
    const claim = `.fogworks-save-${process.pid}-${crypto.randomUUID()}.lock`;
    const file = path.join(folder, claim);
    await fs.promises.writeFile(file, "", { flag: "wx" });
    try {
        for (const peer of await fs.promises.readdir(folder)) {
            const match = /^\.fogworks-save-(\d+)-[a-f0-9-]{36}\.lock$/.exec(peer);
            if (!match || peer === claim) continue;
            try { process.kill(Number(match[1]), 0); }
            catch (error) { if (error.code === "ESRCH") continue; }
            throw new Error("Another project save is in progress in this folder. Retry when it finishes.");
        }
        return await write();
    } finally {
        await fs.promises.unlink(file).catch(() => {});
    }
}

class ProjectFiles {
    revisions = new Map();
    pending = new Map();

    async read(file) {
        const bytes = await readProject(file);
        return { content: await embedProjectImages(file, bytes.toString("utf8")), revision: digest(bytes) };
    }

    async open(file) {
        const { content, revision } = await this.read(file);
        const queue = this.pending.get(file) ?? [];
        queue.push(revision);
        this.pending.set(file, queue);
        return content;
    }

    acknowledge(file, accepted) {
        const queue = this.pending.get(file);
        if (!queue?.length) return;
        const revision = queue.shift();
        if (!queue.length) this.pending.delete(file);
        if (accepted) this.revisions.set(file, revision);
    }

    async chooseDestination(file) {
        // Choosing the current file again must not silently bless a changed disk version.
        if (this.revisions.has(file)) return;
        const bytes = await readIfPresent(file);
        this.revisions.set(file, bytes && digest(bytes));
    }

    async save(file, content, source, conflict, confirmUpgrade) {
        // Preflight before touching any dependencies. The editor normally already embeds
        // images. A hand-written relative source must still pass the same test as Open.
        await embedProjectImages(source || file, content);
        const project = JSON.parse(content);
        const expected = this.revisions.has(file) ? this.revisions.get(file) : this.pending.get(file)?.[0] ?? null;
        return withProjectWriter(path.dirname(file), async () => {
            const previous = await readIfPresent(file);
            const actual = previous && digest(previous);
            if (expected !== actual) {
                const choice = conflict?.(file, actual === null);
                if (choice === "copy" || choice === "reload") return choice;
                if (choice !== "replace") throw new Error("The file changed on disk. Reopen it or save a copy.");
            }
            if (!source && (project?.document?.assets3d ?? []).length) {
                throw new Error("Reopen the original project before relocating its referenced 3D assets.");
            }
            if (!source && Array.isArray(project?.document?.prefabs) && project.document.prefabs.some(p => p?.source)) {
                throw new Error("Reopen the original project to copy its linked scenes or unlink them in Reusable scenes before saving.");
            }
            if (upgradingProject(previous, project?.version)) {
                const answer = confirmUpgrade?.(file, project.version);
                if (answer === "copy") return answer;
                if (answer !== "upgrade") throw new Error("Project upgrade cancelled. The original is unchanged.");
                await backupProject(file, previous, project.version);
            }
            if (source) await copyProjectDependencies(source, file, content);
            await atomicWrite(file, content, fs.promises, actual);
            this.revisions.set(file, digest(content));
            return true;
        });
    }
}

module.exports = { ProjectFiles, withProjectWriter };
