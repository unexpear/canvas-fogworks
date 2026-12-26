/**
 * @module ProjectAssetCache.test
 * @description Editor asset hydration through reimport, path changes, undo, failed reads and project switches.
 */
import { readFileSync } from "fs";
import { resolve } from "path";
import { ProjectAssetCache } from "./ProjectAssetCache";
import { MeshAsset3D } from "../renderer/Scene3D";

const triangle = readFileSync(resolve(__dirname, "../core/tests/fixtures/triangle.gltf")).toString("base64");
const hdr = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"),
    Buffer.from([128, 64, 32, 129])]).toString("base64");
const model = { id: "model", kind: "mesh" as const, source: "a.gltf" };
const sky = { id: "sky", kind: "texture" as const, source: "sky.hdr" };

function setup() {
    const reader = {
        readProject3DFile: jest.fn(async (_path: string, _source: string) => triangle),
        readProject3DSidecar: jest.fn(),
        readProjectEnvironmentFile: jest.fn(async () => hdr)
    };
    const invalidate = jest.fn(), refresh = jest.fn(), cache = new ProjectAssetCache(invalidate);
    return { reader, cache, refresh, invalidate };
}

test("renames reuse decoded data, changing sources, undo and Save As invalidate stale data", async () => {
    const { reader, cache, refresh, invalidate } = setup();
    await cache.sync(reader, "project", [model, sky], refresh);
    const mesh = cache.meshes.get("model");
    expect(mesh).toBeDefined();
    expect(cache.environments.has("sky")).toBe(true);
    await cache.sync(reader, "project", [{ ...model, name: "renamed" }, sky], refresh);
    expect(reader.readProject3DFile).toHaveBeenCalledTimes(1);
    const moved = cache.sync(reader, "project", [{ ...model, source: "b.gltf" }], refresh);
    expect(invalidate.mock.calls).toEqual([["a.gltf"], ["sky"]]);
    expect(cache.meshes.size + cache.environments.size).toBe(0);
    await moved;
    expect(cache.meshes.get("model")).not.toBe(mesh);
    await cache.sync(reader, "project", [model, sky], refresh);
    await cache.sync(reader, "copy", [model, sky], refresh);
    expect(reader.readProject3DFile.mock.calls).toEqual([
        ["project", "a.gltf"], ["project", "b.gltf"], ["project", "a.gltf"], ["copy", "a.gltf"]
    ]);
    expect(reader.readProjectEnvironmentFile).toHaveBeenCalledTimes(3);
});

test.each(["reimport", "remove", "reopen"])("late read cannot undo a %s, even with identical IDs and paths", async action => {
    const { reader, cache, refresh } = setup();
    let finish!: (value: string) => void;
    reader.readProject3DFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const late = cache.sync(reader, "project", [model], refresh);
    if (action === "remove") await cache.sync(reader, "project", [], refresh);
    if (action === "reopen") { cache.clear(); await cache.sync(reader, "project", [model], refresh); }
    if (action === "reimport") cache.install("project", { kind: "mesh", ids: ["model"], source: "a.gltf", mesh: {} as MeshAsset3D });
    const current = cache.meshes.get("model");
    refresh.mockClear();
    finish(triangle);
    await late;
    expect(cache.meshes.get("model")).toBe(current);
    expect(refresh).not.toHaveBeenCalled();
});

test("a failed source reports every alias once until a successful manual reimport", async () => {
    const { reader, cache, refresh } = setup();
    reader.readProject3DFile.mockRejectedValue(new Error("Moved file"));
    const assets = [model, { ...model, id: "alias" }];
    await cache.sync(reader, "project", assets, refresh);
    await cache.sync(reader, "project", assets, refresh);
    expect(reader.readProject3DFile).toHaveBeenCalledTimes(1);
    expect([...cache.failures]).toEqual([["model", "Moved file"], ["alias", "Moved file"]]);
    cache.install("project", { kind: "mesh", source: "a.gltf", ids: ["model", "alias"], mesh: {} as MeshAsset3D });
    expect(cache.failures.size).toBe(0);
    expect(cache.meshes.size).toBe(2);
});

test("changed settings invalidate pending reads and undo rehydrates despite unchanged source paths", async () => {
    const { reader, cache, refresh, invalidate } = setup();
    let finish!: (value: string) => void;
    reader.readProject3DFile.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const initial = cache.sync(reader, "project", [model, sky], refresh);
    const adjusted = [{ ...model, importSettings: { unitScale: 3 } }, { ...sky, importSettings: { exposureEV: -1 } }];
    await cache.sync(reader, "project", adjusted, refresh);
    finish(triangle);
    await initial;
    expect(cache.meshes.get(model.id)!.instances[0].matrix[12]).toBe(3);
    expect(cache.environments.get(sky.id)!.rgb[0]).toBe(.5);
    expect(invalidate.mock.calls).toEqual([[model.source], [sky.id]]);
    const modelRead = cache.meshes.get(model.id)!;
    await cache.sync(reader, "project", [{ ...model, importSettings: { animations: true, unitScale: 3 } }, adjusted[1]], refresh);
    expect(cache.meshes.get(model.id)).toBe(modelRead);
    await cache.sync(reader, "project", [model, sky], refresh);
    expect(cache.meshes.get(model.id)!.instances[0].matrix[12]).toBe(1);
    expect(cache.environments.get(sky.id)!.rgb[0]).toBe(1);
    expect(reader.readProject3DFile).toHaveBeenCalledTimes(3);
    expect(reader.readProjectEnvironmentFile).toHaveBeenCalledTimes(3);
});
