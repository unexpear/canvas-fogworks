/**
 * @module release
 * @description Stamp a disposable checkout from a version tag and verify the five release assets.
 */
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");

function versionFromTag(tag) {
    const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(alpha|beta|rc)\.(0|[1-9]\d*))?$/.exec(tag);
    // A Windows VERSIONINFO component is an unsigned 16-bit integer.
    if (!match || match[0] !== tag || match.slice(1, 4).some(n => Number(n) > 65535)) {
        throw new Error("Expected a tag like v1.2.3 or v1.2.3-rc.1 with version components up to 65535.");
    }
    return tag.replace(/^v/, "");
}

function stamp(root, version) {
    for (const file of ["package.json", "package-lock.json"]) {
        const target = path.join(root, file);
        const metadata = JSON.parse(fs.readFileSync(target, "utf8"));
        metadata.version = version;
        if (file === "package-lock.json") metadata.packages[""].version = version;
        fs.writeFileSync(target, JSON.stringify(metadata, null, 2) + "\n");
    }
}

function filenames(version) {
    return [
        `Canvas-Fogworks-Setup-${version}.exe`,
        `canvas-fogworks_${version}_amd64.deb`,
        `canvas-fogworks-${version}-1-x86_64.pkg.tar.zst`,
        `Canvas-Fogworks-${version}-x86_64.tar.zst`,
        `Canvas-Fogworks-${version}-x86_64.AppImage`
    ];
}

async function checksums(directory, version) {
    const names = filenames(version);
    const actual = fs.readdirSync(directory);
    if (actual.length !== names.length || names.some(name => !actual.includes(name))) {
        throw new Error(`Expected exactly five release files for ${version}, found ${actual.join(", ")}`);
    }
    const lines = [];
    for (const name of names) {
        const file = path.join(directory, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size === 0) throw new Error(`Invalid release file: ${name}`);
        const hash = createHash("sha256");
        for await (const bytes of fs.createReadStream(file)) hash.update(bytes);
        lines.push(`${hash.digest("hex")}  ${name}\n`);
    }
    return lines.join("");
}

/** Bind the exact notes, optional signatures and checksums to an output of the
 * verification job. A modified or incomplete manifest must never reach GitHub. */
function readManifest(directory, version, signed) {
    const entries = fs.readdirSync(directory);
    const names = ["NOTES.md","SHA256SUMS"];
    if (signed) names.push(...[...filenames(version).slice(1),"SHA256SUMS"].map(name => name + ".asc"));
    if (entries.length !== names.length || !names.every(name => entries.includes(name)))
        throw new Error("Unexpected or incomplete release manifest.");
    const hash = createHash("sha256");
    const files = new Map();
    for (const name of names) {
        const file = path.join(directory,name), stat = fs.lstatSync(file);
        if (!stat.isFile() || !stat.size || stat.size > 128 * 1024) throw new Error("Invalid manifest file " + name);
        const bytes = fs.readFileSync(file);
        hash.update(name + "\0" + bytes.length + "\0").update(bytes);
        files.set(name,bytes);
    }
    return { files, digest:hash.digest("hex") };
}

function signingPolicy(env) {
    const published = env.GITHUB_EVENT_NAME === "push";
    function signed(platform, pin, length) {
        const enabled = (env[platform + "_SIGNING_ENABLED"] || "false").toLowerCase();
        const status = env[platform + "_SIGNED"];
        if (!["true","false"].includes(enabled) || status !== String(published && enabled === "true"))
            throw new Error("Unexpected " + platform + " signing status. Check the signing configuration.");
        if (status !== "true") return;
        if (!pin || pin.length !== length || !/^[0-9a-f]+$/i.test(pin))
            throw new Error("Missing or invalid " + platform + " signing fingerprint.");
        return pin.toUpperCase();
    }
    const windows = signed("WINDOWS",env.WINDOWS_CERTIFICATE_SHA256,64);
    const linux = signed("LINUX",env.LINUX_SIGNING_FINGERPRINT,40);
    const lines = [
        windows ? "Windows uses Authenticode with certificate SHA-256 `" + windows + "`." : "The Windows installer has no Authenticode signature.",
        linux ? "Linux downloads and `SHA256SUMS` have detached OpenPGP signatures (`.asc`). Verify signing fingerprint `" + linux + "` against a trusted source."
            : "Linux downloads have no detached OpenPGP signatures."
    ];
    if (published) lines.push("Check the signed build provenance for a package or `SHA256SUMS` with `gh attestation verify FILE --repo " +
        env.GITHUB_REPOSITORY + " --source-ref refs/tags/" + env.RELEASE_TAG + "`.");
    return { linux:!!linux, text:lines.join("\n\n") };
}

function writeNotes(version, signing) {
    const notes = fs.readFileSync("build/release-notes.md","utf8");
    fs.writeFileSync("release/manifest/NOTES.md",notes.replaceAll("@VERSION@",version).replace("@SIGNING@",signing));
}

async function main(command) {
    const version = versionFromTag(process.env.RELEASE_TAG);
    const directory = "release/artifacts";
    switch (command) {
        case "stamp":
            stamp(process.cwd(), version);
            break;
        case "windows":
            fs.mkdirSync(directory, { recursive: true });
            fs.copyFileSync(`release/Canvas Fogworks Setup ${version}.exe`, path.join(directory, filenames(version)[0]));
            break;
        case "verify": {
            const sums = await checksums(directory, version);
            fs.mkdirSync("release/manifest", { recursive: true });
            fs.writeFileSync("release/manifest/SHA256SUMS", sums);
            writeNotes(version,"Local verification only. Signing has not been checked.");
            fs.appendFileSync(process.env.GITHUB_OUTPUT, `version=${version}\n`);
            break;
        }
        case "seal": {
            const policy = signingPolicy(process.env);
            writeNotes(version,policy.text);
            const manifest = readManifest("release/manifest",version,policy.linux);
            fs.appendFileSync(process.env.GITHUB_OUTPUT, `digest=${manifest.digest}\n`);
            break;
        }
        default: throw new Error("Expected stamp, windows, verify or seal");
    }
}

if (require.main === module) main(process.argv[2]).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

module.exports = { versionFromTag, stamp, filenames, checksums, signingPolicy, readManifest };
