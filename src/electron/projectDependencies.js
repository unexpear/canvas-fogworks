/**
 * @module projectDependencies
 * @description Relocates linked levels, external scenes, relative images and 3D sidecars without copying unreferenced packs or overwriting conflicting files.
 * Recovery only unlinks unchanged copies still linked to this transaction's private staging files. Legacy journals cannot establish ownership.
 * The checksummed journal records filesSynced after payload flushes return. That record keeps
 * destination copies and allows cleanup of staging links. Directory durability still depends
 * on platform support. A crash before the append finishes may leave the prior record.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { resolveConfined } = require("./confine");
const { sceneTarget } = require("./projectSources");
const { readBounded } = require("./readBounded");
const atomic = require("./atomicWrite");

const DEPENDENCY_JOURNAL_NAME = ".fogworks-dependency-journal.json";
const JOURNAL_MAGIC = Buffer.from("FWJ1\n");
const JOURNAL_CHECKSUM_BYTES = 8;
const JOURNAL_HEADER_BYTES = 4 + JOURNAL_CHECKSUM_BYTES;
const JOURNAL_RECORD_LIMIT = 8 * 1024 * 1024;

function journalPath(destinationRoot) {
    return path.join(destinationRoot, DEPENDENCY_JOURNAL_NAME);
}

function assertJournalRelative(relative) {
    if (typeof relative !== "string" || relative === "" || relative === "."
        || path.isAbsolute(relative) || path.win32.isAbsolute(relative)) {
        throw new Error("Invalid dependency rollback journal.");
    }
    const parts = relative.split(/[\\/]+/);
    if (parts.some(part => part === "" || part === "." || part === "..")) {
        throw new Error("Invalid dependency rollback journal.");
    }
}

function assertJournalShape(journal) {
    if (!journal || ![1, 2].includes(journal.version) || !Array.isArray(journal.directories) || !Array.isArray(journal.files)
        || (journal.filesSynced !== undefined && journal.filesSynced !== true)) {
        throw new Error("Invalid dependency rollback journal.");
    }
    if (journal.version === 2) {
        if (typeof journal.stage !== "string" || !/^\.fogworks-copy-[A-Za-z0-9]{6}$/.test(journal.stage)
            || typeof journal.stageId !== "string" || journal.files.length > 4096
            || journal.files.some(item => !item || typeof item.digest !== "string" || !/^[0-9a-f]{64}$/.test(item.digest))
            || journal.directories.some(item => !item || typeof item.identity !== "string")) {
            throw new Error("Invalid dependency rollback journal.");
        }
    }
}

function journalChecksum(body) {
    return crypto.createHash("sha256").update(body).digest().subarray(0, JOURNAL_CHECKSUM_BYTES);
}

function encodeJournalRecord(journal) {
    const body = Buffer.from(JSON.stringify(journal), "utf8");
    if (body.length === 0 || body.length > JOURNAL_RECORD_LIMIT) throw new Error("Invalid dependency rollback journal.");
    const header = Buffer.alloc(JOURNAL_HEADER_BYTES);
    header.writeUInt32BE(body.length, 0);
    journalChecksum(body).copy(header, 4);
    return Buffer.concat([header, body]);
}

function encodeJournalLog(journal) {
    return Buffer.concat([JOURNAL_MAGIC, encodeJournalRecord(journal)]);
}

/**
 * The last valid record in an append-only journal. A torn tail is ignored. A legacy single
 * JSON object is still accepted. Invalid JSON and an empty log are refused.
 */
