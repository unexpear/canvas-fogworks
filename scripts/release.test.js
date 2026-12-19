/**
 * @module release.test
 * @description Test tag parsing, checkout version stamping and release file validation.
 */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { versionFromTag, stamp, filenames, checksums } = require("./release");

function temporaryDirectory(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fogworks-release-"));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    return dir;
}

test("release tags select the build version and reject ambiguous or unsafe names", () => {
    for (const version of ["0.0.6", "2.10.1", "1.0.0-alpha.1", "2.0.0-beta.2", "1.2.3-rc.10"]) {
        assert.equal(versionFromTag("v" + version), version);
        assert.equal(versionFromTag(version), version);
    }
    for (const tag of [undefined, "", "v1.0", "v01.0.1", "v1.1.1-rc.01", "v65536.0.0", "v1.0.0\n", "v1.0.0/a", "v1.2.3;exit"]) {
        assert.throws(() => versionFromTag(tag), /Expected a tag/);
    }
});

test("stamp changes only the application version and both lockfile root versions", t => {
    const dir = temporaryDirectory(t);
    const pkg = { version: "0.0.5", name: "sample" };
    const lock = { ...pkg, packages: { "": pkg, dependency: { version: "0.0.5" } } };
    fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify(pkg));
    fs.writeFileSync(path.join(dir, "package-lock.json"), JSON.stringify(lock));
    const version = "1.0.1-rc.1";
    stamp(dir, version);
    assert.deepEqual(require(path.join(dir, "package.json")), { ...pkg, version });
    assert.deepEqual(require(path.join(dir, "package-lock.json")), {
        ...lock, version, packages: { ...lock.packages, "": { ...pkg, version } }
    });
});

test("the manifest covers only the five matching, nonempty packages", async t => {
    const dir = temporaryDirectory(t);
    const names = filenames("1.2.3");
    assert.equal(new Set(names).size, 5);
    const sums = () => checksums(dir, "1.2.3");
    await assert.rejects(sums(), /exactly five/);
    for (const name of names) fs.writeFileSync(path.join(dir, name), name);
    assert.equal(await sums(), names.map(name =>
        createHash("sha256").update(name).digest("hex") + "  " + name + "\n").join(""));
    await assert.rejects(checksums(dir, "1.2.4"), /exactly five/);
    fs.truncateSync(path.join(dir, names[0]));
    await assert.rejects(sums(), /Invalid release file/);
    fs.writeFileSync(path.join(dir, "unexpected"), "");
    await assert.rejects(sums(), /exactly five/);
});
