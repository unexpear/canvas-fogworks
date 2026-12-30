/**
 * @module publish-game
 * @description Verify and publish an existing signed desktop release without rebuilding or accessing a private key.
 */
const { withExporter, loadPreset, channelBranding } = require("./package-game");

async function publishGame(argv) {
    const [file, ...flags] = argv;
    if (!file || file.startsWith("--")) throw new Error("Choose the signed announcement JSON.");
    const options = new Map();
    for (let i = 0; i < flags.length; i += 2) {
        const flag = flags[i], value = flags[i + 1];
        if (!["--preset", "--channel", "--publish-dir"].includes(flag) || options.has(flag) || !value || value.startsWith("--")) {
            throw new Error("Invalid or repeated publishing option.");
        }
        options.set(flag, value);
    }
    if (!options.has("--preset")) throw new Error("Supply the matching preset with --preset.");
    const branding = channelBranding(loadPreset(options.get("--preset")).branding, options.get("--channel"));
    if (!branding?.updates) throw new Error("Choose a preset with automatic game updates.");
    const directory = options.get("--publish-dir");
    const target = directory ? { kind: "folder", directory } : { kind: "https" };
    return withExporter(exporter => exporter.publishExportedUpdate(file, branding, target));
}

if (require.main === module) publishGame(process.argv.slice(2)).then(message => console.log(message), error => {
    console.error(error.message + "\nUsage: npm run game:publish -- announcement.json --preset file.json [--channel name] [--publish-dir site-root]");
    process.exitCode = 1;
});

module.exports = { publishGame };
