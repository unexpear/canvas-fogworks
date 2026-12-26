/** @module GameInstaller.test @description Offline installer input checks and isolated Linux install and uninstall lifecycles. */
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
    renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { desktopIdentity } from "../core/export/ExportPresets";
import { createGameInstaller } from "./GameInstaller";

const linux = process.platform === "linux" ? test : test.skip;
const game = { mode: "3d" as const, branding: { title: "O'Brien & Snow 雪 50% $HOME `date`", version: "1.2.3" } };
const icon = "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAABFUlEQVR4nO3BMQEAAADCoPVP7WsIo"
    + "A".repeat(339) + "eAMBPAABPO1TCQAAAABJRU5ErkJggg==";
let root: string, home: string, data: string, source: string, output: string;

beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "fogworks-setup-test-"));
    home = join(root, "isolated home");
    data = join(home, "data ' 50% $HOME `date` \"quoted\"");
    source = join(root, "linux-unpacked");
    output = join(root, "export folder");
    mkdirSync(home);
    mkdirSync(output);
    mkdirSync(join(source, "resources", "app"), { recursive: true });
    writeFileSync(join(source, "resources", "app", "file with spaces"), "asset");
});

afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 3 }));

function player(windows = false) {
    const identity = desktopIdentity(game.branding);
    const launcher = join(source, windows ? identity.productName + ".exe" : identity.name);
    writeFileSync(launcher, "#!/bin/bash\necho 'fake player'\n", { mode: 0o755 });
    return launcher;
}

// Pass isolated HOME and XDG_DATA_HOME values only to the child. Run through
// bash so the tests also work on systems with a noexec temporary filesystem.
function run(script: string, args: string[], failure?: RegExp) {
    const result = spawnSync("/bin/bash", [script, ...args], { cwd: root, encoding: "utf8", timeout: 8000,
        env: { HOME: home, XDG_DATA_HOME: data, PATH: "/usr/bin:/bin" } });
    if (result.error) throw result.error;
    if (failure) {
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(failure);
    } else if (result.status !== 0) throw new Error(result.stderr || "Installer exited " + result.status);
    return result.stdout;
}

function install(setup: string) {
    run(setup, ["--yes"]);
    const apps = join(data, "applications");
    const entries = readdirSync(apps);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatch(/\.desktop$/);
    const menu = join(apps, entries[0]);
    const dest = join(data, basename(menu, ".desktop"));
    return { menu, dest, uninstall: join(dest, "uninstall.sh") };
}

test("incorrect launchers and unexpected payload names fail before any Windows compiler is invoked", async () => {
    const compiler = { path: join(root, "missing-compiler"), env: { NSISDIR: root } };
    const wrong = player();
    await expect(createGameInstaller(output, wrong, game, compiler)).rejects.toThrow(/launcher/i);
    const reserved = { ...game, branding: { ...game.branding, title: "uninSTALL" } };
    await expect(createGameInstaller(output, join(source, "uninSTALL.exe"), reserved, compiler)).rejects.toThrow(/reserved/i);
    // @ts-expect-error Malformed runtime input from an untyped caller.
    await expect(createGameInstaller(output, wrong, { ...game, mode: "4d" }, compiler)).rejects.toThrow(/2D or 3D/i);
    const windows = player(true);
    writeFileSync(join(source, "resources", "$unexpected"), "extra");
    await expect(createGameInstaller(output, windows, game, compiler)).rejects.toThrow(/file name/i);
    expect(readdirSync(output)).toEqual([]);
});

