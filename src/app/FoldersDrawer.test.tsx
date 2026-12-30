/**
 * @jest-environment jsdom
 * @module FoldersDrawer.test
 * @description SHELL-001 DOM coverage for the extracted folders drawer.
 */

import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { createEmptyDocument } from "../core/document/Document";
import { Keyframe } from "../core/document/Timeline";
import { SourceRect } from "../core/document/Node";
import { SvgNodeSpec } from "../core/import/SvgNodes";
import { Palette } from "../core/paint/Palette";
import { ElectronAPI } from "./ElectronAPI";
import { FoldersDrawer, SEQUENCE_IMPORT_MAX } from "./FoldersDrawer";
import { PRESET_STORAGE } from "./ExportPresetPanel";
import { BUILTIN_PRESETS } from "../core/export/ExportPresets";

jest.mock("../renderer/ImageCache", () => ({
    naturalSize: (href: string) => href === "sheet:hero" ? { width: 64, height: 32 } : null,
    imageSizeAsync: async () => null,
    surfaceUrl: () => "data:image/png;base64,surface"
}));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const ATLAS = `<TextureAtlas imagePath="hero.png">
  <SubTexture name="idle" x="1" y="2" width="16" height="16"/>
</TextureAtlas>`;
const PALETTE_FILE = JSON.stringify({
    width: 1, height: 1, comment: "test ramp",
    colors: [{ index: 0, color: "(1, 0, 0, 1)" }]
});

