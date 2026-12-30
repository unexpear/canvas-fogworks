/**
 * @module updateKeys
 * @description Local signing key management for game authors. Only the public key crosses the editor bridge.
 */
const { generateKeyPairSync, createPublicKey, createPrivateKey } = require("node:crypto");
const { promises: fs } = require("node:fs");
const { readBounded } = require("./readBounded");

function verificationKey(key) {
    return createPublicKey(key).export({ type: "spki", format: "der" }).toString("base64");
}

async function createUpdateKey(file) {
    const { privateKey } = generateKeyPairSync("ed25519");
    const bytes = privateKey.export({ format: "pem", type: "pkcs8" });
    try { await fs.writeFile(file, bytes, { mode: 0o600, flag: "wx", flush: true }); }
    catch (error) {
        if (error.code === "EEXIST") throw new Error("This file already exists. Choose a new filename to keep your original signing key.");
        throw error;
    }
    return verificationKey(privateKey);
}

async function readUpdateKey(file) {
    if (!(await fs.lstat(file)).isFile()) throw new Error("Select a local signing key file.");
    const bytes = await readBounded(file, 4096, "Invalid signing key file.");
    let key;
    try { key = createPrivateKey({ key: bytes, format: "pem" }); }
    catch { throw new Error("Choose an Ed25519 game update signing key."); }
    if (key.asymmetricKeyType !== "ed25519") throw new Error("Choose an Ed25519 game update signing key.");
    return key;
}

module.exports = { createUpdateKey, readUpdateKey, verificationKey };