function readDependencyJournal(raw) {
    const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw));
    if (buf.length === 0) throw new Error("Invalid dependency rollback journal.");
    if (buf[0] === 0x7b) {
        let journal;
        try { journal = JSON.parse(buf.toString("utf8")); }
        catch { throw new Error("Invalid dependency rollback journal."); }
        assertJournalShape(journal);
        return journal;
    }
    if (buf.length < JOURNAL_MAGIC.length || !buf.subarray(0, JOURNAL_MAGIC.length).equals(JOURNAL_MAGIC)) {
        throw new Error("Invalid dependency rollback journal.");
    }
    let offset = JOURNAL_MAGIC.length;
    let last = null;
    while (offset + JOURNAL_HEADER_BYTES <= buf.length) {
        const length = buf.readUInt32BE(offset);
        if (!Number.isInteger(length) || length <= 0 || length > JOURNAL_RECORD_LIMIT) break;
        const start = offset + JOURNAL_HEADER_BYTES;
        const end = start + length;
        if (end > buf.length) break;
        const body = buf.subarray(start, end);
        if (!journalChecksum(body).equals(buf.subarray(offset + 4, offset + JOURNAL_HEADER_BYTES))) break;
        let journal;
        try { journal = JSON.parse(body.toString("utf8")); }
        catch { break; }
        try { assertJournalShape(journal); }
        catch { break; }
        last = journal;
        offset = end;
    }
    if (!last) throw new Error("Invalid dependency rollback journal.");
    return last;
}

function digest(data) {
    return crypto.createHash("sha256").update(data).digest("hex");
}

