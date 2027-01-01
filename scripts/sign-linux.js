/**
 * @module sign-linux
 * @description Sign and verify the four Linux downloads and SHA256SUMS with an isolated OpenPGP key.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { versionFromTag, filenames, checksums } = require("./release");

// Give the agent its own home and no inherited signing secrets. Never put a
// passphrase on a command line or forward diagnostics containing key data.
function signFiles(files, key, passphrase, fingerprint) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "fogworks-gpg-"));
    const env = { GNUPGHOME: home, HOME: home, PATH: process.env.PATH, LC_ALL: "C" };
    function run(program, args, step, input) {
        const result = spawnSync(program, ["--homedir", home, ...args],
            { env, input, encoding: "utf8", timeout: 120000 });
        if (result.status !== 0) throw new Error("Linux signing failed during " + step + ". Check GnuPG and signing credentials.");
        return result.stdout;
    }
    const gpg = (args, step, input) => run("gpg", ["--no-options", "--batch", "--no-tty",
        "--no-auto-key-retrieve", ...args], step, input);
    const unlock = ["--pinentry-mode", "loopback", "--passphrase-fd", "0"];
    try {
        // GnuPG consumes only the first line for the passphrase.
        gpg([...unlock, "--import"], "key import", passphrase + "\n" + key);
        const keys = gpg(["--with-colons", "--list-secret-keys"], "fingerprint check");
        if (!keys.split("\n").some(line => line.startsWith("fpr:") && line.split(":")[9] === fingerprint))
            throw new Error("Linux signing fingerprint does not match the supplied key.");
        const info = run("gpg-connect-agent", ["KEYINFO --list", "/bye"], "key protection check");
        const stored = info.split("\n").filter(line => line.startsWith("S KEYINFO "));
        // KEYINFO fields after the grip are type, serial, id, cached, protection.
        if (!stored.length || !stored.every(line => line.split(" ")[7] === "P"))
            throw new Error("Linux signing requires a passphrase-protected private key.");
        return files.map(file => {
            // '!' prevents GnuPG from selecting a different signing subkey.
            const signature = gpg([...unlock, "--local-user", fingerprint + "!", "--digest-algo", "SHA256",
                "--armor", "--output", "-", "--detach-sign", file], "detached signing", passphrase + "\n");
            const status = gpg(["--status-fd", "1", "--verify", "-", file], "signature verification", signature);
            const valid = status.split("\n").filter(line => line.startsWith("[GNUPG:] VALIDSIG "));
            if (valid.length !== 1 || valid[0].split(" ")[2] !== fingerprint)
                throw new Error("The Linux signature does not match the pinned signing key.");
            return signature;
        });
    } finally {
        try { run("gpgconf", ["--kill", "all"], "temporary keyring shutdown"); }
        finally { fs.rmSync(home, { recursive: true, force: true }); }
    }
}

async function signLinux(directory = "release", env = process.env) {
    const version = versionFromTag(env.RELEASE_TAG);
    const key = env.LINUX_SIGNING_KEY?.trim();
    const passphrase = env.LINUX_SIGNING_PASSPHRASE;
    const fingerprint = env.LINUX_SIGNING_FINGERPRINT?.toUpperCase();
    if (!key?.startsWith("-----BEGIN PGP PRIVATE KEY BLOCK-----") || !key.endsWith("-----END PGP PRIVATE KEY BLOCK-----"))
        throw new Error("LINUX_SIGNING_KEY must contain an armored private key.");
    if (!passphrase || /[\r\n\0]/.test(passphrase))
        throw new Error("LINUX_SIGNING_PASSPHRASE must contain a single nonempty line.");
    if (!fingerprint || !/^[A-F0-9]{40}$/.test(fingerprint))
        throw new Error("LINUX_SIGNING_FINGERPRINT must contain the full 40-digit signing fingerprint.");

    const artifacts = path.resolve(directory, "artifacts"), manifest = path.resolve(directory, "manifest");
    const sums = path.join(manifest, "SHA256SUMS");
    if (![artifacts, manifest].every(dir => fs.lstatSync(dir).isDirectory()) || !fs.lstatSync(sums).isFile())
        throw new Error("Expected release directories and a regular SHA256SUMS file.");
    const files = [...filenames(version).slice(1).map(name => path.join(artifacts, name)), sums];
    const names = files.map(file => path.basename(file) + ".asc");
    if (fs.readdirSync(manifest).some(name => names.includes(name)))
        throw new Error("Refusing to overwrite an existing Linux signature.");
    const expected = await checksums(artifacts, version);
    if (fs.statSync(sums).size !== Buffer.byteLength(expected) || fs.readFileSync(sums, "utf8") !== expected)
        throw new Error("SHA256SUMS does not match the release downloads.");

    // Only expose signatures once every file has passed verification.
    const signatures = signFiles(files, key, passphrase, fingerprint);
    names.forEach((name, i) => fs.writeFileSync(path.join(manifest, name), signatures[i], { flag: "wx" }));
}

if (require.main === module) signLinux().then(() => {
    console.log("Signed and verified four Linux downloads and SHA256SUMS.");
}).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

module.exports = { signLinux };
