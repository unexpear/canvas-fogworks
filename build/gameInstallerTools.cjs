/**
 * @module gameInstallerTools
 * @description Stage the Windows NSIS compiler and zlib stubs from electron-builder for offline game exports.
 */
const fs = require("node:fs/promises");
const path = require("node:path");

module.exports = async function stageGameInstallerTools(destination) {
    const { getMakeNsisPath } = require("app-builder-lib/out/toolsets/windows");
    const { env } = await getMakeNsisPath();
    const files = ["COPYING", "Plugins/x86-unicode/System.dll", "Bin/makensis.exe", "Bin/zlib1.dll", "Stubs/zlib-x86-ansi", "Stubs/zlib-x86-unicode", "Stubs/uninst",
        "Contrib/Graphics/Icons/modern-install.ico", "Contrib/Graphics/Icons/modern-uninstall.ico"];
    for (const file of files) {
        await fs.mkdir(path.dirname(path.join(destination, file)), { recursive: true });
        await fs.copyFile(path.join(env.NSISDIR, file), path.join(destination, file));
    }
};
