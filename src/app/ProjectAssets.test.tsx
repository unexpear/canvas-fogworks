/**
 * @jest-environment jsdom
 * @module ProjectAssetsTest
 * @description Asset browser filtering, navigation, history and safe project-bound file operations.
 */
import React, { act } from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TextDecoder } from "node:util";
import { createRoot, Root } from "react-dom/client";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { SetAssets3DAction } from "../core/actions/SetAssets3DAction";
import { createEmptyDocument } from "../core/document/Document";
import { IDENTITY_TRANSFORM_3D } from "../core/document/Spatial3D";
import { animatedTriangle } from "../core/examples/AnimatedTriangle";
import { parseGltf } from "../core/import/Gltf";
import { readGltfMotion } from "../core/import/GltfMotion";
import { ElectronAPI } from "./ElectronAPI";
import { useAssetReimport } from "./AssetReimport";
import { ProjectAssetCache } from "./ProjectAssetCache";
import { ProjectAssets, ProjectAssetsProps } from "./ProjectAssets";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
if (!globalThis.TextDecoder) Object.assign(globalThis, { TextDecoder });
const hdr = Buffer.concat([Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1 +X 1\n"),
    Buffer.from([128, 64, 32, 129])]).toString("base64");

describe("project assets", () => {
    let host: HTMLDivElement;
    let root: Root;
    let props: ProjectAssetsProps;
    let dispatcher: ActionDispatcher;
    let current: boolean;
    let project: string;

    const render = () => act(async () => root.render(<ProjectAssets {...props} />));

    function button(label: string) {
        const found = [...host.querySelectorAll("button")].find(item =>
            item.textContent === label || item.querySelector("strong")?.textContent === label);
        if (!found) throw new Error(`Missing button ${label}`);
        return found;
    }

    async function click(label: string) {
        await act(async () => button(label).click());
    }

    async function change(label: string, value: string) {
        const field = host.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`)!;
        await act(async () => {
            if (field instanceof HTMLSelectElement) {
                field.value = value;
                field.dispatchEvent(new Event("change", { bubbles: true }));
            } else {
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
                field.dispatchEvent(new Event("input", { bubbles: true }));
            }
        });
    }

    beforeEach(async () => {
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        project = "/art/game.vde";
        current = true;
        const doc = createEmptyDocument();
        doc.assets3d = [
            { id: "mesh", kind: "mesh", name: "Castle", source: "castle.glb" },
            { id: "env", kind: "texture", name: "Sunset", source: "missing.hdr" },
            { id: "extra", kind: "mesh", name: "Cart", source: "cart.glb" }
        ];
        const base = { children: [], geometry: { x: 0, y: 0, width: 2, height: 2 }, style: { fill: "none", opacity: 1 }, layout: {} };
        doc.nodes.set("keep", { ...base, id: "keep", name: "West tower", type: "core.rectangle",
            spatial3d: { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "mesh" },
                environment: { textureAssetId: "env", rotationDegrees: 0, intensity: 1 } } });
        doc.nodes.set("banner", { ...base, id: "banner", name: "Flag", type: "core.image", src: "data:image/png;base64,AA==" });
        doc.rootNodeUuids.push("keep", "banner");
        dispatcher = new ActionDispatcher(doc);
        props = {
            dispatcher, getProjectPath: () => project, isProjectCurrent: () => current,
            failures: new Map([["env", "Could not find the HDR."]]), loaded: new Set(["mesh"]),
            onSelect: jest.fn(), onChanged: jest.fn(), onReloaded: jest.fn(), onReloadFailed: jest.fn(),
            onPlaceImage: jest.fn(), onPlaceMesh: jest.fn()
        };
        window.electronAPI = {
            pickFolder: async () => "/art/skies",
            readEnvironmentFolder: async () => [{ path: "/art/skies/dusk.hdr", relative: "dusk.hdr", name: "dusk.hdr", bytes: 80 }],
            projectEnvironmentSource: jest.fn().mockResolvedValue("skies/dusk.hdr"),
            readProjectEnvironmentFile: jest.fn().mockResolvedValue(hdr)
        } as unknown as ElectronAPI;
        await render();
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        delete window.electronAPI;
    });

    it("checks automatically after Play, project switches and busy sessions, and supports a manual check while paused", async () => {
        const cache = new ProjectAssetCache(jest.fn());
        const api = window.electronAPI!;
        let stamp = "initial", generation = 1, playing = false;
        api.projectSourceStamps = jest.fn(async (_path, sources) => sources.map(() => stamp));
        const hydrate = () => cache.sync(api, project, [dispatcher.getDocument().assets3d![1]], jest.fn());
        const reads = api.readProjectEnvironmentFile;
        function Watch() {
            const reimport = useAssetReimport({ dispatcher, project, generation, playing, cache, refresh: jest.fn(),
                isCurrent: () => current && !playing });
            return <ProjectAssets {...props} reimport={reimport} />;
        }
        const show = () => act(async () => root.render(<Watch />));
        const tick = () => act(async () => { await jest.advanceTimersByTimeAsync(2100); });
        jest.useFakeTimers();
        try {
            await hydrate();
            await show();
            expect(reads).toHaveBeenCalledTimes(1);
            const toggle = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
            expect(toggle.checked).toBe(true);
            await act(async () => toggle.click());
            stamp = "changed";
            await tick();
            expect(reads).toHaveBeenCalledTimes(1);
            await click("Check now");
            expect(reads).toHaveBeenCalledTimes(2);
            expect(host.textContent).toContain("Reimported 1 source");
            await act(async () => toggle.click());
            playing = true;
            await show();
            stamp = "during play";
            await tick();
            expect(reads).toHaveBeenCalledTimes(2);
            playing = false;
            await show();
            expect(reads).toHaveBeenCalledTimes(3);
            current = false;
            stamp = "during save";
            await tick();
            expect(reads).toHaveBeenCalledTimes(3);
            current = true;
            await tick();
            expect(reads).toHaveBeenCalledTimes(4);
            generation++;
            project = "/other/new.vde";
            await hydrate();
            await show();
            expect(host.textContent).not.toContain("Reimported 1 source");
            stamp = "new project";
            await tick();
            expect(reads).toHaveBeenCalledTimes(6);
            expect(reads).toHaveBeenLastCalledWith(project, "missing.hdr");
        } finally {
            await render();
            jest.useRealTimers();
        }
    });

    it("filters by owner, kind and missing source, selects users and places existing models and images", async () => {
        expect(host.textContent).toContain("4 of 4 assets");
        await change("Asset status", "missing");
        expect(host.textContent).toContain("1 of 4 assets");
        await click("Sunset");
        expect(host.textContent).toContain("Could not find the HDR.");
        await click("West tower");
        expect(props.onSelect).toHaveBeenCalledWith("keep");
        await change("Asset status", "used");
        await change("Search project assets", " WEST ");
        expect(host.textContent).toContain("2 of 4 assets");
        await change("Asset type", "mesh");
        expect(host.textContent).toContain("1 of 4 assets");
        await click("Castle");
        await click("Place model");
        expect(props.onPlaceMesh).toHaveBeenCalledWith("mesh");
        await change("Search project assets", "");
        await change("Asset type", "image");
        await click("Flag");
        await click("Place image");
        expect(props.onPlaceImage).toHaveBeenCalledWith("data:image/png;base64,AA==", "Flag");
    });

    it("renames and removes only reviewed unused records with separate undo steps", async () => {
        await click("Castle");
        await click("Rename");
        await change("Asset name", " Fortress ");
        await click("Save name");
        expect(dispatcher.getDocument().assets3d?.[0]).toEqual({ id: "mesh", kind: "mesh", name: "Fortress", source: "castle.glb" });
        await click("Review all unused (1)");
        await click("Cancel");
        expect(dispatcher.getDocument().assets3d).toHaveLength(3);
        await click("Review all unused (1)");
        await click("Remove unused");
        expect(dispatcher.getDocument().assets3d?.map(record => record.id)).toEqual(["mesh", "env"]);
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d).toHaveLength(3);
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d?.[0].name).toBe("Castle");
    });

    it("checks HDR settings, applies decoded data once and resets through undoable changes", async () => {
        await click("Sunset");
        await click("Import settings");
        expect(button("Apply & reimport").disabled).toBe(true);
        await change("HDR exposure (EV)", "17");
        expect(button("Apply & reimport").disabled).toBe(true);
        expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/exposure/);
        await change("HDR exposure (EV)", "2");
        await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Flip HDR horizontally"]')!.click());
        await click("Apply & reimport");
        const saved = { exposureEV: 2, flipHorizontal: true };
        expect(dispatcher.getDocument().assets3d![1].importSettings).toEqual(saved);
        expect(host.textContent).toContain("+2 EV · Mirrored");
        expect(props.onReloaded).toHaveBeenCalledWith(expect.objectContaining({
            importSettings: saved, image: { width: 1, height: 1, rgb: new Float32Array([4, 2, 1]) }
        }));
        await click("Import settings");
        await click("Reset to defaults");
        expect(dispatcher.getDocument().assets3d![1].importSettings).toEqual(saved);
        await click("Apply & reimport");
        expect(dispatcher.getDocument().assets3d![1]).not.toHaveProperty("importSettings");
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d![1].importSettings).toEqual(saved);
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d![1]).not.toHaveProperty("importSettings");
    });

    it("sets model units, axes and clip import for all records together", async () => {
        const doc = dispatcher.getDocument();
        const mesh = { ...doc.assets3d![0], source: "castle.gltf" };
        dispatcher.dispatchAction(new SetAssets3DAction(doc, [mesh, { ...mesh, id: "castle-alias", name: "Other" }, doc.assets3d![1]]));
        const data = readFileSync(join(__dirname, "../core/tests/fixtures/triangle.gltf"));
        window.electronAPI!.readProject3DFile = jest.fn().mockResolvedValue(data.toString("base64"));
        await render();
        await click("Castle");
        await click("Import settings");
        expect(host.textContent).toContain("2 records");
        await change("Model unit scale", "0.01");
        await change("Source up axis", "Z");
        await act(async () => host.querySelector<HTMLInputElement>('[aria-label="Import animations"]')!.click());
        await click("Apply & reimport");
        const settings = { unitScale: 0.01, upAxis: "Z", animations: false };
        expect(dispatcher.getDocument().assets3d!.map(a => a.importSettings)).toEqual([settings, settings, undefined]);
        expect(window.electronAPI!.readProject3DFile).toHaveBeenCalledTimes(1);
        expect(props.onReloaded).toHaveBeenCalledWith(expect.objectContaining({
            ids: ["mesh", "castle-alias"], importSettings: settings
        }));
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d!.every(a => !a.importSettings)).toBe(true);
    });

    it("uses named rig joints, previews effective budgets, and applies per-level overrides to all aliases with undo", async () => {
        const doc = dispatcher.getDocument();
        const model = { ...doc.assets3d![0], source: "castle.gltf" };
        dispatcher.dispatchAction(new SetAssets3DAction(doc, [model, { ...model, id: "alias" }]));
        const { json, buffer } = animatedTriangle();
        Object.assign(json.nodes![1], { name: "Hips", children: [2,3] });
        json.nodes!.push({ name: "Hand" }, { name: "Foot" });
        json.skins![0].joints = [1,2,3];
        const joints = json.meshes![0].primitives[0].attributes.JOINTS_0;
        const offset = json.bufferViews![json.accessors![joints].bufferView!].byteOffset!;
        new Uint16Array(buffer.buffer, offset, 12).set([0,0,0,0, 1,0,0,0, 2,0,0,0]);
        json.buffers![0].uri = "rig.bin";
        const instances = parseGltf(json, buffer).instances;
        const motion = readGltfMotion(json, buffer, instances)!;
        props.meshes = new Map([["mesh", { instances, motion }]]);
        window.electronAPI!.readProject3DFile = jest.fn().mockResolvedValue(Buffer.from(JSON.stringify(json)).toString("base64"));
        window.electronAPI!.readProject3DSidecar = jest.fn().mockResolvedValue(Buffer.from(buffer).toString("base64"));
        await render();
        await click("Castle");
        await click("Import settings");
        await change("Skeletal LODs", "2");
        expect(host.querySelector<HTMLOptionElement>('[aria-label="Skeletal LOD 1 bone mode"] option[value="collapse"]')!.disabled).toBe(true);
        expect(host.querySelector('[aria-label="Skeletal LOD 1 bone"]')!.textContent).toContain("Hand · #2");
        await change("Skeletal LOD 1 bone", "3");
        await change("Skeletal LOD 1 bone mode", "collapse");
        expect(host.textContent).toContain("3 → 2 joints");
        expect(host.textContent).toContain("Weights → Hips · #1");
        await change("Skeletal LOD 2 joints", "1");
        await change("Skeletal LOD 2 bone", "2");
        await change("Skeletal LOD 2 bone mode", "keep");
        expect(host.textContent).toContain("Target exceeded");
        await change("Skeletal LOD 2 bone mode", "auto");
        expect(host.textContent).not.toContain("Target exceeded");
        await change("Skeletal LOD 2 bone mode", "keep");
        await click("Apply & reimport");
        const recipe = { skeletalLods: [
            { joints: 16, pixels: 160, bones: [{ joint: 3, name: "Foot", mode: "collapse" }] },
            { joints: 1, pixels: 64, bones: [{ joint: 2, name: "Hand", mode: "keep" }] }
        ] };
        expect(dispatcher.getDocument().assets3d!.map(r => r.importSettings)).toEqual([recipe, recipe]);
        expect(props.onReloaded).toHaveBeenCalledWith(expect.objectContaining({ ids: ["mesh", "alias"], importSettings: recipe }));
        expect(host.textContent).toContain("2 bone overrides");
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d!.every(a => !a.importSettings)).toBe(true);
        dispatcher.redo();
        motion.nodes[2].name = "Elbow";
        await render();
        await click("Import settings");
        expect(host.textContent).toContain("Ignored missing or renamed joints");
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Skeletal LOD 2 remove Hand · #2"]')!.click());
        expect(host.textContent).not.toContain("Ignored missing or renamed joints");
        await click("Cancel");
        expect(dispatcher.getDocument().assets3d![0].importSettings).toEqual(recipe);
    });

    it("validates, persists, overrides and restores model LODs independently of import units", async () => {
        const doc = dispatcher.getDocument();
        const model = { ...doc.assets3d![0], source: "castle.gltf", importSettings: { unitScale: 2 } };
        dispatcher.dispatchAction(new SetAssets3DAction(doc, [model, { ...model, id: "copy" }, doc.assets3d![2]]));
        const data = readFileSync(join(__dirname, "../core/tests/fixtures/triangle.gltf"));
        window.electronAPI!.readProject3DFile = jest.fn().mockResolvedValue(data.toString("base64"));
        await render();
        await click("Castle");
        await click("Import settings");
        expect(button("Apply & reimport").disabled).toBe(true);
        await change("Near mesh", "100");
        await change("Mesh LODs", "custom");
        await change("Model LOD 2 pixels", "165");
        expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/smaller diameter/);
        expect(button("Apply & reimport").disabled).toBe(true);
        await change("Model LOD levels", "1");
        await change("Model LOD 1 triangles (%)", "65");
        await change("Model LOD 1 pixels", "105");
        await change("Model LOD 1 error", "0.015");
        await click("Apply & reimport");
        const custom = { unitScale: 2, meshRatio: 100, lodLevels: [{ ratio: 65, error: 0.015, pixels: 105 }] };
        const settings = () => dispatcher.getDocument().assets3d!.map(a => a.importSettings);
        expect(settings()).toEqual([custom, custom, undefined]);
        expect(host.textContent).toContain("Near 100% · LOD 65% at 105px");
        await click("Import settings");
        expect(host.querySelector<HTMLInputElement>('[aria-label="Model LOD 1 pixels"]')!.value).toBe("105");
        await change("Mesh LODs", "off");
        await change("Near mesh", "");
        await click("Apply & reimport");
        expect(settings()[0]).toEqual({ unitScale: 2, lodLevels: false });
        expect(host.textContent).toContain("LOD generation off");
        await click("Import settings");
        await change("Mesh LODs", "inherit");
        await click("Apply & reimport");
        expect(settings()[0]).toEqual({ unitScale: 2 });
        dispatcher.undo();
        dispatcher.undo();
        expect(settings()).toEqual([custom, custom, undefined]);
        dispatcher.redo();
        expect(settings()[0]).toEqual({ unitScale: 2, lodLevels: false });
    });

    it("ignores failed settings previews and late candidate reads after switching projects", async () => {
        let finish!: (value: string) => void;
        window.electronAPI!.readProjectEnvironmentFile = jest.fn().mockRejectedValueOnce(new Error("No source"))
            .mockImplementationOnce(() => new Promise<string>(resolve => { finish = resolve; }));
        await click("Sunset");
        await click("Import settings");
        await change("HDR exposure (EV)", "-1");
        await click("Apply & reimport");
        expect(host.textContent).toContain("No source");
        expect(props.onReloadFailed).not.toHaveBeenCalled();
        await click("Apply & reimport");
        current = false;
        await act(async () => finish(hdr));
        expect(props.onReloaded).not.toHaveBeenCalled();
        expect(dispatcher.canUndo()).toBe(false);
        expect(dispatcher.getDocument().assets3d![1]).not.toHaveProperty("importSettings");
    });

    it("cancels relink safely and reloads the verified replacement without a second undo step", async () => {
        await click("Sunset");
        await click("Relink…");
        await change("Replacement source", "/art/skies/dusk.hdr");
        await click("Cancel");
        expect(window.electronAPI!.projectEnvironmentSource).not.toHaveBeenCalled();
        await click("Relink…");
        await change("Replacement source", "/art/skies/dusk.hdr");
        await click("Use file");
        expect(window.electronAPI!.projectEnvironmentSource).toHaveBeenCalledWith(project, "/art/skies/dusk.hdr");
        expect(dispatcher.getDocument().assets3d?.[1]).toMatchObject({ id: "env", source: "skies/dusk.hdr" });
        expect(props.onReloaded).toHaveBeenCalledWith(expect.objectContaining({ ids: ["env"], source: "skies/dusk.hdr" }));
        await click("Reload");
        expect(props.onReloaded).toHaveBeenCalledTimes(2);
        dispatcher.undo();
        expect(dispatcher.getDocument().assets3d?.[1].source).toBe("missing.hdr");
        dispatcher.redo();
        expect(dispatcher.getDocument().assets3d?.[1].source).toBe("skies/dusk.hdr");
    });

    it("keeps the current binding and decoded cache on errors and marks only failed reads of the current source", async () => {
        props.failures = new Map();
        props.loaded = new Set(["env"]);
        const read = jest.fn().mockRejectedValue(new Error("Damaged HDR."));
        window.electronAPI!.readProjectEnvironmentFile = read;
        await render();
        await click("Sunset");
        await click("Relink…");
        await change("Replacement source", "/art/skies/dusk.hdr");
        await click("Use file");
        expect(props.onReloadFailed).not.toHaveBeenCalled();
        expect(host.textContent).toContain("Damaged HDR.");
        await click("Cancel");
        await click("Reload");
        expect(props.onReloadFailed).toHaveBeenCalledWith(["env"], "Damaged HDR.");
        expect(props.onReloaded).not.toHaveBeenCalled();
        expect(dispatcher.getDocument().assets3d?.[1].source).toBe("missing.hdr");
        expect(dispatcher.canUndo()).toBe(false);
        props.failures = new Map([["env", "Damaged HDR."]]);
        await render();
        await change("Asset status", "missing");
        expect(host.textContent).toContain("Failed · cached");
    });

    it("pages the full project list, resets on filtering and drops obsolete cleanup reviews", async () => {
        const doc = dispatcher.getDocument();
        const extras = Array.from({ length: 40 }, (_, index) => ({
            kind: "mesh" as const, id: `copy-${index}`, source: `path/${index}.glb`
        }));
        dispatcher.dispatchAction(new SetAssets3DAction(doc, [...doc.assets3d!, ...extras]));
        await render();
        await click("Next");
        expect(host.textContent).toContain("Page 2 of 2");
        expect(host.textContent).toContain("path/39.glb");
        await change("Search project assets", "Castle");
        expect(host.textContent).toContain("1 of 44 assets");
        await click("Review all unused (41)");
        expect(host.textContent).toContain("Remove these unused records");
        dispatcher.undo();
        await render();
        expect(host.textContent).not.toContain("Remove these unused records");
        expect(host.textContent).toContain("1 of 4 assets");
    });

    it.each(["project switched", "project moved", "document edited"])("discards a late read after %s", async reason => {
        let resolve!: (value: string) => void;
        window.electronAPI!.readProjectEnvironmentFile = () => new Promise<string>(done => { resolve = done; });
        await click("Sunset");
        await click("Relink…");
        await change("Replacement source", "/art/skies/dusk.hdr");
        await click("Use file");
        if (reason === "project switched") current = false;
        if (reason === "project moved") project = "/other.vde";
        if (reason === "document edited") {
            const doc = dispatcher.getDocument();
            dispatcher.dispatchAction(new SetAssets3DAction(doc, doc.assets3d!.slice(0, 2)));
        }
        await act(async () => resolve(hdr));
        expect(props.onReloaded).not.toHaveBeenCalled();
        expect(dispatcher.getDocument().assets3d?.[1].source).toBe("missing.hdr");
        expect(host.textContent).toContain("Project changed");
    });
});
