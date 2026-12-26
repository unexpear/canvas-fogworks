/** @module projectFiles.test
 * @description Exercises the desktop save boundary using real disposable projects and competing writers. */
import * as fs from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { createHash } from "crypto";
import { MAX_PROJECT_CHARS, assertProjectSize } from "../core/document/projectSize";
const { ProjectFiles, withProjectWriter } = require("./projectFiles");
const { atomicWrite } = require("./atomicWrite");

let folder: string, file: string, files: InstanceType<typeof ProjectFiles>;
const original = JSON.stringify({ document: { nodes: { sprite: { src: "local.png" } } } });
const edit = JSON.stringify({ document: { nodes: {} } });
beforeEach(async () => {
    folder = fs.mkdtempSync(join(tmpdir(), "fogworks-disk-"));
    file = join(folder, "entry.vde");
    fs.writeFileSync(file, original);
    fs.writeFileSync(join(folder, "local.png"), "image");
    files = new ProjectFiles();
    expect(await files.open(file)).toContain("data:image/png");
    files.acknowledge(file, true);
});
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

test("Open records raw bytes before embedding. Success advances the revision, cancelled reopen does not", async () => {
    await files.save(file, edit, file);
    await files.save(file, original, file);
    fs.writeFileSync(file, edit);
    await files.open(file);
    files.acknowledge(file, false);
    await files.chooseDestination(file);
    await expect(files.save(file, original, file)).rejects.toThrow(/changed on disk/);
    expect(fs.readFileSync(file, "utf8")).toBe(edit);
    await files.open(file);
    files.acknowledge(file, true);
    await expect(files.save(file, original, file)).resolves.toBe(true);
});

test("two sessions cannot clobber one another, including a replacement with equal length", async () => {
    const peer = new ProjectFiles();
    await peer.open(file);
    peer.acknowledge(file, true);
    const external = original.replace("sprite", "button");
    await peer.save(file, external, file);
    await expect(files.save(file, edit, file, () => "copy")).resolves.toBe("copy");
    await expect(files.save(file, edit, file, () => "reload")).resolves.toBe("reload");
    await expect(files.save(file, edit, file, () => "cancel")).rejects.toThrow(/changed on disk/);
    expect(fs.readFileSync(file, "utf8")).toBe(external);
    await expect(files.save(file, edit, file, () => "replace")).resolves.toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(edit);
});

test("a deleted or moved project and a late Save As collision require explicit confirmation", async () => {
    fs.renameSync(file, file + ".moved");
    await expect(files.save(file, edit, file)).rejects.toThrow(/changed on disk/);
    expect(fs.existsSync(file)).toBe(false);
    const copy = join(folder, "new.vde");
    await files.chooseDestination(copy);
    fs.writeFileSync(copy, "outside");
    await expect(files.save(copy, edit, file)).rejects.toThrow(/changed on disk/);
    expect(fs.readFileSync(copy, "utf8")).toBe("outside");
});

test("concurrent writers to one project folder are excluded and a retry succeeds", async () => {
    await withProjectWriter(folder, async () => {
        await expect(files.save(file, edit, file)).rejects.toThrow(/in progress/);
    });
    await expect(files.save(file, edit, file)).resolves.toBe(true);
    expect(fs.readdirSync(folder).sort()).toEqual(["entry.vde", "local.png"]);
});

test("an edit during staging aborts the rename and leaves no replayable marker", async () => {
    const revision = createHash("sha256").update(original).digest("hex");
    const io = {
        ...fs.promises,
        open: async (name: string, flags: string, mode: number) => {
            const handle = await fs.promises.open(name, flags, mode);
            if (name.endsWith(".tmp")) fs.writeFileSync(file, "external");
            return handle;
        }
    };
    await expect(atomicWrite(file, edit, io, revision)).rejects.toThrow(/changed on disk/);
    expect(fs.readFileSync(file, "utf8")).toBe("external");
    expect(fs.readdirSync(folder).sort()).toEqual(["entry.vde", "local.png"]);
});

test("size is measured in string units at the boundary, before any Save As dependency writes", async () => {
    const limit = "é".repeat(MAX_PROJECT_CHARS);
    expect(() => assertProjectSize(limit.slice(1))).not.toThrow();
    expect(() => assertProjectSize(limit)).not.toThrow();
    const destination = join(folder, "copy");
    fs.mkdirSync(destination);
    await expect(files.save(join(destination, "entry.vde"), limit + "x", file)).rejects.toThrow(/64MB/);
    expect(fs.readdirSync(destination)).toEqual([]);
    expect(fs.readFileSync(file, "utf8")).toBe(original);
});

test("schema upgrade is opt-in, keeps the original bytes beside the project and never replaces a backup", async () => {
    const old = JSON.stringify({ version: "90", document: { nodes: {} } }, null, 2);
    const current = JSON.stringify({ version: "91", document: { nodes: {} } });
    fs.writeFileSync(file, old);
    await files.open(file);
    files.acknowledge(file, true);
    await expect(files.save(file, current, file, undefined, () => "copy")).resolves.toBe("copy");
    await expect(files.save(file, current, file, undefined, () => "cancel")).rejects.toThrow(/upgrade cancelled/);
    expect(fs.readFileSync(file, "utf8")).toBe(old);
    expect(fs.existsSync(file + ".pre-v91.bak")).toBe(false);
    fs.writeFileSync(file + ".pre-v91.bak", "existing backup");
    const upgrade = jest.fn(() => "upgrade");
    await files.save(file, current, file, undefined, upgrade);
    expect(fs.readFileSync(file, "utf8")).toBe(current);
    expect(fs.readFileSync(file + ".pre-v91.bak", "utf8")).toBe("existing backup");
    expect(fs.readFileSync(file + ".pre-v91.1.bak", "utf8")).toBe(old);
    await files.save(file, current, file, undefined, upgrade);
    expect(upgrade).toHaveBeenCalledTimes(1);
});

test("repeated relative images cannot expand beyond the Open limit during Save As", async () => {
    fs.writeFileSync(join(folder, "local.png"), Buffer.alloc(2_900_000));
    const content = JSON.stringify({ document: { nodes: Array.from({ length: 18 }, () => ({ src: "local.png" })) } });
    const destination = join(folder, "copy");
    fs.mkdirSync(destination);
    await expect(files.save(join(destination, "entry.vde"), content, file)).rejects.toThrow(/64MB/);
    expect(fs.readdirSync(destination)).toEqual([]);
});

test("ordinary saves keep offline snapshots, while a pathless copy requires unlinking the file first", async () => {
    const copy = join(folder, "recovered.vde");
    const snapshot = JSON.stringify({ document: { nodes: {}, prefabs: [
        { nodes: [], source: { path: "missing/box.vde", digest: "a".repeat(64) } }
    ] } });
    await expect(files.save(file, snapshot, file)).resolves.toBe(true);
    expect(fs.readFileSync(file, "utf8")).toBe(snapshot);
    await files.chooseDestination(copy);
    await expect(files.save(copy, snapshot, null)).rejects.toThrow(/unlink/);
    expect(fs.existsSync(copy)).toBe(false);
    await expect(files.save(copy, edit, null)).resolves.toBe(true);
    expect(fs.readFileSync(copy, "utf8")).toBe(edit);
});
