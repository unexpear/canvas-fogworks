/**
 * @module ExportPresetCli.test
 * @description Preset file safety, flag precedence and a real CLI export from an authored recipe.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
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

test("CLI preset keeps custom LOD levels and rejects overlapping distances", () => {
    const parse = () => parsePackageArgs([project, output, "--preset", file]);
    const lodLevels = [{ ratio: 75, error: 0.01, pixels: 240 }, { ratio: 45, error: 0.02, pixels: 80 }];
    const preset = { ...BUILTIN_PRESETS.linux, cook: { ...BUILTIN_PRESETS.linux.cook, autoLod: true, lodLevels } };
    writeFileSync(file, JSON.stringify(preset));
    expect(parse().cook).toEqual(preset.cook);
    lodLevels[1].pixels = lodLevels[0].pixels;
    writeFileSync(file, JSON.stringify(preset));
    expect(() => parse()).toThrow(/smaller diameter/);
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
    const damaged = "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAAAA";
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.web, branding: {
        title: "Ice Storm", version: "1.0.0", icon: damaged
    } }));
    await expect(packageGame(project, output, parse(file))).rejects.toThrow(/PNG/);
    expect(readdirSync(dir)).toEqual(["Linux build.json"]);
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
    const branding = { title: "Ice Storm", version: "2.1.0" };
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, stream: true, cache: false, name: "Shipping build",
        branding, cook: { ...BUILTIN_PRESETS.linux.cook, meshRatio: 75, textureCompression: "bc3" } }));
    const options = parsePackageArgs([project, output, "--preset", file]);
    const report = jest.fn();
    await packageGame(project, output, { ...options, onCook: report });
    expect(report).toHaveBeenCalledWith(expect.stringContaining("Linux cook"));
    const game = readFileSync(join(output, "game.cfgame.json"), "utf8");
    expect(game).not.toContain("Shipping build");
    expect(game).not.toContain("Ice Storm");
    expect(report).toHaveBeenCalledWith(expect.stringContaining("BC3 textures"));
    expect(report).toHaveBeenCalledWith(expect.stringContaining("triangles removed"));
    expect(JSON.parse(readFileSync(join(output, "app", "package.json"), "utf8"))).toMatchObject({
        name: "ice-storm", productName: "Ice Storm", version: "2.1.0"
    });
    expect(readFileSync(join(output, "app", "game.html"), "utf8")).toContain("<title>Ice Storm</title>");
    const model = JSON.parse(game).files.find((f: { kind: string }) => f.kind === "gltf");
    expect(Buffer.from(model.data, "base64").length).toBeLessThan(readFileSync(resolve(__dirname, "../../reference-projects/triangle.gltf")).length);
    expect(readdirSync(join(output, "app", "streams"))).toContain("file1.bin");
}, 60000);

test("installer flags override saved choices and save gates are repeatable", () => {
    const parse = (...args: string[]) => parsePackageArgs([project, output, ...args]);
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, installer: true }));
    expect(parse("--installer")).toMatchObject({ desktop: true, installer: true });
    expect(parse("--preset", file)).toMatchObject({ desktop: true, installer: true });
    expect(parse("--unpacked", "--preset", file)).toEqual(parse("--preset", "linux", "--desktop"));
    expect(parse("--check-save", "a.json", "--check-save", "b.html").checkSaves).toEqual(["a.json", "b.html"]);
    expect(() => parse("--check-save", "--desktop")).toThrow(/Missing save/);
});

test("save gates use final streamed bytes and refuse incompatible builds before writing game files", async () => {
    const prior = join(dir, "previous");
    await packageGame(project, prior, { stream: true });
    const checkSaves = [join(prior, "app", "game.html"), join(prior, "game.cfgame.json"), join(prior, "game.provenance.json")];
    await expect(packageGame(project, output, { checkSaves })).rejects.toThrow(/compatibility/);
    expect(readdirSync(dir)).toEqual(["previous"]);
    await packageGame(project, output, { checkSaves, stream: true });
    expect(readFileSync(join(output, "game.cfgame.json"))).toEqual(readFileSync(checkSaves[1]));
}, 60000);

test("CLI exports a standalone update from the final streamed manifest and checks the previous update", async () => {
    const { readGameUpdate } = await import("../runtime/GameUpdate");
    const { checkSaveFile } = await import("./SaveCompatibility");
    const parse = (...args: string[]) => parsePackageArgs([project, output, ...args]);
    expect(() => parse("--update-from")).toThrow(/Missing previous/);
    expect(() => parse("--update-from", "one", "--update-from", "two")).toThrow(/only one/);
    const previous = join(dir, "original");
    await packageGame(project, previous, { branding: { title: "Copper & Snow", version: "1.0.0" } });
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, cache: false, stream: true,
        branding: { title: "Copper & Snow", version: "1.1.0" } }));
    const prior = join(previous, "app", "game.html");
    const args = parse("--update-from", prior, "--preset", file);
    await expect(packageGame(project, output, { ...args, branding: undefined })).rejects.toThrow(/branding/);
    await expect(packageGame(project, output, { ...args, branding: { title: "Other", version: "3.0.0" } })).rejects.toThrow(/title/);
    await expect(packageGame(project, output, { ...args, branding: { title: "Copper & Snow", version: "1.0.0" } })).rejects.toThrow(/Increase/);
    await packageGame(project, output, args);
    const updates = readdirSync(output).filter(name => name.endsWith(".cfupdate"));
    expect(updates).toHaveLength(1);
    const published = join(output, updates[0]);
    const update = readGameUpdate(readFileSync(published));
    expect(update.fromGameId).toBe(JSON.parse(readFileSync(join(previous, "game.provenance.json"), "utf8")).manifestSha256);
    expect(update.build).toMatchObject({ mode: "3d", serialized: readFileSync(join(output, "game.cfgame.json"), "utf8") });
    if (update.build.mode !== "3d") throw new Error("Expected 3D content.");
    expect(update.build.chunks!.length).toBeGreaterThan(0);
    expect((await checkSaveFile(update.build, published)).compatible).toBe(true);
    expect((await checkSaveFile(update.build, prior)).compatible).toBe(false);
}, 60000);

test("signed CLI updates include a smaller streamed patch and never package key material", async () => {
    const { createUpdateKey } = require("./updateKeys");
    const key = join(dir, "game.cfkey");
    const updates = { url: "https://example.org/river/", publicKey: await createUpdateKey(key) };
    const branding = { title: "River", version: "1.0.0", updates };
    const before = join(dir, "before");
    await packageGame(project, before, { branding, stream: true });
    const from = join(before, "app", "game.html");
    const id = JSON.parse(readFileSync(join(before, "game.provenance.json"), "utf8")).manifestSha256;
    const args = (...flags: string[]) => parsePackageArgs([project, output, "--preset", file, ...flags]);
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, cache: false, stream: true,
        branding: { ...branding, version: "1.1.0" } }));
    expect(() => args("--sign-key", key)).toThrow(/require --update-from/);
    expect(() => args("--sign-key")).toThrow(/Missing signing key/);
    expect(() => args("--full-only")).toThrow(/require --update-from/);
    expect(args("--update-from", from, "--full-only").incremental).toBe(false);
    await expect(packageGame(project, output, args("--update-from", from))).rejects.toThrow(/signing key/);
    await packageGame(project, output, args("--sign-key", key, "--update-from", from));
    const metadata = readFileSync(join(output, "app", "package.json"), "utf8");
    expect(JSON.parse(metadata).updateFeed).toEqual(updates);
    expect(metadata).not.toContain(dir);
    const manifest = JSON.parse(readFileSync(join(output, "3d-" + id + ".json"), "utf8"));
    expect(manifest.release.patch.bytes).toBeLessThan(manifest.release.full.bytes);
    expect(manifest.release.fromGameId).toBe(id);
    expect(manifest.signature.length).toBe(88);
    for (const entry of [manifest.release.patch, manifest.release.full]) {
        const bytes = readFileSync(join(output, entry.name));
        expect(bytes.length).toBe(entry.bytes);
        expect(bytes.includes(readFileSync(key))).toBe(false);
    }
}, 60000);

test("publish a channel build to a static site and retry without a signing key", async () => {
    const { publishGame } = require("../../scripts/publish-game");
    const { publicationOptions } = await import("./GamePublishing");
    const key = join(dir, "game.cfkey");
    const site = join(dir, "public");
    mkdirSync(site);
    const updates = { url: "https://example.org/river/", publicKey: await require("./updateKeys").createUpdateKey(key),
        channel: "stable", channels: ["stable", "beta"] };
    const branding = { title: "River", version: "1.0.0", updates };
    const before = join(dir, "before");
    await packageGame(project, before, { branding, stream: true });
    const from = join(before, "app", "game.html");
    const args = (...flags: string[]) => parsePackageArgs([project, output, "--preset", file, ...flags]);
    writeFileSync(file, JSON.stringify({ ...BUILTIN_PRESETS.linux, cache: false, stream: true,
        branding: { ...branding, version: "1.1.0" } }));
    expect(() => args("--channel", "daily")).toThrow(/not enabled/);
    expect(() => args("--channel", "beta", "--channel", "stable")).toThrow(/only one/);
    expect(() => args("--publish")).toThrow(/--sign-key/);
    expect(() => args("--publish", "--publish-dir", site)).toThrow(/only one/);
    const schedule = "10,40@2030-06-14T12:00Z,100@2030-06-15T12:00Z";
    expect(() => args("--monitor", "25,8")).toThrow(/--rollout/);
    for (const value of ["1,10", "10001,15", "12,0", "12,101", "10.5,50", "50", "1%"]) {
        expect(() => args("--rollout", schedule, "--monitor", value)).toThrow(/report|percentage|monitor/);
    }
    expect(args("--monitor", "25,8", "--rollout", schedule, "--sign-key", key, "--update-from", from)
        .rollout.monitor).toEqual({ sampleSize: 25, failurePercent: 8 });
    expect(() => args("--auto-resume", "60,1")).toThrow(/--monitor/);
    for (const value of ["0,1", "10081,1", "1,0", "1,11", "3", "-1,3", "2.5,1", "1,2,3"]) {
        expect(() => args("--auto-resume", value)).toThrow(/minutes|resume/);
    }
    expect(() => args("--auto-resume", "1,1", "--auto-resume", "2,1")).toThrow(/only one/);
    expect(args("--auto-resume", "60,2", "--rollout", schedule, "--monitor", "25,8", "--update-from", from, "--sign-key", key)
        .rollout.monitor.resume).toEqual({ minutes: 60, maxAttempts: 2 });
    expect(() => args("--rollout")).toThrow(/Missing rollout/);
    expect(() => args("--rollout", schedule)).toThrow(/--sign-key/);
    expect(() => args("--rollout", schedule, "--rollout", schedule)).toThrow(/only one/);
    expect(() => args("--rollout", "5,90@2030-06-14T12:00Z")).toThrow(/100%/);
    const options = args("--channel", "beta", "--publish-dir", site, "--sign-key", key, "--update-from", from,
        "--rollout", schedule, "--cache", "--cache-dir", join(site, "cache"));
    const beta = options.branding.updates;
    const env = { FOGWORKS_PUBLISH_URL: updates.url + "stable/", FOGWORKS_PUBLISH_TOKEN: "test" };
    await expect(publicationOptions(beta, { kind: "https" }, before, key, env)).rejects.toThrow(/exact HTTPS/);
    await expect(publicationOptions(updates, { kind: "https" }, before, key, env)).resolves.toEqual({ token: "test" });
    await expect(publicationOptions(beta, { kind: "folder", directory: dir }, before, key)).rejects.toThrow(/private/);
    await expect(publicationOptions(beta, { kind: "folder", directory: before }, before, key)).rejects.toThrow(/separate/);

    await packageGame(project, output, options);
    expect(JSON.parse(readFileSync(join(output, "app", "package.json"), "utf8")).updateFeed)
        .toEqual({ ...updates, channel: "beta" });
    expect(readdirSync(site)).toEqual(["beta"]);
    const files = readdirSync(join(site, "beta"));
    expect(files).toHaveLength(3);
    for (const name of files) expect(readFileSync(join(site, "beta", name))).toEqual(readFileSync(join(output, name)));
    const announcement = join(output, files.find(name => name.endsWith(".json"))!);
    const { release } = JSON.parse(readFileSync(announcement, "utf8"));
    expect(release.channel).toBe("beta");
    expect(release.format).toBe("canvas-fogworks-game-feed-v2");
    expect(release.rollout).toEqual({ initial: 10, stages: [
        { percent: 40, at: "2030-06-14T12:00Z" }, { percent: 100, at: "2030-06-15T12:00Z" }
    ] });
    expect(release.patch.bytes).toBeLessThan(release.full.bytes);
    rmSync(key);
    const retry = [announcement, "--preset", file, "--publish-dir", site];
    await expect(publishGame(retry)).rejects.toThrow(/channel|match|release/i);
    await expect(publishGame([...retry, "--channel", "beta"])).resolves.toMatch(/Already published/);
    writeFileSync(join(output, release.patch.name), "broken");
    await expect(publishGame([...retry, "--channel", "beta"])).rejects.toThrow();
    expect(readdirSync(site)).toEqual(["beta"]);
}, 60000);
