/**
 * @module AssetReimportTest
 * @description Real file replacements, sidecar discovery and races between the monitor and editor changes.
 */
import { mkdtempSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { SetAssets3DAction } from "../core/actions/SetAssets3DAction";
import { createEmptyDocument } from "../core/document/Document";
import { Asset3D } from "../core/document/Spatial3D";
import { AssetMonitor } from "./AssetReimport";
import { assetSidecars, loadTrackedAsset3D } from "./TrackedAsset3D";
import { ProjectAssetCache } from "./ProjectAssetCache";
import { prepareAssetReload } from "./ProjectAssetIndex";
const { projectSourceStamps, modelSidecar } = require("../electron/projectSources");

const triangle = JSON.parse(readFileSync(join(__dirname, "../core/tests/fixtures/triangle.gltf"), "utf8"));
const bin = Buffer.from(triangle.buffers[0].uri.split(",")[1], "base64");
const hdr = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"), Buffer.from([128, 64, 32, 129])]);
const model = { id: "model", kind: "mesh" as const, source: "tile.gltf" };
const alias = { ...model, id: "alias" };
const sky = { id: "sky", kind: "texture" as const, source: "sunset.hdr" };
const gltf = (uri = "mesh.bin") => JSON.stringify({ ...triangle, buffers: [{ byteLength: bin.length, uri }] });
let root: string;
const file = (name: string) => join(root, name);
const read = (name: string) => readFileSync(file(name)).toString("base64");

function replace(name: string, data: string | Buffer) {
    writeFileSync(file("replacement.tmp"), data);
    renameSync(file("replacement.tmp"), file(name));
}

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fogworks-reimport-"));
    writeFileSync(file(model.source), gltf());
    writeFileSync(file("mesh.bin"), bin);
    writeFileSync(file(sky.source), hdr);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

async function setup(assets: Asset3D[] = [model, alias, sky]) {
    const doc = createEmptyDocument();
    doc.assets3d = assets;
    const dispatcher = new ActionDispatcher(doc);
    const api = {
        project3DSource: jest.fn(), projectEnvironmentSource: jest.fn(),
        readProject3DFile: jest.fn(async (_path: string, source: string) => read(source)),
        readProject3DSidecar: jest.fn(async (_path: string, source: string, uri: string) =>
            readFileSync(modelSidecar(root, file(source), uri)).toString("base64")),
        readProjectEnvironmentFile: jest.fn(async (_path: string, source: string) => read(source)),
        projectSourceStamps: jest.fn((_path: string, sources: string[], source?: string): Promise<string[]> =>
            projectSourceStamps(root, sources, source))
    };
    const invalidate = jest.fn(), refresh = jest.fn(), cache = new ProjectAssetCache(invalidate);
    const monitor = new AssetMonitor();
    const options = { project: file("test.vde"), dispatcher, cache, generation: 1, playing: false,
        isCurrent: () => true, refresh };
    await cache.sync(api, options.project, assets, refresh);
    refresh.mockClear();
    const check = (explicit = false) => monitor.check(options, api, explicit);
    return { monitor, options, check, api, cache, invalidate, dispatcher, refresh };
}

test.each([model.source, "mesh.bin", sky.source])("an edit to %s after hydration and before the first poll is detected", async name => {
    const { cache, check, api } = await setup();
    const before = cache.meshes.get(model.id), skyBefore = cache.environments.get(sky.id);
    replace(name, readFileSync(file(name)));
    await check();
    if (name === sky.source) {
        expect(cache.environments.get(sky.id)).not.toBe(skyBefore);
        expect(api.readProject3DFile).toHaveBeenCalledTimes(1);
    } else {
        expect(cache.meshes.get(model.id)).not.toBe(before);
        expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(1);
    }
});

test("settings reject mid-import edits and still detect sidecar changes before the first poll", async () => {
    const { cache, api, check, dispatcher, options } = await setup();
    const plan = () => prepareAssetReload(dispatcher.getDocument(), model.id, api, options.project, undefined, { unitScale: 2 });
    api.readProject3DSidecar.mockImplementationOnce(async () => {
        const original = read("mesh.bin");
        replace("mesh.bin", bin);
        return original;
    });
    await expect(plan()).rejects.toThrow(/changed during import/);
    const { reload, assets } = await plan();
    dispatcher.dispatchAction(new SetAssets3DAction(dispatcher.getDocument(), assets!));
    cache.install(options.project, reload);
    const initial = cache.meshes.get(model.id);
    replace("mesh.bin", bin);
    await check();
    expect(cache.meshes.get(model.id)).not.toBe(initial);
    expect(cache.meshes.get(model.id)).toBe(cache.meshes.get(alias.id));
    expect(cache.meshes.get(model.id)?.instances[0].matrix[0]).toBe(2);
});

test("atomic sidecar and HDR replacements reload each source once for all aliases without edits", async () => {
    const { cache, api, check, dispatcher, invalidate, refresh } = await setup();
    const revision = dispatcher.getHistoryCheckpoint();
    const before = cache.meshes.get(model.id), skyBefore = cache.environments.get(sky.id);
    expect(assetSidecars(before)).toEqual(["mesh.bin"]);
    await check();
    await check();
    expect(api.readProject3DFile).toHaveBeenCalledTimes(1);
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    replace("mesh.bin", bin);
    replace(sky.source, hdr);
    await check();
    expect(cache.meshes.get(model.id)).not.toBe(before);
    expect(cache.meshes.get(model.id)).toBe(cache.meshes.get(alias.id));
    expect(cache.environments.get(sky.id)).not.toBe(skyBefore);
    expect(invalidate).toHaveBeenCalledWith(sky.id);
    expect(invalidate).toHaveBeenCalledWith(model.source);
    await check();
    expect(api.readProject3DFile).toHaveBeenCalledTimes(2);
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(2);
    expect(dispatcher.getHistoryCheckpoint()).toBe(revision);
});

test("new sidecars are monitored even when the first attempted import fails, obsolete ones are retired", async () => {
    const { cache, check, api } = await setup();
    const before = cache.meshes.get(model.id);
    await check();
    replace(model.source, gltf("second%20buffer.bin"));
    await check();
    expect([...cache.failures.keys()]).toEqual([model.id, alias.id]);
    expect(cache.meshes.get(model.id)).toBe(before);
    await check();
    await check();
    writeFileSync(file("second buffer.bin"), bin);
    await check();
    expect(cache.failures.size).toBe(0);
    expect(cache.meshes.get(model.id)).not.toBe(before);
    const count = api.readProject3DFile.mock.calls.length;
    unlinkSync(file("mesh.bin"));
    await check();
    expect(api.readProject3DFile).toHaveBeenCalledTimes(count);
    unlinkSync(file(model.source));
    await check();
    expect(cache.failures.size).toBe(2);
    replace(model.source, JSON.stringify(triangle));
    await check();
    expect(cache.failures.size).toBe(0);
});

test("a missing sidecar on project open recovers without touching the model", async () => {
    unlinkSync(file("mesh.bin"));
    const { cache, check } = await setup();
    await check();
    expect(cache.failures.size).toBe(2);
    writeFileSync(file("mesh.bin"), bin);
    await check();
    expect(cache.failures.size).toBe(0);
    expect(cache.meshes.size).toBe(2);
});

test("corrupt stable files preserve decoded data, get one bounded retry and can be checked on demand", async () => {
    const { cache, check, api, options } = await setup();
    const before = cache.environments.get(sky.id);
    await check();
    replace(sky.source, "truncated");
    options.playing = true;
    await check();
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(1);
    options.playing = false;
    for (let i = 0; i < 5; i++) await check();
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(3);
    expect(cache.environments.get(sky.id)).toBe(before);
    expect(cache.failures.has(sky.id)).toBe(true);
    await check(true);
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(4);
    replace(sky.source, hdr);
    await check();
    expect(cache.failures.size).toBe(0);
});

test.each(["edit", "manual", "project", "replacement", "sidecar"])("an intervening %s discards the in-flight result", async action => {
    const { cache, check, api, monitor, options, dispatcher, refresh } = await setup([model]);
    const before = cache.meshes.get(model.id)!;
    await check();
    replace(model.source, gltf());
    api.readProject3DFile.mockImplementationOnce(async () => {
        if (action === "manual") monitor.beginManual()();
        if (action === "project") options.isCurrent = () => false;
        if (action === "replacement") cache.install(options.project, { kind: "mesh", ids: [model.id], source: model.source, mesh: before });
        if (action === "edit") dispatcher.dispatchAction(new SetAssets3DAction(dispatcher.getDocument(), [{ ...model, name: "Edited" }]));
        if (action === "sidecar") replace("mesh.bin", bin);
        return read(model.source);
    });
    await check();
    expect(api.readProject3DFile).toHaveBeenCalledTimes(2);
    expect(refresh).not.toHaveBeenCalled();
    expect(cache.meshes.get(model.id)).toBe(before);
    if (action === "sidecar") {
        await check();
        expect(cache.meshes.get(model.id)).not.toBe(before);
    }
});

test("fresh imports retain only external dependencies actually read by the decoder", async () => {
    const map = { ...triangle, images: [{ uri: "base%20map.png" }, { uri: "unused.png" }], textures: [{ source: 0 }],
        materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }] };
    const loaded = await loadTrackedAsset3D({
        read3DFile: async () => Buffer.from(JSON.stringify(map)).toString("base64"),
        read3DSidecar: async () => "AA=="
    }, root, file(model.source));
    expect(assetSidecars(loaded.mesh)).toEqual(["base%20map.png"]);
});

test("automatic changes honor source settings, refresh all aliases once and do not cause a second decode", async () => {
    const models = [model, alias].map(record => ({ ...record, importSettings: { unitScale: 5 } }));
    const env = { ...sky, importSettings: { exposureEV: 2 } };
    const assets = [...models, env];
    const { cache, check, api, options, refresh } = await setup(assets);
    const first = cache.meshes.get(model.id);
    await check();
    replace("mesh.bin", bin);
    replace(sky.source, hdr);
    await check();
    const next = cache.meshes.get(model.id)!;
    expect(next).not.toBe(first);
    expect(cache.meshes.get(alias.id)).toBe(next);
    expect(next.instances[0].matrix.slice(12, 15)).toEqual([5, 10, 15]);
    expect(cache.environments.get(sky.id)!.rgb[0]).toBe(4);
    await cache.sync(api, options.project, assets, refresh);
    await check();
    expect(cache.meshes.get(model.id)).toBe(next);
    expect(api.readProject3DFile).toHaveBeenCalledTimes(2);
    expect(api.readProjectEnvironmentFile).toHaveBeenCalledTimes(2);
});
