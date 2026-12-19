const assert = require("node:assert/strict");
const { mkdtemp, readFile, rm, writeFile } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { NtExecutable, NtExecutableResource, Resource } = require("resedit");
const afterPack = require("./afterPack.cjs");

test("Windows packaging keeps signing disabled and retains electron-builder's icon and version edits", () => {
    const { build } = require("../package.json");
    assert.equal(build.afterPack, "build/afterPack.cjs");
    assert.equal(build.win.signExecutable, false);
    assert.notEqual(build.win.signAndEditExecutable, false);
});

test("non-Windows targets need no executable", async () => {
    await afterPack({ electronPlatformName: "linux" });
});

test("an explicit company cannot be reintroduced by the Windows packager", async () => {
    const packager = { appInfo: { companyName: "Example Corp" } };
    await assert.rejects(afterPack({ electronPlatformName: "win32", packager }), /company name/);
});

test("removes inherited company names in every translation and preserves ASAR integrity", async t => {
    const appOutDir = await mkdtemp(path.join(tmpdir(), "fogworks-version-"));
    t.after(() => rm(appOutDir, { recursive: true, force: true }));
    const packager = { appInfo: { productFilename: "Test Editor" } };
    const context = { electronPlatformName: "win32", appOutDir, packager };
    const file = path.join(appOutDir, "Test Editor.exe");
    const executable = NtExecutable.createEmpty(false, false);
    const resources = NtExecutableResource.from(executable);
    const languages = [1033, 1031].map(lang => ({ lang, codepage: 1200 }));
    const strings = languages.map(language => ({
        ...language, values: { CompanyName: "GitHub, Inc.", ProductName: "Electron" }
    }));
    Resource.VersionInfo.create(1033, {}, strings).outputToResourceEntries(resources.entries);
    resources.entries.push({
        type: "INTEGRITY", id: "ELECTRONASAR", ...languages[0], bin: Buffer.from("test integrity")
    });
    resources.outputResource(executable);
    await writeFile(file, Buffer.from(executable.generate()));

    await afterPack(context);
    const result = await readFile(file);
    const { entries } = NtExecutableResource.from(NtExecutable.from(result));
    const [version] = Resource.VersionInfo.fromEntries(entries);
    for (const language of languages) {
        assert.deepEqual(version.getStringValues(language), { ProductName: "Electron" });
    }
    assert.equal(Buffer.from(entries.find(entry => entry.id === "ELECTRONASAR").bin).toString(), "test integrity");
    await afterPack(context);
    assert.deepEqual(await readFile(file), result);
});
