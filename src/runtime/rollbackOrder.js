/**
 * @module rollbackOrder
 * @description Sign and verify a one-way withdrawal of one monitored release. The local operator and desktop player share the wire format.
 */
const { createPublicKey, sign, verify } = require("node:crypto");

function message(id) {
    if (typeof id !== "string" || !/^[0-9a-f]{64}$/.test(id)) throw new Error("Invalid rollout ID.");
    // Distinguish this authorization from an update announcement or any other signed JSON.
    return Buffer.from("canvas-fogworks-withdraw-release-v1\n" + id + "\n", "ascii");
}

function signRollback(privateKey, id) {
    if (privateKey?.asymmetricKeyType !== "ed25519") throw new Error("Choose an Ed25519 game update signing key.");
    return sign(null, message(id), privateKey).toString("base64");
}

function verifyRollback(publicKey, id, signature) {
    if (typeof publicKey !== "string" || typeof signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
    try {
        const key = createPublicKey({ key: Buffer.from(publicKey, "base64"), format: "der", type: "spki" });
        const bytes = Buffer.from(signature, "base64");
        return key.asymmetricKeyType === "ed25519" && bytes.toString("base64") === signature &&
            verify(null, message(id), key, bytes);
    } catch { return false; }
}

async function writeRollbackOrder(file, privateKey, id) {
    const order = { id, signature: signRollback(privateKey, id) };
    try {
        await require("node:fs/promises").writeFile(file, JSON.stringify(order) + "\n",
            { flag: "wx", mode: 0o600, flush: true });
    } catch (error) {
        if (error.code === "EEXIST") throw new Error("This file already exists. Choose a new rollback order filename.");
        throw error;
    }
    return order;
}

module.exports = { signRollback, verifyRollback, writeRollbackOrder };