function setValue(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
    const proto = input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

function buttonNamed(host: HTMLElement, label: string): HTMLButtonElement {
    const found = [...host.querySelectorAll("button")].find(item => item.textContent === label);
    if (!found) throw new Error(`Missing button ${label}`);
    return found as HTMLButtonElement;
}

/** Folder reads resolve on later turns; flush them before asserting the note they set. */
async function click(el: HTMLElement) {
    await act(async () => {
        el.click();
        await new Promise(resolve => setTimeout(resolve, 0));
    });
}

describe("SHELL-001 extracted folders drawer", () => {
    let host: HTMLDivElement;
    let root: Root;
    const tracks: Keyframe[][] = [];
    const regions: SourceRect[] = [];
    const svgs: SvgNodeSpec[][] = [];
    const colours: string[] = [];
    const palettes: Palette[] = [];
    const placed: { src: string; name: string }[] = [];
    const sequences: { name: string; first: string; frames: number }[] = [];

    const base = {
        getProjectPath: () => null as string | null,
        onPlaceImage: (src: string, name: string) => placed.push({ src, name }),
        getDocument: () => createEmptyDocument(),
        selectedImage: null as { id: string; src: string } | null,
        onImportTrack: (track: Keyframe[]) => tracks.push(track),
        onImportSequence: (name: string, first: string, track: Keyframe[]) =>
            sequences.push({ name, first, frames: track.length }),
        onImportAseprite: () => undefined,
        onImport3D: async () => undefined,
        onImportEnvironment3D: async () => undefined,
        onSetRegion: (rect: SourceRect) => regions.push(rect),
        onImportSvg: (specs: SvgNodeSpec[]) => svgs.push(specs),
        editContentFont: () => undefined,
        onImportTiles: () => undefined,
        paintColour: "#000000",
        onPickColour: (hex: string) => colours.push(hex),
        selectedRasterId: null as string | null,
        onQuantize: (palette: Palette) => palettes.push(palette)
    };

    function install(api: Partial<ElectronAPI> | null) {
        if (api) window.electronAPI = api as ElectronAPI;
        else delete window.electronAPI;
    }

    async function render(props: Partial<typeof base> = {}, api: Partial<ElectronAPI> | null = {}) {
        install(api);
        await act(async () => root.render(<FoldersDrawer {...base} {...props} />));
    }

    beforeEach(() => {
        // jsdom throws from getContext; the drawer treats a missing context as "nothing to draw".
        HTMLCanvasElement.prototype.getContext = (() => null) as typeof HTMLCanvasElement.prototype.getContext;
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
        tracks.length = 0;
        regions.length = 0;
        svgs.length = 0;
        colours.length = 0;
        palettes.length = 0;
        placed.length = 0;
        sequences.length = 0;
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
        delete window.electronAPI;
        localStorage.removeItem(PRESET_STORAGE);
    });

    it("says when the desktop bridge is absent and otherwise switches workflow tabs", async () => {
        await render({}, null);
        expect(host.textContent).toContain("Folder access needs the desktop app.");
        expect(host.querySelector("button")).toBeNull();

        await render();
        expect(host.textContent).toContain("Choose a folder");
        await click(buttonNamed(host, "Import"));
        expect(host.textContent).toContain("Select an image node to slice a sheet into it.");
        await click(buttonNamed(host, "Export"));
        expect(host.textContent).toContain("Preview the SVG");
        await click(buttonNamed(host, "Assets"));
        expect(host.textContent).toContain("Choose an asset folder");
    });

    it("announces successful exports, clears a cancelled attempt and reports failures without success text", async () => {
        const doc = createEmptyDocument();
        doc.assets3d = [{ id: "unused", kind: "mesh", source: "removed.glb" }];
        const pickFolder = jest.fn().mockResolvedValueOnce("out").mockResolvedValueOnce(null).mockResolvedValue("out");
        const exportGame = jest.fn().mockResolvedValueOnce("out/game.html").mockRejectedValue(new Error("game.html already exists"));
        const exportGame3D = jest.fn().mockRejectedValueOnce(new Error("missing model")).mockResolvedValue("out/game-3d.html");
        await render({ getDocument: () => doc }, { pickFolder, exportGame, exportGame3D });
        await click(buttonNamed(host, "Export"));
        const twoD = host.querySelector<HTMLButtonElement>("[data-export-game]")!;
        const threeD = host.querySelector<HTMLButtonElement>("[data-export-game-3d]")!;
        await click(twoD);
        expect(host.querySelector('[role="status"]')?.textContent).toBe("Wrote out/game.html");
        await click(twoD);
        expect(exportGame).toHaveBeenCalledTimes(1);
        expect(host.querySelector('[role="status"],[role="alert"]')).toBeNull();
        await click(twoD);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("game.html already exists");
        expect(host.textContent).not.toContain("Wrote");
        await click(threeD);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("missing model");
        expect(host.textContent).not.toContain("Wrote");
        await click(threeD);
        expect(host.querySelector('[role="alert"]')).toBeNull();
        expect(host.querySelector('[role="status"]')?.textContent).toContain("Wrote out/game-3d.html · Skipped 1 unused");
    });

    it("leaves model collision off by default and can import the same model with a fitted shape", async () => {
        const decoder = globalThis.TextDecoder;
        globalThis.TextDecoder = require("node:util").TextDecoder;
        try {
            const onImport3D = jest.fn().mockResolvedValue(undefined);
            const data = require("node:fs").readFileSync(require("node:path")
                .resolve(__dirname, "../core/tests/fixtures/triangle.gltf"));
            await render({ onImport3D }, {
                pickFolder: async () => "models",
                read3DFolder: async () => [{ path: "model", name: "triangle.gltf", relative: "triangle.gltf", bytes: data.length }],
                read3DFile: async () => data.toString("base64")
            });
            await click(buttonNamed(host, "Import"));
            await click(buttonNamed(host, "Find glTF/GLB models…"));
            const list = host.querySelector<HTMLSelectElement>("[data-model-3d-list]")!;
            const importModel = () => act(async () => {
                list.value = "model";
                list.dispatchEvent(new Event("change", { bubbles: true }));
                await new Promise(resolve => setTimeout(resolve, 0));
            });
            expect(control<HTMLSelectElement>("Generate collision").value).toBe("");
            await importModel();
            expect(onImport3D).toHaveBeenCalledWith("model", "triangle", expect.any(Object), undefined);
            expect(list.value).toBe("");
            await choose("Generate collision", "sphere");
            await importModel();
            expect(onImport3D).toHaveBeenLastCalledWith("model", "triangle", expect.any(Object), "sphere");
            expect(host.textContent).toContain("Fitted sphere collider");
            await choose("Generate collision", "convex");
            expect(host.textContent).toContain("One hull spans gaps");
            await importModel();
            expect(onImport3D).toHaveBeenLastCalledWith("model", "triangle", expect.any(Object), "convex");
            expect(host.textContent).toContain("Fitted convex hull");
            await choose("Generate collision", "compound");
            expect(host.textContent).toContain("Uses up to 8 hulls");
            await importModel();
            expect(onImport3D).toHaveBeenLastCalledWith("model", "triangle", expect.any(Object), "compound");
            expect(host.textContent).toContain("Fitted compound collider");
        } finally { globalThis.TextDecoder = decoder; }
    });

    it("reports game build cache reuse and allows a clean 2D or 3D export", async () => {
        const pickFolder = jest.fn().mockResolvedValue("out");
        const exportGame = jest.fn().mockResolvedValue({ path: "out/game.html", cache: "Build cache · 1 reused, 0 built" });
        const exportGame3D = jest.fn().mockResolvedValue({ path: "out/game-3d.html", cache: "Build cache disabled" });
        await render({}, { pickFolder, exportGame, exportGame3D });
        await click(buttonNamed(host, "Export"));
        const control = [...host.querySelectorAll("label")].find(l => l.textContent?.includes("Use game build cache"))!.querySelector("input")!;
        expect(control.checked).toBe(true);
        await click(host.querySelector<HTMLButtonElement>("[data-export-game]")!);
        expect(exportGame.mock.calls[0][3]).toEqual({ cache: true });
        expect(host.querySelector('[role="status"]')?.textContent).toContain("1 reused, 0 built");
        await click(control);
        await click(host.querySelector<HTMLButtonElement>("[data-export-game-3d]")!);
        expect(exportGame3D.mock.calls[0][4]).toEqual({ cache: false });
        expect(host.querySelector('[role="status"]')?.textContent).toContain("Build cache disabled");
    });

    function control<T extends HTMLElement>(label: string) {
        return host.querySelector<T>('[aria-label="' + label + '"]')!;
    }
    async function choose(label: string, value: string) {
        await act(async () => {
            const select = control<HTMLSelectElement>(label);
            select.value = value;
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
    }

    it("validates, saves, exports and resets custom mesh LODs", async () => {
        const api = { pickFolder: jest.fn().mockResolvedValue("out"),
            exportGame3D: jest.fn().mockResolvedValue({ path: "out/game.html" }) };
        const open = async () => {
            await render({}, api);
            await click(buttonNamed(host, "Export"));
            await click(host.querySelector("[data-export-preset-settings] summary")!);
        };
        const edit = (label: string, value: string) => act(async () => setValue(control(label), value));
        const exportButton = () => host.querySelector<HTMLButtonElement>("[data-export-game-3d]")!;
        await open();
        await choose("Game export preset", "linux");
        await click(control("Automatic mesh LODs"));
        expect(control<HTMLInputElement>("LOD 1 pixels").value).toBe("160");
        expect(control<HTMLInputElement>("LOD 2 pixels").value).toBe("64");
        await choose("Mesh LOD levels", "1");
        expect(control("LOD 2 pixels")).toBeNull();
        await edit("LOD 1 triangles (%)", "70");
        await edit("LOD 1 error", "0.015");
        await edit("LOD 1 pixels", "220");
        await choose("Mesh LOD levels", "2");
        await edit("LOD 2 triangles (%)", "30");
        await edit("LOD 2 error", "");
        expect(exportButton().disabled).toBe(true);
        await edit("LOD 2 error", "0.05");
        await edit("LOD 2 pixels", "220");
        expect(exportButton().disabled).toBe(true);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("smaller diameter");
        await edit("LOD 2 pixels", "90");
        await click(buttonNamed(host, "Save as new"));
        await act(async () => root.render(null));
        await open();
        expect(control<HTMLInputElement>("LOD 2 pixels").value).toBe("90");
        await click(exportButton());
        expect(api.exportGame3D.mock.calls[0][4].cook).toEqual({ ...BUILTIN_PRESETS.linux.cook, autoLod: true,
            lodLevels: [{ ratio: 70, error: 0.015, pixels: 220 }, { ratio: 30, error: 0.05, pixels: 90 }] });
        await click(buttonNamed(host, "Reset LOD defaults"));
        expect(control<HTMLInputElement>("LOD 1 pixels").value).toBe("160");
        await click(exportButton());
        expect(api.exportGame3D.mock.calls[1][4].cook).toEqual({ ...BUILTIN_PRESETS.linux.cook, autoLod: true });
        await click(buttonNamed(host, "Reset"));
        expect(control<HTMLInputElement>("LOD 1 pixels").value).toBe("220");
        await click(control("Automatic mesh LODs"));
        expect(control("Mesh LOD levels")).toBeNull();
        await click(exportButton());
        expect(api.exportGame3D.mock.calls[2][4].cook).toEqual({ ...BUILTIN_PRESETS.linux.cook, autoLod: false });
    });

    it("saves, reloads and renames a custom preset and applies only editor options to both game exports", async () => {
        const result = { path: "out/game.html", cache: "Cache status", cook: "Linux cook · 1 changed" };
        const api = { pickFolder: jest.fn().mockResolvedValue("out"), exportGame: jest.fn().mockResolvedValue(result),
            exportGame3D: jest.fn().mockResolvedValue(result) };
        await render({}, api);
        await click(buttonNamed(host, "Export"));
        await choose("Game export preset", "linux");
        await click(host.querySelector("[data-export-preset-settings] summary")!);
        await choose("3D texture limit", "512");
        await click(control("Stream 3D assets in desktop and CLI"));
        await act(async () => setValue(control("Preset name"), "Compact"));
        await click(buttonNamed(host, "Save as new"));
        expect(control<HTMLSelectElement>("Game export preset").value).toBe("user:Compact");
        await act(async () => setValue(control("Preset name"), "Web"));
        await click(buttonNamed(host, "Save changes"));
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("different preset name");
        await act(async () => setValue(control("Preset name"), "Portable"));
        await click(buttonNamed(host, "Save changes"));
        await act(async () => root.render(null));
        await render({}, api);
        await click(buttonNamed(host, "Export"));
        expect(control<HTMLSelectElement>("Game export preset").value).toBe("user:Portable");
        expect(control<HTMLInputElement>("Stream 3D assets in desktop and CLI").checked).toBe(true);
        await click(host.querySelector<HTMLButtonElement>("[data-export-game]")!);
        await click(host.querySelector<HTMLButtonElement>("[data-export-game-3d]")!);
        const options = { cache: true, cook: { target: "linux", maxTextureSize: 512, optimize: true } };
        expect(api.exportGame.mock.calls[0][3]).toEqual(options);
        expect(api.exportGame3D.mock.calls[0][4]).toEqual(options);
        expect(host.querySelector('[role="status"]')?.textContent).toContain(result.cook);
        await choose("Cooking target", "windows");
        expect(control<HTMLSelectElement>("3D texture limit").value).toBe("4096");
        await click(buttonNamed(host, "Reset"));
        expect(control<HTMLSelectElement>("3D texture limit").value).toBe("512");
        await click(buttonNamed(host, "Save as new"));
        expect(control<HTMLSelectElement>("Game export preset").value).toBe("user:Portable (2)");
        await click(buttonNamed(host, "Remove preset…"));
        await click(buttonNamed(host, "Remove preset"));
        expect(control<HTMLSelectElement>("Game export preset").value).toBe("source");
        expect(JSON.parse(localStorage.getItem(PRESET_STORAGE)!).custom).toHaveLength(1);
    });

    it("displays brand errors and exports both games to the host with the saved cooking settings", async () => {
        const api = { desktopTarget: "linux" as const, pickFolder: jest.fn().mockResolvedValue("out"),
            exportDesktopGame: jest.fn().mockResolvedValue({ path: "out/copper", cache: "Build cache", cook: "3 BC3 textures" }) };
        await render({}, api);
        await click(buttonNamed(host, "Export"));
        const desktop = (mode: string) => host.querySelector<HTMLButtonElement>('[data-export-desktop="' + mode + '"]')!;
        await choose("Game export preset", "windows");
        expect(desktop("2d").disabled).toBe(true);
        expect(desktop("3d").disabled).toBe(true);
        expect(host.textContent).toContain("choose Linux or Original assets");
        await choose("Game export preset", "linux");
        await click(host.querySelector("[data-export-preset-settings] summary")!);
        await choose("GPU texture compression", "bc3");
        await choose("Mesh simplification", "50");
        await click(control("Stream 3D assets in desktop and CLI"));
        await click(control("Automatic mesh LODs"));
        await click(control("Build desktop installer"));
        await click(control("Custom game branding"));
        expect(desktop("2d").disabled).toBe(true);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("game title");
        await act(async () => setValue(control("Game title"), "Copper"));
        await act(async () => setValue(control("Game version"), "2.0.3"));
        await click(buttonNamed(host, "Save as new"));
        const options = { cache: true, cook: { ...BUILTIN_PRESETS.linux.cook, meshRatio: 50, textureCompression: "bc3", autoLod: true },
            branding: { title: "Copper", version: "2.0.3" } };
        expect(JSON.parse(localStorage.getItem(PRESET_STORAGE)!).custom[0]).toMatchObject(options);
        await click(desktop("2d"));
        await click(desktop("3d"));
        expect(api.exportDesktopGame.mock.calls[0].slice(3)).toEqual([options, "2d", undefined, false, true]);
        expect(api.exportDesktopGame.mock.calls[1].slice(3)).toEqual([options, "3d", [], true, true]);
        expect(host.querySelector('[role="status"]')?.textContent).toContain("3 BC3 textures");
    });

    it("edits the rollout for this release and refuses non-increasing or incomplete stages", async () => {
        const api = { pickFolder: jest.fn().mockResolvedValue("out"), exportGameUpdate: jest.fn().mockResolvedValue(null),
            signRolloutRollback: jest.fn().mockResolvedValue(true),
            checkRollout: jest.fn().mockResolvedValue({ state: "automatic", epoch: 1, id: "a".repeat(64), mode: "3d",
                healthy: 18, failed: 2, recent: 20, recentFailed: 2, triggerFailures: 2, version: "1.2.0", channel: "beta",
                rollout: { initial: 10, stages: [{ at: "2030-09-02T13:00Z", percent: 100 }], monitor: { sampleSize: 20, failurePercent: 10 } } }) };
        await render({}, api);
        await click(buttonNamed(host, "Export"));
        await click(control("Custom game branding"));
        const enter = async (name: string, value: string) => act(async () => setValue(control<HTMLInputElement>(name), value));
        await enter("Game title", "Copper");
        await click(control("Automatic game updates"));
        await enter("HTTPS update folder", "https://example.org/test/");
        await enter("Public verification key", "MCowBQYDK2VwAyEA" + "A".repeat(43) + "=");
        await click(control("Staged rollout"));
        await enter("Initial rollout (%)", "0");
        await enter("Stage 1 time (UTC)", "2030-09-01T10:00");
        await click(buttonNamed(host, "Add stage"));
        const submit = buttonNamed(host, "Export game update…");
        await enter("Stage 1 total (%)", "0");
        expect(submit.disabled).toBe(true);
        await enter("Stage 1 total (%)", "15");
        await enter("Stage 2 time (UTC)", "2030-09-01T10:00");
        expect(submit.disabled).toBe(true);
        await enter("Stage 2 time (UTC)", "2030-09-02T13:00");
        expect(submit.disabled).toBe(false);
        await click(submit);
        expect(api.exportGameUpdate.mock.calls[0][10]).toEqual({ initial: 0, stages: [
            { percent: 15, at: "2030-09-01T10:00Z" }, { percent: 100, at: "2030-09-02T13:00Z" }
        ] });
        await click(buttonNamed(host, "Remove stage 1"));
        expect(control<HTMLInputElement>("Stage 1 total (%)").value).toBe("100");
        await click(control("Monitor and pause automatically"));
        await enter("Recent startup reports", "1");
        expect(submit.disabled).toBe(true);
        await enter("Recent startup reports", "40");
        await enter("Pause at failure rate (%)", "101");
        expect(submit.disabled).toBe(true);
        await enter("Pause at failure rate (%)", "15");
        await click(submit);
        expect(api.exportGameUpdate.mock.calls[1][10].monitor).toEqual({ sampleSize: 40, failurePercent: 15 });
        await click(control("Resume automatically"));
        await enter("Quiet period (minutes)", "0");
        expect(submit.disabled).toBe(true);
        await enter("Quiet period (minutes)", "120");
        await enter("Maximum automatic resumes", "11");
        expect(submit.disabled).toBe(true);
        await enter("Maximum automatic resumes", "2");
        await click(submit);
        expect(api.exportGameUpdate.mock.calls[2][10].monitor.resume).toEqual({ minutes: 120, maxAttempts: 2 });
        await click(buttonNamed(host, "Check rollout health…"));
        expect(host.textContent).toContain("Paused automatically");
        expect(host.textContent).toContain("2 of 20 (10.0%)");
        expect(host.textContent).toContain("v1.2.0 · 3D · beta");
        await click(buttonNamed(host, "Sign fleet rollback…"));
        expect(api.signRolloutRollback).toHaveBeenCalledWith(expect.objectContaining({ title: "Copper" }), "a".repeat(64));
        expect(host.textContent).toContain("Order saved");
        const data = await api.checkRollout();
        api.checkRollout.mockResolvedValueOnce({ ...data, resumes: 1, resumeAt: Date.now() + 60000,
            rollout: { ...data.rollout, monitor: { ...data.rollout.monitor, resume: { minutes: 120, maxAttempts: 2 } } } });
        await click(buttonNamed(host, "Check rollout health…"));
        expect(host.textContent).toContain("Automatic resumes · 1 of 2");
        expect(host.textContent).toContain("Next retry");
        api.checkRollout.mockResolvedValueOnce({ ...data, state: "rollback" });
        await click(buttonNamed(host, "Check rollout health…"));
        expect(host.textContent).toContain("Withdrawn · fleet rollback");
        expect(host.textContent).not.toContain("Sign fleet rollback");
        await click(control("Staged rollout"));
        await click(submit);
        expect(api.exportGameUpdate.mock.calls[3][10]).toBeUndefined();
    });

    it("exports updates only with valid branding and confines the previous build to the native picker or a game ID", async () => {
        const api = { pickFolder: jest.fn().mockResolvedValue("out"), exportGameUpdate: jest.fn()
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ path: "out/level.cfupdate", update: "Existing saves stay with the earlier version.", cache: "Cached" }) };
        await render({}, api);
        await click(buttonNamed(host, "Export"));
        expect(host.textContent).toContain("Enable Custom game branding");
        await click(control("Custom game branding"));
        const exportButton = () => buttonNamed(host, "Export game update…");
        expect(exportButton().disabled).toBe(true);
        await act(async () => setValue(control("Game title"), "Copper"));
        await click(exportButton());
        expect(api.exportGameUpdate.mock.calls[0].slice(4)).toEqual(["2d", "", undefined, false, true, undefined, undefined]);
        expect(host.querySelector('[role="status"]')).toBeNull();
        await click(control("Stream 3D assets in desktop and CLI"));
        await choose("Game update target", "3d");
        await act(async () => setValue(control("Previous game ID"), "../previous"));
        expect(exportButton().disabled).toBe(true);
        const id = "af".repeat(32);
        await act(async () => setValue(control("Previous game ID"), id));
        await click(exportButton());
        expect(api.exportGameUpdate.mock.calls[1].slice(4)).toEqual(["3d", id, [], true, false, undefined, undefined]);
        expect(control("Include incremental patch").hasAttribute("disabled")).toBe(true);
        expect(host.querySelector('[role="status"]')?.textContent).toContain("Existing saves stay");
        await choose("Game update target", "2d");
        expect(control<HTMLInputElement>("Previous game ID").value).toBe("");
    });

    it("checks the selected payload without an export folder and clears stale reports", async () => {
        const api = { pickFolder: jest.fn(), checkGameSave: jest.fn().mockResolvedValueOnce({
            compatible: false, kind: "save", fromGameId: "old-build", gameId: "preview-id",
            messages: ["A level is missing."]
        }).mockResolvedValueOnce({ compatible: true, kind: "build", messages: ["IDs match."] })
            .mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("Bad save")) };
        await render({}, api);
        await click(buttonNamed(host, "Export"));
        await click(host.querySelector("[data-export-preset-settings] summary")!);
        await click(control("Stream 3D assets in desktop and CLI"));
        const check = () => click(buttonNamed(host, "Check save compatibility…"));
        await choose("Save check target", "desktop");
        await check();
        expect(api.checkGameSave.mock.calls[0].slice(2)).toEqual([{ cache: true }, "3d", [], true]);
        expect(host.querySelector('[role="alert"]')?.textContent).toMatch(/level is missing.*old-build.*preview-id/);
        await choose("Save check target", "html");
        expect(host.textContent).not.toContain("old-build");
        await check();
        expect(api.checkGameSave.mock.calls[1].slice(3)).toEqual(["3d", [], false]);
        expect(host.textContent).toContain("Build check passed");
        await choose("Game export preset", "linux");
        expect(host.textContent).not.toContain("Build check passed");
        await check();
        expect(api.checkGameSave.mock.calls[2].slice(3)).toEqual(["2d", undefined, false]);
        expect(host.querySelector('[role="alert"]')).toBeNull();
        await check();
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("Bad save");
        expect(api.pickFolder).not.toHaveBeenCalled();
    });

    it("imports presets as copies, refuses unsafe JSON and recovers from damaged settings", async () => {
        localStorage.setItem(PRESET_STORAGE, "[");
        await render();
        await click(buttonNamed(host, "Export"));
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not load local presets");
        const decoder = globalThis.TextDecoder;
        globalThis.TextDecoder = require("node:util").TextDecoder;
        const read = async (value: object) => {
            const input = control<HTMLInputElement>("Import export preset");
            const bytes = Buffer.from(JSON.stringify(value));
            Object.defineProperty(input, "files", { configurable: true,
                value: [{ size: bytes.length, arrayBuffer: async () => bytes }] });
            await act(async () => { input.dispatchEvent(new Event("change", { bubbles: true })); });
        };
        try {
            await read(BUILTIN_PRESETS.web);
            expect(control<HTMLSelectElement>("Game export preset").value).toBe("user:Web (2)");
            const saved = localStorage.getItem(PRESET_STORAGE);
            await read({ ...BUILTIN_PRESETS.linux, cacheDirectory: "../path" });
            expect(host.querySelector('[role="alert"]')?.textContent).toContain("Unknown field");
            expect(localStorage.getItem(PRESET_STORAGE)).toBe(saved);
            await read({ ...BUILTIN_PRESETS.linux, name: "x".repeat(8193) });
            expect(host.querySelector('[role="alert"]')?.textContent).toContain("8 KiB");
        } finally { globalThis.TextDecoder = decoder; }
    });

    it("slices a decoded sheet, refuses a grid that does not divide, and applies an atlas region", async () => {
        await render({ selectedImage: { id: "hero", src: "sheet:hero" } });
        await click(buttonNamed(host, "Import"));
        await click(host.querySelector<HTMLButtonElement>('[data-slice-btn="1"]')!);
        expect(tracks).toHaveLength(1);
        expect(tracks[0].map(frame => frame.frame)).toEqual([0, 2]);
        expect(tracks[0][0].values.sourceRect).toEqual({ x: 0, y: 0, width: 32, height: 32 });
        expect(host.textContent).toContain("2x1 = 2 cells, 2 frames apart.");

        const width = host.querySelector<HTMLInputElement>('[data-slice="cell w"]')!;
        await act(async () => setValue(width, "30"));
        await click(host.querySelector<HTMLButtonElement>('[data-slice-btn="1"]')!);
        expect(tracks).toHaveLength(1);
        expect(host.textContent).toContain("does not divide");

        await render({ selectedImage: { id: "hero", src: "not-decoded" } });
        await click(buttonNamed(host, "Import"));
        await click(host.querySelector<HTMLButtonElement>('[data-slice-btn="1"]')!);
        expect(tracks).toHaveLength(1);
        expect(host.textContent).toContain("That image has not decoded yet.");

        await render({ selectedImage: { id: "hero", src: "sheet:hero" } });
        await click(buttonNamed(host, "Import"));
        const atlas = host.querySelector<HTMLTextAreaElement>('[data-atlas-input="1"]')!;
        await act(async () => setValue(atlas, "not an atlas"));
        await click(host.querySelector<HTMLButtonElement>('[data-atlas-btn="1"]')!);
        expect(host.textContent).toContain("not a TextureAtlas");
        expect(host.querySelector("[data-atlas-pick]")).toBeNull();

        await act(async () => setValue(atlas, ATLAS));
        await click(host.querySelector<HTMLButtonElement>('[data-atlas-btn="1"]')!);
        const pick = host.querySelector<HTMLSelectElement>('[data-atlas-pick="1"]')!;
        await act(async () => {
            pick.value = "0";
            pick.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(regions).toEqual([{ x: 1, y: 2, width: 16, height: 16 }]);
        expect(host.textContent).toContain("idle");
    });

    it("places a valid SVG and reports a document the reader refuses", async () => {
        await render();
        await click(buttonNamed(host, "Import"));
        const svg = host.querySelector<HTMLTextAreaElement>('[data-svg-input="1"]')!;
        await act(async () => setValue(svg, '<svg><path d="M0 0 L10 0 L10 10 Z" fill="#fff"/></svg>'));
        await click(host.querySelector<HTMLButtonElement>('[data-svg-btn="1"]')!);
        expect(svgs).toHaveLength(1);
        expect(svgs[0].length).toBeGreaterThan(0);
        expect(host.textContent).toContain("placed");

        await act(async () => setValue(svg, "<html></html>"));
        await click(host.querySelector<HTMLButtonElement>('[data-svg-btn="1"]')!);
        expect(svgs).toHaveLength(1);
        expect(host.textContent).toContain("not an SVG document");
    });

    it("paints from a loaded palette and quantises only a selected raster", async () => {
        await render({}, {
            pickFolder: async () => "C:/palettes",
            readPaletteFolder: async () => [{ path: "dawn.json", name: "Dawn.json", relative: "Dawn.json" }],
            readPaletteFile: async () => PALETTE_FILE
        });
        await click(buttonNamed(host, "Import"));
        await click(host.querySelector<HTMLButtonElement>('[data-palette-btn="1"]')!);
        expect(host.textContent).toContain("1 palette of 1 .json file");
        expect(host.textContent).toContain("test ramp");
        const quantize = host.querySelector<HTMLButtonElement>('[data-quantize-btn="1"]')!;
        expect(quantize.disabled).toBe(true);

        await render({
            selectedRasterId: "raster-1",
            paintColour: "#ff0000"
        }, {
            pickFolder: async () => "C:/palettes",
            readPaletteFolder: async () => [{ path: "dawn.json", name: "Dawn.json", relative: "Dawn.json" }],
            readPaletteFile: async () => PALETTE_FILE
        });
        await click(buttonNamed(host, "Import"));
        await click(host.querySelector<HTMLButtonElement>('[data-palette-btn="1"]')!);
        await click(host.querySelector<HTMLButtonElement>('[aria-label="Palette colour #ff0000"]')!);
        expect(colours).toEqual(["#ff0000"]);
        const enabled = host.querySelector<HTMLButtonElement>('[data-quantize-btn="1"]')!;
        expect(enabled.disabled).toBe(false);
        await click(enabled);
        expect(palettes.map(palette => palette.name)).toEqual(["Dawn.json"]);
    });

    it("imports a numbered run, refuses an unreadable frame, and will not treat a tileset as animation", async () => {
        await render({}, {
            pickFolder: async () => "C:/art",
            readAssetFolder: async () => [
                { path: "a", name: "run_1.png", relative: "run_1.png" },
                { path: "b", name: "run_2.png", relative: "run_2.png" },
                { path: "c", name: "icon_1.png", relative: "icon_1.png" }
            ],
            readImageDataUrl: async (_folder, filePath) => `data:image/png;base64,${filePath}`
        });
        await click(buttonNamed(host, "Assets"));
        await click(buttonNamed(host, "Choose an asset folder…"));
        expect(host.querySelector("[data-sequence='icon']")).toBeNull();
        await click(host.querySelector<HTMLButtonElement>("[data-sequence='run']")!);
        expect(sequences).toEqual([{
            name: "run", first: "data:image/png;base64,a", frames: 2
        }]);
        await click(buttonNamed(host, "Import"));
        expect(host.textContent).toContain("run: 2 frames.");

        await render({}, {
            pickFolder: async () => "C:/art",
            readAssetFolder: async () => [
                { path: "a", name: "run_1.png", relative: "run_1.png" },
                { path: "b", name: "run_2.png", relative: "run_2.png" }
            ],
            readImageDataUrl: async () => { throw new Error("denied"); }
        });
        await click(buttonNamed(host, "Assets"));
        await click(buttonNamed(host, "Choose an asset folder…"));
        await click(host.querySelector<HTMLButtonElement>("[data-sequence='run']")!);
        expect(sequences).toHaveLength(1);
        await click(buttonNamed(host, "Import"));
        expect(host.textContent).toContain("Could not read frame run_1.png: denied");

        const tiles = Array.from({ length: SEQUENCE_IMPORT_MAX + 1 }, (_, index) => ({
            path: String(index),
            name: `tile_${String(index).padStart(4, "0")}.png`,
            relative: `tile_${String(index).padStart(4, "0")}.png`
        }));
        await render({}, {
            pickFolder: async () => "C:/tiles",
            readAssetFolder: async () => tiles
        });
        await click(buttonNamed(host, "Assets"));
        await click(buttonNamed(host, "Choose an asset folder…"));
        const tileRun = host.querySelector<HTMLButtonElement>("[data-sequence='tile']")!;
        expect(tileRun.disabled).toBe(true);
        expect(tileRun.title).toContain("too many to be an animation");
    });

    it("pages and searches the entire image folder and resets the list when the folder changes", async () => {
        const files = Array.from({ length: 305 }, (_, index) => ({
            name: `frame_${index}.png`, path: `frame-${index}`, relative: `${index === 304 ? "Icons" : "Run"}/frame_${index}.png`
        }));
        const pickFolder = jest.fn().mockResolvedValueOnce("art").mockResolvedValue("more");
        await render({}, {
            pickFolder,
            readAssetFolder: async folder => folder === "art" ? files : files.slice(0, 1),
            readImageDataUrl: async (_folder, path) => `data:image/png;base64,${path}`
        });
        await click(buttonNamed(host, "Assets"));
        await click(buttonNamed(host, "Choose an asset folder…"));
        expect(host.textContent).toContain("1–60 of 305");
        for (let page = 0; page < 5; page++) await click(buttonNamed(host, "Next"));
        expect(host.textContent).toContain("301–305 of 305");
        expect(buttonNamed(host, "Next").disabled).toBe(true);
        await click(buttonNamed(host, "Previous"));
        const search = host.querySelector<HTMLInputElement>('[aria-label="Search images"]')!;
        await act(async () => setValue(search, "  iCons/"));
        expect(host.textContent).toContain("1–1 of 1");
        await click(buttonNamed(host, "frame_304.png"));
        expect(placed).toEqual([{ name: "frame_304.png", src: "data:image/png;base64,frame-304" }]);
        await act(async () => setValue(search, "missing"));
        expect(host.textContent).toContain("No matching images");
        await click(buttonNamed(host, "Choose an asset folder…"));
        expect(search.value).toBe("");
        expect(buttonNamed(host, "frame_0.png")).toBeDefined();
    });

    it("places one asset and previews exports without writing a file", async () => {
        const writes: string[] = [];
        await render({}, {
            pickFolder: async () => "C:/art",
            readAssetFolder: async () => [{ path: "icon.png", name: "icon.png", relative: "art/icon.png" }],
            readImageDataUrl: async () => "data:image/png;base64,icon",
            readSourceFolder: async () => [],
            writeIntoFolder: async (_folder, name) => {
                writes.push(name);
                return `C:/out/${name}`;
            }
        });
        await click(buttonNamed(host, "Assets"));
        await click(buttonNamed(host, "Choose an asset folder…"));
        await click(buttonNamed(host, "icon.png"));
        expect(placed).toEqual([{ src: "data:image/png;base64,icon", name: "icon.png" }]);
        await click(buttonNamed(host, "Import"));
        expect(host.textContent).toContain("Placed art/icon.png.");

        await click(buttonNamed(host, "Code"));
        const path = host.querySelector<HTMLInputElement>('input[placeholder^="…or paste a path"]')!;
        await act(async () => {
            setValue(path, "C:/src");
            path.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
            await new Promise(resolve => setTimeout(resolve, 0));
        });
        expect(host.textContent).toContain("Nothing unwired found");

        await click(buttonNamed(host, "Export"));
        await click(buttonNamed(host, "Preview the SVG"));
        expect(host.querySelector<HTMLTextAreaElement>('[data-svg-preview="1"]')!.value).toContain("<svg");
        expect(writes).toEqual([]);

        await click(host.querySelector<HTMLButtonElement>('[data-sheet-preview-btn="1"]')!);
        expect(host.querySelector<HTMLTextAreaElement>('[data-svg-preview="1"]')!.value).toContain("sheet.png");
        expect(host.querySelector("[data-sheet-canvas]")).not.toBeNull();

        await click(host.querySelector<HTMLButtonElement>('[data-export-tmx="1"]')!);
        expect(host.textContent).toContain("there is no tilemap node to export");
        expect(writes).toEqual([]);
    });
});