linux("the branded installer quotes menu paths, preserves the icon and installs a complete multi-chunk archive", async () => {
    const launcher = player();
    const bytes = randomBytes(1024 * 1024 + 512);
    writeFileSync(join(source, "resources", "large.bin"), bytes);
    const branded = { ...game, branding: { ...game.branding, icon } };
    const setup = await createGameInstaller(output, launcher, branded);
    expect(basename(setup)).toBe(basename(launcher) + "-3d-1.2.3-setup-linux-" + process.arch + ".run");
    expect(lstatSync(setup).mode & 0o100).toBeTruthy();
    await expect(createGameInstaller(output, launcher, branded)).rejects.toThrow(/already exists/i);
    expect(readdirSync(root).filter(name => name.startsWith(".fogworks-"))).toEqual([]);
    rmSync(source, { recursive: true });
    expect(run(setup, ["--help"])).toContain(game.branding.title);
    expect(existsSync(data)).toBe(false);
    const { dest, menu, uninstall } = install(setup);
    const entry = readFileSync(menu, "utf8").split("\n");
    expect(entry).toContain("Name=" + game.branding.title + " " + game.branding.version);
    const installed = join(dest, basename(launcher));
    const escaped = installed.replace(/["$`]/g, match => "\\\\" + match).replace(/%/g, "%%");
    // GIO checks the first executable before translating doubled percent signs.
    expect(entry).toContain('Exec=/usr/bin/env -- "' + escaped + '"');
    expect(entry).toContain("Icon=" + join(dest, "game-icon.png"));
    expect(readFileSync(join(dest, "game-icon.png"), "base64")).toBe(icon);
    expect(readFileSync(join(dest, "resources", "large.bin")).equals(bytes)).toBe(true);
    expect(lstatSync(installed).mode & 0o100).toBeTruthy();
    expect(run(installed, [])).toContain("fake player");
    run(setup, ["--yes"], /already exists/i);
    run(uninstall, []);
    expect(existsSync(menu)).toBe(false);
    expect(existsSync(dest)).toBe(false);
});

linux("damaged installers publish no partial files and clean private staging directories", async () => {
    const setup = await createGameInstaller(output, player(), game);
    const bytes = readFileSync(setup);
    bytes[bytes.length - 1] ^= 1;
    writeFileSync(setup, bytes);
    run(setup, ["--yes"], /damaged/i);
    expect(readdirSync(data).filter(name => name !== "applications")).toEqual([]);
    const apps = join(data, "applications");
    if (existsSync(apps)) expect(readdirSync(apps)).toEqual([]);
});

linux("versions and player modes coexist under the default home and can be removed independently", async () => {
    data = "";
    const launcher = player();
    const apps = join(home, ".local", "share", "applications");
    const first = await createGameInstaller(output, launcher, game);
    const second = await createGameInstaller(output, launcher, { ...game, branding: { ...game.branding, version: "2.0.0" } });
    const other = await createGameInstaller(output, launcher, { ...game, mode: "2d" });
    for (const setup of [first, second, other]) run(setup, ["--yes"]);
    expect(readdirSync(apps)).toHaveLength(3);
    run(first, ["--uninstall"]);
    expect(readdirSync(apps)).toHaveLength(2);
    run(second, ["--uninstall"]);
    run(other, ["--uninstall"]);
    expect(readdirSync(apps)).toEqual([]);
});

linux("existing folders, dangling targets and menu links are never replaced", async () => {
    const setup = await createGameInstaller(output, player(), game);
    const { dest, menu } = install(setup);
    expect(readFileSync(menu, "utf8")).not.toContain("Icon=");
    run(setup, ["--uninstall"]);
    expect(existsSync(menu)).toBe(false);
    mkdirSync(dest);
    writeFileSync(join(dest, "other"), "preserve");
    run(setup, ["--yes"], /already exists/i);
    expect(readFileSync(join(dest, "other"), "utf8")).toBe("preserve");
    renameSync(dest, join(home, "other folder"));
    const outside = join(home, "unrelated");
    for (const path of [dest, menu]) {
        symlinkSync(outside, path);
        run(setup, ["--yes"], /already exists/i);
        expect(readlinkSync(path)).toBe(outside);
        expect(existsSync(outside)).toBe(false);
        rmSync(path);
    }
});

linux("the uninstaller verifies ownership, refuses redirected folders and leaves unrelated files and saves alone", async () => {
    const launcher = player();
    const setup = await createGameInstaller(output, launcher, game);
    const { dest, uninstall, menu } = install(setup);
    const marker = join(dest, ".installed"), id = readFileSync(marker);
    writeFileSync(marker, "foreign");
    run(uninstall, [], /verify/i);
    expect(existsSync(menu)).toBe(true);
    writeFileSync(marker, id);
    const app = join(dest, "resources", "app");
    const outside = join(home, "unrelated");
    mkdirSync(outside);
    writeFileSync(join(outside, "file with spaces"), "preserve");
    renameSync(app, app + ".old");
    symlinkSync(outside, app);
    run(uninstall, [], /link/i);
    expect(readFileSync(join(outside, "file with spaces"), "utf8")).toBe("preserve");
    expect(existsSync(join(dest, basename(launcher)))).toBe(true);
    rmSync(app);
    renameSync(app + ".old", app);
    writeFileSync(menu, "unrelated launcher");
    writeFileSync(join(app, "save.json"), "player progress");
    run(uninstall, []);
    expect(readFileSync(menu, "utf8")).toBe("unrelated launcher");
    expect(readFileSync(join(app, "save.json"), "utf8")).toBe("player progress");
    expect(readdirSync(app)).toEqual(["save.json"]);
    expect(readdirSync(dest)).toEqual(["resources"]);
});

linux("the installer and uninstaller leave redirected application menu directories alone", async () => {
    const setup = await createGameInstaller(output, player(), game);
    const { menu, uninstall } = install(setup);
    const apps = join(data, "applications"), moved = join(home, "other apps");
    renameSync(apps, moved);
    symlinkSync(moved, apps);
    run(uninstall, []);
    expect(readdirSync(moved)).toEqual([basename(menu)]);
    rmSync(join(moved, basename(menu)));
    run(setup, ["--yes"], /link/i);
    expect(readdirSync(moved)).toEqual([]);
});

linux("a staged symlink cannot include unrelated source files in an installer", async () => {
    const launcher = player();
    symlinkSync(home, join(source, "resources", "link"));
    await expect(createGameInstaller(output, launcher, game)).rejects.toThrow(/regular game files/i);
    expect(readdirSync(output)).toEqual([]);
});
