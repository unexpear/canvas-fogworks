/**
 * @module sign-windows
 * @description Override the unsigned build defaults only for a pinned Windows store certificate.
 */
function signedBuild(thumbprint) {
    if (typeof thumbprint !== "string" || !/^[0-9a-f]{40}$/i.test(thumbprint)) {
        throw new Error("Expected an installed signing certificate thumbprint.");
    }
    return {
        win: ["nsis"], x64: true, publish: "never",
        config: {
            directories: { output: "release" },
            forceCodeSigning: true,
            npmRebuild: false,
            win: {
                signExecutable: true,
                signtoolOptions: {
                    // The SHA-1 thumbprint selects a Windows store entry. Both digests are SHA-256.
                    certificateSha1: thumbprint,
                    signingHashAlgorithms: ["sha256"],
                    rfc3161TimeStampServer: "http://timestamp.digicert.com"
                }
            }
        }
    };
}

if (require.main === module) {
    if (process.platform !== "win32" || process.env.WINDOWS_CERTIFICATE ||
        process.env.WINDOWS_CERTIFICATE_PASSWORD || process.env.ELECTRON_BUILDER_OFFLINE === "true") {
        throw new Error("Run scripts/sign-windows.ps1 on Windows with timestamping enabled.");
    }
    const options = signedBuild(process.argv[2]);
    require("electron-builder").build(options).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

module.exports = { signedBuild };
