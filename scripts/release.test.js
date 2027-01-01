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
const { versionFromTag, stamp, filenames, checksums, signingPolicy, readManifest } = require("./release");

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

test("the release notes reflect verified platform signatures and reject a silent downgrade", () => {
    const env = { GITHUB_EVENT_NAME:"push", RELEASE_TAG:"v1.2.3", GITHUB_REPOSITORY:"owner/repo",
        WINDOWS_SIGNED:"false", LINUX_SIGNED:"false" };
    const unsigned = signingPolicy(env);
    assert.equal(unsigned.linux,false);
    assert.match(unsigned.text,/no Authenticode/);
    assert.match(unsigned.text,/no detached OpenPGP/);
    assert.match(unsigned.text,/gh attestation verify FILE --repo owner\/repo --source-ref refs\/tags\/v1.2.3/);
    for (const platform of ["WINDOWS","LINUX"]) {
        assert.throws(() => signingPolicy({ ...env,[platform+"_SIGNING_ENABLED"]:"true" }),/status/);
        assert.throws(() => signingPolicy({ ...env,[platform+"_SIGNED"]:"true" }),/status/);
        assert.throws(() => signingPolicy({ ...env,[platform+"_SIGNING_ENABLED"]:"typo" }),/status/);
    }
    const policy = { ...env, WINDOWS_SIGNING_ENABLED:"true", LINUX_SIGNING_ENABLED:"true" };
    const manual = signingPolicy({ ...policy,GITHUB_EVENT_NAME:"workflow_dispatch" });
    assert.equal(manual.linux,false);
    assert.doesNotMatch(manual.text,/attestation/);
    const signed = { ...policy, WINDOWS_SIGNED:"true", LINUX_SIGNED:"true" };
    assert.throws(() => signingPolicy(signed),/fingerprint/);
    const result = signingPolicy({ ...signed,WINDOWS_CERTIFICATE_SHA256:"a".repeat(64),LINUX_SIGNING_FINGERPRINT:"b".repeat(40) });
    assert.equal(result.linux,true);
    assert.match(result.text,/A{64}/);
    assert.match(result.text,/B{40}/);
});

test("sealing unsigned tag and manual builds binds exactly the notes and checksums without claiming publisher identities", t => {
    const { execFileSync } = require("node:child_process");
    const dir = temporaryDirectory(t);
    fs.mkdirSync(path.join(dir,"build"));
    fs.copyFileSync(path.join(__dirname,"../build/release-notes.md"),path.join(dir,"build/release-notes.md"));
    const assets = path.join(dir,"release","artifacts"), folder = path.join(dir,"release","manifest");
    fs.mkdirSync(assets,{ recursive:true });
    for (const name of filenames("1.2.3")) fs.writeFileSync(path.join(assets,name),name);
    for (const event of ["push","workflow_dispatch"]) {
        const env = { ...process.env, GITHUB_EVENT_NAME:event, RELEASE_TAG:"v1.2.3",
            GITHUB_REPOSITORY:"owner/repo", GITHUB_OUTPUT:path.join(dir,event),
            WINDOWS_SIGNING_ENABLED:"", LINUX_SIGNING_ENABLED:"", WINDOWS_SIGNED:"false", LINUX_SIGNED:"false" };
        for (const command of ["verify","seal"]) {
            execFileSync(process.execPath,[path.join(__dirname,"release.js"),command],{ cwd:dir,env });
        }
        const manifest = readManifest(folder,"1.2.3",false);
        assert.equal(fs.readFileSync(env.GITHUB_OUTPUT,"utf8"),"version=1.2.3\ndigest=" + manifest.digest + "\n");
        const notes = manifest.files.get("NOTES.md").toString();
        assert.equal(notes.includes("gh attestation verify"),event === "push");
        assert.match(notes,/no Authenticode signature/);
        assert.match(notes,/no detached OpenPGP/);
        assert.doesNotMatch(notes,/@SIGNING@|@VERSION@|Local verification/);
    }
});
