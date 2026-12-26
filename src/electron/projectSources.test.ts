/**
 * @module projectSources.test
 * @description Native scene-link and asset monitor checks using confined, owned temporary project fixtures.
 */
import { createHash } from "node:crypto";
import { mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync, renameSync, unlinkSync, linkSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { projectSourceStamps, selectedProjectScene, readProjectScene, modelSidecar } = require("./projectSources");

let scratch: string, root: string, host: string, scene: string;
beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "fogworks-sources-"));
    root = join(scratch, "under");
    mkdirSync(root);
    mkdirSync(join(root, "models"));
    host = join(root, "host.vde");
    scene = join(root, "models", "asset.vde");
    writeFileSync(host, "{}");
    writeFileSync(scene, '{"name":"雪"}');
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

test("scene links return portable relative paths, a digest of the actual bytes and stable matching stamps", async () => {
    const source = await selectedProjectScene(host, scene);
    expect(source).toEqual("models/asset.vde");
    const { content, stamp, digest } = await readProjectScene(host, source);
    expect(content).toEqual('{"name":"雪"}');
    expect(digest).toEqual(createHash("sha256").update(content).digest("hex"));
    expect(await projectSourceStamps(root, [source])).toEqual([stamp]);
    const next = join(root, "models", "next.vde");
    writeFileSync(next, '{"name":"林"}');
    renameSync(next, scene);
    const changed = await readProjectScene(host, source);
    expect(changed.stamp).not.toEqual(stamp);
    expect(changed.digest).not.toEqual(digest);
    expect(await projectSourceStamps(root, [source])).toEqual([changed.stamp]);
});

test("rejects self-links, alias paths, other file types, escapes and files reached through an outside junction", async () => {
    linkSync(host, join(root, "alias.vde"));
    writeFileSync(join(scratch, "outside.vde"), "private");
    writeFileSync(join(root, "wrong.json"), "{}");
    symlinkSync(scratch, join(root, "junction"), process.platform === "win32" ? "junction" : "dir");
    await expect(selectedProjectScene(host, host)).rejects.toThrow(/itself/);
    await expect(selectedProjectScene(host, join(scratch, "outside.vde"))).rejects.toThrow(/relative/);
    for (const path of ["host.vde", "alias.vde", "wrong.json", scene, "../outside.vde", "models/../host.vde",
        "junction/outside.vde", "https://remote.invalid/file.vde", "C:/root.vde", "\\\\server\\host.vde", "nul\0.vde"]) {
        await expect(readProjectScene(host, path)).rejects.toThrow();
    }
    expect(await projectSourceStamps(root, ["../outside.vde", "junction/outside.vde", "wrong.json", "missing.hdr"]))
        .toEqual(Array(4).fill("unavailable"));
    await expect(projectSourceStamps(root, Array(129).fill("host.vde"))).rejects.toThrow(/128/);
});

test("model sidecar probes and reads decode the same relative URI and stay inside the approved root", async () => {
    const model = join(root, "models", "sample.glb");
    const bitmap = join(root, "base map.png");
    writeFileSync(model, "model");
    writeFileSync(bitmap, "image");
    const sidecars = ["../base%20map.png", "mesh.bin", "../../outside.bin"];
    // Windows can spell the temp folder with an 8.3 alias. The reader resolves it to the native path.
    expect(modelSidecar(root, model, sidecars[0])).toBe(realpathSync.native(bitmap));
    const probes = () => projectSourceStamps(root, sidecars, "models/sample.glb");
    const first = await probes();
    expect(first[0]).toMatch(/^[a-f0-9]{64}$/);
    expect(first.slice(1)).toEqual(["unavailable", "unavailable"]);
    writeFileSync(join(root, "models", "mesh.bin"), "vertices");
    unlinkSync(bitmap);
    const second = await probes();
    expect(second[0]).toBe("unavailable");
    expect(second[1]).toMatch(/^[a-f0-9]{64}$/);
    for (const bad of ["../../outside.bin", "%2e%2e/%2e%2e/escape.bin", "%2Fsecret", "file:///root", "C:/x", "\\\\srv\\a", "http://x"]) {
        expect(() => modelSidecar(root, model, bad)).toThrow();
    }
});

test("nonfiles and invalid UTF-8 cannot be read into a linked scene", async () => {
    mkdirSync(join(root, "directory.vde"));
    await expect(readProjectScene(host, "directory.vde")).rejects.toThrow(/regular file/);
    writeFileSync(scene, Buffer.from([255, 254, 253]));
    await expect(readProjectScene(host, "models/asset.vde")).rejects.toThrow();
});
