/**
 * @module ExportPresets.test
 * @description Portable defaults and strict game export validation across the file and IPC boundaries.
 */
import { BUILTIN_PRESETS, parseCookOptions, parseExportPreset, parseGameExportOptions, readExportPreset } from "./ExportPresets";

test("all built-in game presets round trip without project paths or platform packaging commands", () => {
    expect(Object.keys(BUILTIN_PRESETS)).toEqual(["source", "web", "windows", "linux"]);
    for (const preset of Object.values(BUILTIN_PRESETS)) {
        expect(readExportPreset(JSON.stringify(preset))).toEqual(preset);
    }
    expect(BUILTIN_PRESETS.source.cook).toBeUndefined();
    expect(BUILTIN_PRESETS.web.cook).toEqual({ target: "web", maxTextureSize: 1024, optimize: true });
    expect(BUILTIN_PRESETS.windows.cook?.maxTextureSize).toBe(4096);
    expect(BUILTIN_PRESETS.linux.cook?.maxTextureSize).toBe(2048);
    const copy = parseExportPreset({ ...BUILTIN_PRESETS.web, name: "  Our game  " });
    expect(copy.name).toBe("Our game");
    copy.cook!.maxTextureSize = 0;
    expect(BUILTIN_PRESETS.web.cook?.maxTextureSize).toBe(1024);
});

test("preset files reject commands, paths, hidden extension keys, unsupported versions and invalid values", () => {
    const base = BUILTIN_PRESETS.linux;
    for (const patch of [{ format: "wrong" }, { version: 2 }, { stream: 1 }, { desktop: true }, { fonts: "docs" },
        { name: " " }, { name: "bad\nname" }, { name: "a".repeat(65) }, { cache: "false" }, { cacheDirectory: "/tmp" }]) {
        expect(() => readExportPreset(JSON.stringify({ ...base, ...patch }))).toThrow();
    }
    expect(() => readExportPreset('{"__proto__":{},' + JSON.stringify(base).slice(1))).toThrow(/Unknown field/);
    expect(() => readExportPreset("[")).toThrow(/JSON/);
    expect(() => readExportPreset(" ".repeat(8193))).toThrow(/8 KiB/);
    expect(() => parseExportPreset(Object.create(base))).toThrow();
});

test("game IPC accepts only scoped cache and cooking options", () => {
    const cook = BUILTIN_PRESETS.windows.cook!;
    expect(parseGameExportOptions({ cache: false, cook })).toEqual({ cache: false, cook });
    expect(parseGameExportOptions({ cache: true })).toEqual({ cache: true });
    for (const value of [null, [], {}, { cache: true, stream: true }, { cache: "true" }, Object.create({ cache: false })]) {
        expect(() => parseGameExportOptions(value)).toThrow();
    }
    for (const value of [false, [], null, {}, { ...cook, target: "Web" }, { ...cook, optimize: 1 },
        { ...cook, maxTextureSize: 64 }, { ...cook, maxTextureSize: "512" }, { ...cook, source: "other" }]) {
        expect(() => parseCookOptions(value)).toThrow();
        expect(() => parseGameExportOptions({ cache: true, cook: value })).toThrow();
        expect(() => parseExportPreset({ ...BUILTIN_PRESETS.source, cook: value })).toThrow();
    }
});
