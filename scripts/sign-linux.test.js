/**
 * @module sign-linux.test
 * @description Exercise Linux release signing with disposable files and local OpenPGP keys.
 */
const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { checksums, filenames } = require("./release");
const { signLinux } = require("./sign-linux");

const version = "1.2.3-rc.1";
const names = filenames(version);
const options = {
    RELEASE_TAG: "v" + version,
    LINUX_SIGNING_KEY: "-----BEGIN PGP PRIVATE KEY BLOCK-----\ninvalid\n-----END PGP PRIVATE KEY BLOCK-----",
    LINUX_SIGNING_FINGERPRINT: "1".repeat(40),
    LINUX_SIGNING_PASSPHRASE: "test-only passphrase"
};

async function fixture(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "sign-test-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const release = path.join(root, "release");
    const artifacts = path.join(release, "artifacts"), manifest = path.join(release, "manifest");
    fs.mkdirSync(artifacts, { recursive: true });
    fs.mkdirSync(manifest);
    for (const name of names) fs.writeFileSync(path.join(artifacts, name), name);
    const sums = path.join(manifest, "SHA256SUMS");
    fs.writeFileSync(sums, await checksums(artifacts, version));
    return { root, release, artifacts, manifest, sums };
}

test("signing requires an armored key, single-line passphrase, exact fingerprint and release tag", async () => {
    for (const field of Object.keys(options))
        await assert.rejects(signLinux("unused", { ...options, [field]: "" }), /LINUX_SIGNING_|Expected a tag/);
    await assert.rejects(signLinux("unused", { ...options, LINUX_SIGNING_PASSPHRASE: "first\nnext" }), /PASSPHRASE/);
    for (const value of ["1".repeat(16), "z".repeat(40), "1".repeat(40) + "!"])
        await assert.rejects(signLinux("unused", { ...options, LINUX_SIGNING_FINGERPRINT: value }), /FINGERPRINT/);
});

test("all five downloads must match the complete manifest before the key is imported", async t => {
    const { release, artifacts, manifest, sums } = await fixture(t);
    for (const name of [names[0], names[4]]) {
        const file = path.join(artifacts, name);
        fs.appendFileSync(file, "changed");
        await assert.rejects(signLinux(release, options), /SHA256SUMS/);
        fs.writeFileSync(file, name);
    }
    fs.appendFileSync(sums, "extra");
    await assert.rejects(signLinux(release, options), /SHA256SUMS/);
    assert.deepEqual(fs.readdirSync(manifest), ["SHA256SUMS"]);
});

test("never overwrite an existing signature even when it is last in the output list", async t => {
    const { release, manifest, sums } = await fixture(t);
    fs.writeFileSync(sums + ".asc", "existing");
    await assert.rejects(signLinux(release, options), /overwrite/);
    assert.equal(fs.readFileSync(sums + ".asc", "utf8"), "existing");
    assert.deepEqual(fs.readdirSync(manifest).sort(), ["SHA256SUMS", "SHA256SUMS.asc"]);
});

test("the CLI signs all four Linux packages and the manifest with the pinned subkey only",
    { skip: process.platform !== "linux" }, async t => {
        const { root, artifacts, manifest, sums } = await fixture(t);
        const home = path.join(root, "keys"), temporary = path.join(root, "tmp");
        fs.mkdirSync(home, { mode: 0o700 });
        fs.mkdirSync(temporary);
        const env = { GNUPGHOME: home, HOME: home, LC_ALL: "C", PATH: process.env.PATH, TMPDIR: temporary };
        function gpg(args, password = options.LINUX_SIGNING_PASSPHRASE) {
            const result = spawnSync("gpg", ["--no-options", "--batch", "--no-tty", "--pinentry-mode", "loopback",
                "--passphrase-fd", "0", ...args], { env, encoding: "utf8", input: password + "\n" });
            assert.equal(result.status, 0, "GnuPG failed running " + args[0]);
            return result.stdout;
        }
        const fingerprints = () => gpg(["--with-colons", "--list-secret-keys"]).split("\n")
            .filter(line => line.startsWith("fpr:")).map(line => line.split(":")[9]);
        function invoke(credentials, success = false) {
            const result = spawnSync(process.execPath, [path.join(__dirname, "sign-linux.js")],
                { cwd: root, env: { ...env, ...credentials }, encoding: "utf8" });
            assert.equal(result.status, success ? 0 : 1);
            assert.deepEqual(fs.readdirSync(temporary), []);
            const log = result.stdout + result.stderr;
            assert.ok(!log.includes(credentials.LINUX_SIGNING_PASSPHRASE));
            assert.ok(!log.includes("PGP PRIVATE KEY") && !log.includes(credentials.LINUX_SIGNING_KEY.split("\n")[2]));
            if (!success) assert.deepEqual(fs.readdirSync(manifest), ["SHA256SUMS"]);
            return log;
        }
        try {
            gpg(["--quick-generate-key", "Ephemeral Test <test@example.invalid>", "ed25519", "cert", "1d"]);
            const [primary] = fingerprints();
            gpg(["--quick-add-key", primary, "ed25519", "sign", "1d"]);
            const [, signing] = fingerprints();
            const credentials = { ...options, LINUX_SIGNING_FINGERPRINT: signing.toLowerCase(),
                LINUX_SIGNING_KEY: gpg(["--armor", "--export-secret-subkeys", signing + "!"]) };
            assert.match(invoke({ ...credentials, LINUX_SIGNING_FINGERPRINT: "0".repeat(40) }), /fingerprint/);
            assert.match(invoke({ ...credentials, LINUX_SIGNING_PASSPHRASE: "wrong test password" }), /signing failed/);
            gpg(["--quick-generate-key", "Unprotected Test <clear@example.invalid>", "ed25519", "sign", "1d"], "");
            const clear = fingerprints().find(id => id !== primary && id !== signing);
            assert.match(invoke({ ...options, LINUX_SIGNING_FINGERPRINT: clear,
                LINUX_SIGNING_KEY: gpg(["--armor", "--export-secret-keys", clear], "") }), /passphrase-protected/);
            assert.match(invoke(credentials, true), /Signed and verified/);
            const expected = [...names.slice(1), "SHA256SUMS"];
            assert.deepEqual(fs.readdirSync(manifest).sort(), ["SHA256SUMS", ...expected.map(n => n + ".asc")].sort());
            for (const name of expected) {
                const file = name === "SHA256SUMS" ? sums : path.join(artifacts, name);
                const signature = path.join(manifest, name + ".asc");
                assert.match(fs.readFileSync(signature, "utf8"), /^-----BEGIN PGP SIGNATURE-----/);
                const status = gpg(["--status-fd", "1", "--verify", signature, file]);
                assert.ok(status.includes("[GNUPG:] VALIDSIG " + signing + " "));
            }
            fs.appendFileSync(sums, "tampered");
            assert.throws(() => gpg(["--verify", sums + ".asc", sums]), /GnuPG failed/);
        } finally {
            spawnSync("gpgconf", ["--homedir", home, "--kill", "all"], { env });
        }
    });
