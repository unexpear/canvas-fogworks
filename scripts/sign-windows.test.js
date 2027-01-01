/**
 * @module sign-windows.test
 * @description Check builder settings, timestamping and certificate handling without a publisher key.
 */
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const path = require("node:path");
const { test } = require("node:test");
const { WindowsSignToolManager, resolveSigningHashAlgorithms } = require("app-builder-lib/out/codeSign/windowsSignToolManager");
const { getConfig, validateConfiguration } = require("app-builder-lib/out/util/config/config");
const { DebugLogger } = require("builder-util");
const { signedBuild } = require("./sign-windows");

test("the signed build requires one certificate selector and leaves the unsigned defaults alone", () => {
    for (const bad of ["", "a".repeat(39), "Z".repeat(40), "a".repeat(40) + " ", undefined, null]) {
        assert.throws(() => signedBuild(bad), /thumbprint/);
    }
    const build = signedBuild("c4".repeat(20));
    assert.equal(build.publish, "never");
    assert.deepEqual(build.win, ["nsis"]);
    assert.equal(build.x64, true);
    assert.equal(build.config.forceCodeSigning, true);
    assert.equal(build.config.win.signExecutable, true);
    assert.equal(require("../package.json").build.win.signExecutable, false);
});

test("the installed builder keeps branding, signs only SHA-256 with RFC 3161 and uses a store entry", async t => {
    const offline = process.env.ELECTRON_BUILDER_OFFLINE;
    if (offline !== undefined) {
        delete process.env.ELECTRON_BUILDER_OFFLINE;
        t.after(() => { process.env.ELECTRON_BUILDER_OFFLINE = offline; });
    }
    const thumbprint = "a4".repeat(20);
    const config = await getConfig(path.resolve(__dirname, ".."), null, signedBuild(thumbprint).config);
    await validateConfiguration(config, new DebugLogger(false));
    const defaults = require("../package.json").build;
    for (const key of ["afterPack", "nsis", "productName", "appId"]) assert.deepEqual(config[key], defaults[key]);
    assert.equal(config.win.icon, defaults.win.icon);
    assert.equal(config.win.signExecutable, true);
    assert.equal(config.forceCodeSigning, true);
    const manager = new WindowsSignToolManager({ config, platformSpecificBuildOptions: config.win });
    const hashes = resolveSigningHashAlgorithms("editor.exe", config.win.signtoolOptions.signingHashAlgorithms);
    assert.deepEqual(hashes, ["sha256"]);
    const args = manager.computeSignToolArgs({
        path: "editor.exe", options: config.win, hash: hashes[0],
        cscInfo: { store: "My", thumbprint: config.win.signtoolOptions.certificateSha1 }
    }, true);
    const value = flag => args[args.indexOf(flag) + 1];
    assert.equal(value("/sha1"), thumbprint);
    assert.equal(value("/s"), "My");
    assert.equal(value("/fd"), "sha256");
    assert.equal(value("/td"), "sha256");
    assert.equal(value("/tr"), config.win.signtoolOptions.rfc3161TimeStampServer);
    assert.ok(args.indexOf("/tr") < args.indexOf("/td"));
    assert.ok(!args.includes("/f") && !args.includes("/p"));
});

test("PowerShell rejects missing or mismatched keys, unsigned, invalid, unpinned and untimestamped builds", t => {
    const result = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", path.join(__dirname, "sign-windows.test.ps1")],
        { encoding: "utf8", timeout: 30000 });
    if (result.error?.code === "ENOENT" && process.platform !== "win32") return t.skip("Requires PowerShell 7");
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /All signing checks passed/);
});
