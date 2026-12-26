/**
 * @module ExportPresetCli.test
 * @description Preset file safety, flag precedence and a real CLI export from an authored recipe.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { BUILTIN_PRESETS } from "../core/export/ExportPresets";

const { packageGame, parsePackageArgs, desktopTarget } = require("../../scripts/package-game");
const project = resolve(__dirname, "../../reference-projects/animated-3d.vde");
let dir: string, file: string, output: string;
beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "fogworks-preset-"));
    file = join(dir, "Linux build.json");
    output = join(dir, "new build");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("built-in and file presets use CLI overrides regardless of flag position", () => {
    const parse = (...args: string[]) => parsePackageArgs([project, output, ...args]);
    expect(parse()).toMatchObject({ desktop: false, stream: false, cache: true });
    expect(parse("--preset", "source")).toEqual(parse());
    expect(parse("--preset", "web").cook).toEqual(BUILTIN_PRESETS.web.cook);
    expect(parse("--desktop", "--preset", "windows").cook).toEqual(BUILTIN_PRESETS.windows.cook);
    expect(parse("--preset", "linux", "--no-cache")).toMatchObject({ cache: false, cook: BUILTIN_PRESETS.linux.cook });
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, stream: true, cache: false }));
    expect(parse("--preset", file)).toMatchObject({ cache: false, stream: true, cook: BUILTIN_PRESETS.linux.cook });
    expect(parse("--cache", "--preset", file, "--inline")).toMatchObject({ cache: true, stream: false });
    expect(parse("--preset", file, "--cache", "--inline")).toEqual(parse("--inline", "--cache", "--preset", file));
    expect(parse("--preset", file).cache).toBe(false);
});

test("bad preset files fail before an output gets created", async () => {
    const parse = (...args: string[]) => parsePackageArgs([project, output, "--preset", ...args]);
    expect(() => parse()).toThrow(/Missing/);
    expect(() => parse("web", "--preset", "source")).toThrow(/only one/);
    expect(() => parse("__proto__")).toThrow(/Choose/);
    expect(() => parse("bogus")).toThrow(/Choose/);
    writeFileSync(file, " ".repeat(8193));
    expect(() => parse(file)).toThrow(/8 KiB/);
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.windows, desktop: true }));
    expect(() => parse(file)).toThrow(/Unknown field/);
    writeFileSync(file, new Uint8Array([255, 255]));
    expect(() => parse(file)).toThrow();
    await expect(packageGame(project, output, parse("web", "--desktop"))).rejects.toThrow(/--desktop/);
    const wrongHost = process.platform === "linux" ? "windows" : "linux";
    await expect(packageGame(project, output, parse(wrongHost, "--desktop"))).rejects.toThrow(/--desktop/);
    expect(readdirSync(dir)).toEqual(["Linux build.json"]);
});

test("native game packaging uses the current host and requires an appropriate target", () => {
    for (const [host, target] of [["win32", "windows"], ["linux", "linux"]] as const) {
        expect(desktopTarget(host)).toBe(target);
        expect(desktopTarget(host, BUILTIN_PRESETS[target].cook)).toBe(target);
        for (const other of ["web", "linux", "windows"] as const) {
            if (other !== target) expect(() => desktopTarget(host, BUILTIN_PRESETS[other].cook)).toThrow(/--desktop/);
        }
    }
    expect(() => desktopTarget("darwin")).toThrow(/Windows or Linux host/);
});

test("a portable preset produces optimized, streamed game data without leaking author settings", async () => {
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, stream: true, cache: false, name: "Shipping build" }));
    const options = parsePackageArgs([project, output, "--preset", file]);
    const report = jest.fn();
    await packageGame(project, output, { ...options, onCook: report });
    expect(report).toHaveBeenCalledWith(expect.stringContaining("Linux cook"));
    const game = readFileSync(join(output, "game.cfgame.json"), "utf8");
    expect(game).not.toContain("Shipping build");
    const model = JSON.parse(game).files.find((f: { kind: string }) => f.kind === "gltf");
    expect(Buffer.from(model.data, "base64").length).toBeLessThan(readFileSync(resolve(__dirname, "../../reference-projects/triangle.gltf")).length);
    expect(readdirSync(join(output, "app", "streams"))).toContain("file1.bin");
}, 60000);
