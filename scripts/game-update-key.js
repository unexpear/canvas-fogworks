/**
 * @module game-update-key
 * @description Create a private desktop game update key or print its public verification key.
 */
const { createUpdateKey, readUpdateKey, verificationKey } = require("../src/electron/updateKeys");

async function main([action, file, ...extra]) {
    if (!file || extra.length || !["create", "public"].includes(action)) {
        throw new Error("Usage: npm run game:key -- create|public /private/folder/game.cfkey");
    }
    const key = action === "create" ? await createUpdateKey(file) : verificationKey(await readUpdateKey(file));
    console.log("Keep the .cfkey file private and backed up outside project and distribution folders.");
    console.log("Use this public key for branding.updates.publicKey");
    console.log(key);
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
