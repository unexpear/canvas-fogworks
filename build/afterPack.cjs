/**
 * @module afterPack
 * @description Remove Electron's inherited company name from the unsigned Windows editor.
 */
const { readFile, writeFile } = require("node:fs/promises");
const path = require("node:path");
const { NtExecutable, NtExecutableResource, Resource } = require("resedit");

module.exports = async function afterPack({ electronPlatformName, appOutDir, packager }) {
    if (electronPlatformName !== "win32") return;

    // electron-builder 26 runs this after the rename and ASAR integrity update.
    // Its later version and icon edits leave CompanyName alone without an author.
    // An explicit company would also be written into the NSIS installer.
    const { productFilename, companyName } = packager.appInfo;
    if (companyName) throw new Error("Windows packaging requires an unset company name.");
    if (packager.config) {
        await require("./gameInstallerTools.cjs")(path.join(appOutDir, "resources", "game-installer"));
    }
    const file = path.join(appOutDir, `${productFilename}.exe`);
    // The default parser rejects signed files, so this cannot strip a signature.
    const executable = NtExecutable.from(await readFile(file));
    const resources = NtExecutableResource.from(executable);
    let changed = false;
    for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
        const languages = info.getAllLanguagesForStringValues()
            .filter(lang => Object.hasOwn(info.getStringValues(lang), "CompanyName"));
        if (!languages.length) continue;
        for (const lang of languages) info.removeStringValue(lang, "CompanyName");
        info.outputToResourceEntries(resources.entries);
        changed = true;
    }
    if (!changed) return;
    resources.outputResource(executable);
    await writeFile(file, Buffer.from(executable.generate()));
};