async function inspect(file) {
    try { return await fs.promises.lstat(file, { bigint: true }); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
}

function identity(stat) {
    return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

// Private files stay linked until the commit record is flushed. A replacement breaks the
// link, while an in-place edit changes both names' bytes, so both checks are necessary.
async function removeUnchangedLink(root, item, staged) {
    const target = path.join(root, item.relative);
    if (!fs.existsSync(path.dirname(target))) return;
    resolveConfined(root, root, item.relative, "a rolled-back dependency");
    const proof = await inspect(staged);
    if (!proof?.isFile() || !proof.ino || proof.nlink < 2n || proof.size > 64n * 1024n * 1024n) return;
    const current = await inspect(target);
    if (!current?.isFile() || identity(current) !== identity(proof)) return;
    if (digest(await fs.promises.readFile(staged)) !== item.digest) return;
    const last = await inspect(target);
    if (last?.isFile() && identity(last) === identity(proof) && last.ctimeNs === proof.ctimeNs) {
        await fs.promises.unlink(target);
    }
}

async function removeEmptyDirectory(target) {
    try { await fs.promises.rmdir(target); }
    catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTEMPTY") throw error;
    }
}

async function cleanCopy(root, journal) {
    const stage = path.join(root, journal.stage);
    const stat = await inspect(stage);
    if (!stat?.isDirectory()) return;
    const owner = path.join(stage, ".owner");
    // Some volumes report the last directory change as its creation time.
    // Check the directory's device and inode plus a stable private file.
    // Older journals must still match the entire original directory identity.
    if (journal.stageId.startsWith("owner:")) {
        const marker = await inspect(owner);
        if (!marker?.isFile() || marker.size !== 0n || marker.nlink !== 1n ||
            journal.stageId !== stageIdentity(stat, marker)) return;
    } else if (identity(stat) !== journal.stageId) return;
    for (let i = journal.files.length - 1; i >= 0; --i) {
        const staged = path.join(stage, String(i));
        if (!journal.filesSynced) await removeUnchangedLink(root, journal.files[i], staged);
        await fs.promises.unlink(staged).catch(error => { if (error.code !== "ENOENT") throw error; });
    }
    if (!journal.filesSynced) {
        for (const { relative, identity: created } of [...journal.directories].reverse()) {
            const target = path.join(root, relative);
            if (!fs.existsSync(path.dirname(target))) continue;
            resolveConfined(root, root, relative, "a rolled-back directory");
            const current = await inspect(target);
            if (!current?.isDirectory() || !current.ino || identity(current) !== created) continue;
            await removeEmptyDirectory(target);
        }
    }
    if (journal.stageId.startsWith("owner:")) await fs.promises.unlink(owner);
    await removeEmptyDirectory(stage);
}

function stageIdentity(directory, marker) {
    return `owner:${directory.dev}:${directory.ino}:${identity(marker)}`;
}

/** A legacy journal lists planned names only. Preserve them for the normal conflict check. */
async function rollbackDependencyJournal(destinationRoot) {
    const journalFile = journalPath(destinationRoot);
    await atomic.reapStaleAtomicTemps(journalFile);
    let raw;
    try { raw = await fs.promises.readFile(journalFile); }
    catch (error) { if (error.code === "ENOENT") return false; throw error; }
    const journal = readDependencyJournal(raw);
    for (const entries of [journal.files, journal.directories]) {
        for (const item of entries) assertJournalRelative(journal.version === 1 ? item : item.relative);
    }
    if (journal.version === 2) await cleanCopy(destinationRoot, journal);
    await fs.promises.unlink(journalFile);
    // The names are gone from this process. A refused directory flush is not a power-loss checkpoint.
    await atomic.syncDirectory(destinationRoot);
    return true;
}

/** Flush bytes we created, then their directory entries, before the journal may be removed. */
async function flushCreatedDependencies(destinationRoot, created) {
    for (const relative of created.files) {
        const target = resolveConfined(destinationRoot, destinationRoot, relative, "a destination dependency");
        await atomic.syncFile(target);
    }
    const directories = new Set([destinationRoot]);
    for (const relative of created.directories) {
        directories.add(resolveConfined(destinationRoot, destinationRoot, relative, "a destination directory"));
    }
    for (const relative of created.files) {
        directories.add(path.dirname(resolveConfined(destinationRoot, destinationRoot, relative, "a destination dependency")));
    }
    const ordered = [...directories].sort((left, right) => right.length - left.length);
    for (const directory of ordered) await atomic.syncDirectory(directory);
}

/** Discover all dependencies before creating destination directories or files. */
async function copyProjectDependencies(sourceProject, destinationProject, content) {
    const sourceRoot = path.dirname(sourceProject), destinationRoot = path.dirname(destinationProject);
    // An ordinary Save must still work with an offline linked source.
    if (path.resolve(sourceProject) === path.resolve(destinationProject)) return;
    const sameFolder = fs.realpathSync.native(sourceRoot) === fs.realpathSync.native(destinationRoot);
    if (!sameFolder) await rollbackDependencyJournal(destinationRoot);
    const sourceEntry = resolveConfined(sourceRoot, sourceRoot, path.basename(sourceProject), "the source project");
    async function isSourceEntry(file) {
        if (file === sourceEntry) return true;
        // Some case-insensitive volumes preserve the caller's spelling in realpath.
        // A case-only match is ambiguous until both names identify the same file.
        if (file.toLowerCase() !== sourceEntry.toLowerCase()) return false;
        const [entry, target] = await Promise.all([inspect(sourceEntry), inspect(file)]);
        return entry?.isFile() && target?.isFile() && entry.ino !== 0n && identity(entry) === identity(target);
    }
    const destinationEntry = resolveConfined(destinationRoot, destinationRoot, path.basename(destinationProject), "the destination project");
    const conflictsWithEntry = confined => confined === destinationEntry || (process.platform === "win32"
        && confined.toLowerCase() === destinationEntry.toLowerCase());
    const destinationStat = await inspect(destinationEntry);
    const files = new Map();
    const projects = new Set([path.resolve(sourceProject)]);
    let total = 0;
    async function add(base, relative) {
        if (typeof relative !== "string" || path.isAbsolute(relative) || /(^[a-z][a-z0-9+.-]*:|[?#])/i.test(relative)) {
            throw new Error("Only local relative project dependencies can be relocated.");
        }
        const logical = path.resolve(base, relative);
        const within = path.relative(path.resolve(sourceRoot), logical);
        if (within.startsWith(`..${path.sep}`) || within === ".." || path.isAbsolute(within)) throw new Error("Dependency outside the chosen folder.");
        const file = resolveConfined(sourceRoot, base, relative, "a project dependency");
        if (files.has(logical)) return files.get(logical).data;
        const stat = await fs.promises.stat(file);
        if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error("Invalid or oversized project dependency.");
        if (total + stat.size > 256 * 1024 * 1024 || files.size >= 4096) throw new Error("Project dependency copy exceeds its bounded batch.");
        const data = await readBounded(file, 64 * 1024 * 1024, "Invalid or oversized project dependency.");
        total += data.length;
        if (data.length > 64 * 1024 * 1024 || total > 256 * 1024 * 1024) throw new Error("Project dependency changed beyond its bounded batch.");
        files.set(logical, { file, data });
        return data;
    }
    // A scene link carries one opaque source file. Its reachable assets already
    // appear in the host tables with rebased paths. Do not chase links in its
    // own library or silently rewrite the file as a renamed return level.
    async function linkedScenes(project, doc) {
        if (!Array.isArray(doc?.prefabs)) return;
        const base = path.dirname(project);
        for (const prefab of doc.prefabs) {
            if (prefab?.source === undefined) continue;
            const relative = prefab.source?.path;
            const conflict = "A linked scene conflicts with the project filename. Choose a different project name.";
            if (typeof relative === "string" && conflictsWithEntry(path.resolve(base, relative))) throw new Error(conflict);
            try {
                const before = await sceneTarget(project, relative);
                const sourceStat = destinationStat && await inspect(before.target);
                if (conflictsWithEntry(before.target) || (sourceStat && identity(sourceStat) === identity(destinationStat))) {
                    throw new Error(conflict);
                }
                if (sameFolder) continue;
                await add(base, relative);
                const after = await sceneTarget(project, relative);
                const item = files.get(path.resolve(base, relative));
                if (before.stamp !== after.stamp || item.file !== after.target) throw new Error("Scene changed during copy. Please retry.");
                if (item.rewritten) throw new Error("A linked scene cannot also be a level that needs renaming.");
                item.scene = true;
            } catch (error) {
                throw new Error(`Cannot relocate linked scene “${relative}”. ${error.message} Restore the file or unlink it in Reusable scenes.`);
            }
        }
    }
    async function visit(project, raw) {
      const base = path.dirname(project), parsed = JSON.parse(raw), doc = parsed?.document;
      if (!doc || typeof doc !== "object") throw new Error("Invalid linked project document.");
      await linkedScenes(project, doc);
      const assets = doc.assets3d ?? [];
      if (!Array.isArray(assets) || assets.length > 4096) throw new Error("Invalid project asset table.");
      // Image fields also occur in animation states, instance overrides and tilesets.
      const templateNodes = Array.isArray(doc.prefabs)
          ? doc.prefabs.flatMap(prefab => Array.isArray(prefab?.nodes) ? prefab.nodes : []) : [];
      const pending = [doc.nodes, doc.tilesets, templateNodes];
      while (pending.length) {
          const value = pending.pop();
          if (!value || typeof value !== "object") continue;
          for (const [key, child] of Object.entries(value)) {
              if (key === "userData") continue;
              if (key === "src" && typeof child === "string") {
                  if (/^data:image\//i.test(child)) continue;
                  await add(base, decodeURIComponent(child));
              } else if (child && typeof child === "object") pending.push(child);
          }
      }
      for (const asset of assets) {
        const source = asset?.kind === "material" && typeof asset.source === "string"
            ? asset.source.replace(/#material-\d+$/, "") : asset?.source;
        if (typeof source !== "string" || !/\.(gltf|glb|hdr)$/i.test(source)) {
            throw new Error("Save As cannot relocate this asset source format.");
        }
        const file = path.resolve(base, source);
        const data = await add(base, source);
        let json;
        if (/\.gltf$/i.test(file)) json = JSON.parse(data.toString("utf8"));
        if (/\.glb$/i.test(file)) {
            if (data.length < 20 || data.readUInt32LE(0) !== 0x46546c67 || data.readUInt32LE(4) !== 2
                || data.readUInt32LE(8) !== data.length || data.readUInt32LE(16) !== 0x4e4f534a
                || 20 + data.readUInt32LE(12) > data.length) throw new Error("Invalid GLB dependency container.");
            json = JSON.parse(data.subarray(20, 20 + data.readUInt32LE(12)).toString("utf8").trim());
        }
        if (json) for (const entry of [...(json.buffers ?? []), ...(json.images ?? [])]) {
            if (entry.uri === undefined || /^data:/i.test(entry.uri)) continue;
            if (typeof entry.uri !== "string" || /(^[a-z][a-z0-9+.-]*:|^[\\/]|[?#])/i.test(entry.uri)) {
                throw new Error("Only local relative glTF dependencies can be relocated.");
            }
            await add(path.dirname(file), decodeURIComponent(entry.uri));
        }
      }
      let changed = false;
      for (const node of [...Object.values(doc.nodes ?? {}), ...templateNodes]) {
          const target = node?.entity?.transitionTo;
          if (target === undefined) continue;
          if (typeof target !== "string" || path.isAbsolute(target) || !/\.(vde|json)$/i.test(target)) throw new Error("Invalid relative level target.");
          // Match the runtime's per-level confinement rather than packaging unreachable levels.
          const targetFile = resolveConfined(base, base, target, "a level project");
          const logical = path.resolve(base, target);
          if (await isSourceEntry(targetFile)) {
              if (project === path.resolve(sourceProject)) {
                  if (path.basename(sourceProject) !== path.basename(destinationProject)) {
                      throw new Error("A self-linked entry level must retain its filename during Save As.");
                  }
                  continue;
              }
              const replacement = path.relative(base, path.join(sourceRoot, path.basename(destinationProject))).split(path.sep).join("/");
              if (replacement !== target) { node.entity.transitionTo = replacement; changed = true; }
              continue;
          }
          if (projects.has(logical)) continue;
          if (projects.size >= 32) throw new Error("A portable project is limited to 32 linked levels.");
          projects.add(logical);
          const bytes = await add(base, target);
          if (bytes.length > 20_000_000) throw new Error("The level project is larger than 20 MB.");
          await visit(logical, bytes.toString("utf8"));
      }
      if (changed) {
          const item = files.get(project);
          if (item.scene) throw new Error("A linked scene cannot also be a level that needs renaming.");
          item.data = Buffer.from(JSON.stringify(parsed));
          item.rewritten = true;
      }
    }
    if (sameFolder) return linkedScenes(sourceProject, JSON.parse(content)?.document);
    await visit(path.resolve(sourceProject), content);
    const planned = [];
    const directories = [];
    const seenDirs = new Set();
    for (const [logical, { data }] of files) {
        const relative = path.relative(path.resolve(sourceRoot), logical);
        if (!relative || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) {
            throw new Error("Dependency outside the chosen folder.");
        }
        if (path.basename(relative) === DEPENDENCY_JOURNAL_NAME) throw new Error("A dependency conflicts with the copy journal.");
        const parts = path.dirname(relative).split(path.sep).filter(part => part && part !== ".");
        let parent = destinationRoot;
        let relativeDir = "";
        let missingParent = false;
        for (const part of parts) {
            relativeDir = relativeDir ? path.join(relativeDir, part) : part;
            if (missingParent) {
                if (!seenDirs.has(relativeDir)) { seenDirs.add(relativeDir); directories.push(relativeDir); }
                continue;
            }
            if (!fs.existsSync(path.join(parent, part))) {
                missingParent = true;
                if (!seenDirs.has(relativeDir)) { seenDirs.add(relativeDir); directories.push(relativeDir); }
                continue;
            }
            // Enter an existing directory only after resolving junctions, one level at a time.
            parent = resolveConfined(destinationRoot, parent, part, "a destination directory");
        }
        if (missingParent) {
            planned.push({ data, relative });
            continue;
        }
        const confined = resolveConfined(destinationRoot, destinationRoot, relative, "a destination dependency");
        // Reserve the entry's spelling and Windows case aliases even while the entry is absent.
        // Conservatively refuse ambiguous entry names on Windows case-sensitive folders too.
        if (conflictsWithEntry(confined)) throw new Error("A dependency conflicts with the project filename.");
        try {
            if (!(await fs.promises.readFile(confined)).equals(data)) throw new Error(`Dependency conflict: ${relative}. Choose an empty project folder.`);
        } catch (error) {
            if (error.code !== "ENOENT") throw error;
            planned.push({ data, relative });
        }
    }
    if (directories.length === 0 && planned.length === 0) return;
    const stage = await fs.promises.mkdtemp(path.join(destinationRoot, ".fogworks-copy-"));
    const stageStat = await inspect(stage);
    const journal = {
        version: 2, stage: path.basename(stage), stageId: identity(stageStat),
        directories: [], files: planned.map(({ relative, data }) => ({ relative, digest: digest(data) }))
    };
    const created = { files: [], directories: [] };
    const journalFile = journalPath(destinationRoot);
    let published = false;
    try {
        if (stageStat.ino) {
            const owner = await fs.promises.open(path.join(stage, ".owner"), "wx", 0o600);
            try { journal.stageId = stageIdentity(stageStat, await owner.stat({ bigint: true })); }
            finally { await owner.close(); }
        }
        await atomic.atomicWrite(journalFile, encodeJournalLog(journal));
        published = true;
        for (const relative of directories) {
            const next = resolveConfined(destinationRoot, destinationRoot, relative, "a destination directory");
            try {
                await fs.promises.mkdir(next);
                journal.directories.push({ relative, identity: identity(await inspect(next)) });
                created.directories.push(relative);
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
            }
        }
        // A crash before this checkpoint may leave empty directories. Never guess who made them.
        if (created.directories.length) await atomic.appendFileSynced(journalFile, encodeJournalRecord(journal));
        for (const [index, item] of planned.entries()) {
            const staged = path.join(stage, String(index));
            await fs.promises.writeFile(staged, item.data, { flag: "wx" });
            const confined = resolveConfined(destinationRoot, destinationRoot, item.relative, "a destination dependency");
            if (conflictsWithEntry(confined)) throw new Error("A dependency conflicts with the project filename.");
            try {
                try {
                    await fs.promises.link(staged, confined);
                } catch (error) {
                    // Removable volumes and mount boundaries may not support links. Keep any
                    // unprovable copies on rollback and check them as existing assets on retry.
                    if (!["EXDEV", "EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EINVAL"].includes(error.code)) throw error;
                    await fs.promises.copyFile(staged, confined, fs.constants.COPYFILE_EXCL);
                }
                created.files.push(item.relative);
            } catch (error) {
                if (error.code !== "EEXIST") throw error;
                // Another writer or a case alias won exclusive creation.
                const existing = resolveConfined(destinationRoot, destinationRoot, item.relative, "a destination dependency");
                if (!(await fs.promises.readFile(existing)).equals(item.data)) {
                    throw new Error(`Dependency conflict: ${item.relative}. Choose an empty project folder.`);
                }
            }
        }
        await flushCreatedDependencies(destinationRoot, created);
        // Append filesSynced only after those file syncs returned. Rollback of a record that
        // still says filesSynced must not delete the copies. The append is file-flushed before
        // the name is removed. A crash before that file sync returns can still show the previous
        // record. A later directory flush is not what publishes these bytes.
        journal.filesSynced = true;
        await atomic.appendFileSynced(journalFile, encodeJournalRecord(journal));
        await cleanCopy(destinationRoot, journal);
        await fs.promises.unlink(journalFile);
        await atomic.syncDirectory(destinationRoot);
    } catch (error) {
        try {
            if (published) await rollbackDependencyJournal(destinationRoot);
            else await cleanCopy(destinationRoot, { ...journal, files: [] });
        }
        catch (rollbackError) {
            error.message += ` Rollback failed: ${rollbackError.message}`;
        }
        throw error;
    }
}
module.exports = {
    copyProjectDependencies,
    rollbackDependencyJournal,
    readDependencyJournal,
    DEPENDENCY_JOURNAL_NAME
};
