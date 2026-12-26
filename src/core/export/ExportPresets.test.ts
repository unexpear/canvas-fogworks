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
    for (const patch of [{ installer: "yes" }, { format: "wrong" }, { version: 2 }, { stream: 1 }, { desktop: true }, { fonts: "docs" },
        { name: " " }, { name: "bad\nname" }, { name: "a".repeat(65) }, { cache: "false" }, { cacheDirectory: "/tmp" }]) {
        expect(() => readExportPreset(JSON.stringify({ ...base, ...patch }))).toThrow();
    }
    expect(() => readExportPreset('{"__proto__":{},' + JSON.stringify(base).slice(1))).toThrow(/Unknown field/);
    expect(() => readExportPreset("[")).toThrow(/JSON/);
    expect(() => readExportPreset(" ".repeat(8193))).toThrow(/8 KiB/);
    const multibyte = JSON.stringify({ ...base, name: "新".repeat(64) }).padEnd(8192);
    expect(() => readExportPreset(multibyte)).toThrow(/8 KiB/);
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

test("custom LOD recipes cross preset and IPC boundaries as independent, validated values", () => {
    const cook = { ...BUILTIN_PRESETS.web.cook!, autoLod: true };
    const first = { ratio: 99, error: 0, pixels: 16384 };
    const last = { ratio: 1, error: 1, pixels: 1 };
    expect(parseCookOptions(cook)).toEqual(cook);
    for (const lodLevels of [[first], [first, last], [first, { ...last, error: 0 }]]) {
        const preset = { ...BUILTIN_PRESETS.web, cook: { ...cook, lodLevels } };
        expect(readExportPreset(JSON.stringify(preset))).toEqual(preset);
        const result = parseGameExportOptions({ cache: true, cook: preset.cook });
        expect(result.cook).toEqual(preset.cook);
        expect(result.cook!.lodLevels![0]).not.toBe(first);
    }
    for (const lodLevels of [null, [], {}, [first, last, last], [null], new Array(1), [Object.create(first)],
        [first, first], [last, first], [first, { ...last, pixels: first.pixels }], [{ ...first, error: 1 }, { ...last, error: 0.5 }],
        ...[{ ratio: 100 }, { ratio: 0 }, { ratio: 2.5 }, { ratio: "50" }, { pixels: -1 }, { pixels: 0 }, { pixels: 16385 },
            { pixels: 2.2 }, { pixels: Infinity }, { error: -0.001 }, { error: 1.01 }, { error: NaN }, { error: "0.01" },
            { unknown: 0 }].map(patch => [{ ...first, ...patch }])]) {
        expect(() => parseGameExportOptions({ cache: true, cook: { ...cook, lodLevels } })).toThrow(/LOD/);
    }
    expect(() => parseCookOptions({ ...cook, autoLod: false, lodLevels: [first] })).toThrow(/Enable automatic/);
});

test("lossy settings and portable game identity round trip and remain opt-in", () => {
    const preset = { ...BUILTIN_PRESETS.linux, branding: { title: "Cloud & Rain", version: "1.20.3" },
        cook: { ...BUILTIN_PRESETS.linux.cook!, meshRatio: 50, textureCompression: "bc3" } };
    expect(readExportPreset(JSON.stringify(preset))).toEqual(preset);
    for (const ratio of [25, 50, 75, 100]) expect(parseCookOptions({ ...preset.cook, meshRatio: ratio }).meshRatio).toBe(ratio);
    for (const textureCompression of ["bc1", "bc3", "etc1", "none"]) {
        const custom = { ...preset, installer: true, cook: { ...preset.cook, autoLod: true, textureCompression } };
        expect(readExportPreset(JSON.stringify(custom))).toEqual(custom);
    }
    for (const patch of [{ autoLod: 1 }, { meshRatio: "25" }, { meshRatio: 0 }, { meshRatio: 90 }, { textureCompression: true },
        { textureCompression: "s3tc" }, { textureCompression: null }]) {
        expect(() => parseCookOptions({ ...preset.cook, ...patch })).toThrow();
    }
    for (const patch of [{ title: "" }, { title: "NUL.txt" }, { title: "com1" }, { title: ".." }, { title: "bad." },
        { title: "..\\file" }, { title: "bad/dir" }, { title: "Title\n" }, { title: "<img>" }, { title: "x".repeat(65) },
        { icon: "file:///my-game.png" }, { icon: "data:image/png;base64,AA==" }, { version: "1.0" }, { version: "00.0.1" },
        { version: "1.0.65536" }, { version: 2 }, { path: "a" }]) {
        const branding = { ...preset.branding, ...patch };
        expect(() => parseGameExportOptions({ cache: false, branding })).toThrow();
        expect(() => parseExportPreset({ ...preset, branding })).toThrow();
    }
});
