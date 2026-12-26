/**
 * @module package-game
 * @description Builds a standalone 3D game in a new output directory; optional unsigned Windows unpacked executable, never the editor installer.
 */
const fs = require("fs"), path = require("path"), { build } = require("esbuild");

function sourceRevision(root) {
    try {
        const value = require("child_process").execSync("git rev-parse HEAD", {
            cwd: root, stdio: ["ignore", "pipe", "ignore"], encoding: "utf8"
        }).trim();
        return /^[0-9a-f]{7,64}$/.test(value) ? value : null;
    } catch { return null; }
}
/** Check the nearest existing ancestor before creating any cache directories.
 * Real paths cover junctions and Windows short names as well as ordinary paths. */
function cacheOutsideOutput(directory, output) {
    const target = fs.realpathSync.native(output);
    let current = directory;
    while (!fs.existsSync(current)) {
        const parent = path.dirname(current);
        if (parent === current) return false;
        current = parent;
    }
    const resolved = path.resolve(fs.realpathSync.native(current), path.relative(current, directory));
    const nested = (base, child) => {
        const relative = path.relative(base, child);
        return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
    };
    return !nested(target, resolved) && !nested(resolved, target);
}
async function packageGame(project, destination, desktopOrOptions = false) {
    const options = desktopOrOptions && typeof desktopOrOptions === "object" ? desktopOrOptions : { desktop: desktopOrOptions === true };
    if (options.worldPartition && !options.stream) throw new Error("World-partition cells require --stream.");
    const root = path.resolve(__dirname, ".."), output = path.resolve(destination);
    // No deletion or reuse: an existing path (including a link) fails before any build writes.
    fs.mkdirSync(output);
    const stage = path.join(output, "app"); fs.mkdirSync(stage);
    const collector = path.join(output, "collector.cjs");
    await build({ entryPoints: [path.join(root, "src/electron/GamePackageExport.ts")], bundle: true,
        platform: "node", format: "cjs", target: "node22", outfile: collector });
    const { collectGamePackage, externalizePackageStreams, attachWorldPartition, game3DHtml, GameBuildCache, buildGameProvenance } = require(collector);
    // CLI builds cache by default. Programmatic callers can opt in with a private
    // cache directory, leaving tests and one-off tooling isolated from the user.
    const cache = options.cache === false || (!options.cache && !options.cacheDirectory)
        ? undefined : new GameBuildCache(options.cacheDirectory);
    if (cache) {
        try { cache.stats.unavailable = !cacheOutsideOutput(cache.directory, output); }
        catch { cache.stats.unavailable = true; }
    }
    const file = fs.realpathSync.native(project);
    if (fs.statSync(file).size > 20_000_000) throw new Error("Entry project exceeds 20MB.");
    let serialized = await collectGamePackage(file, fs.readFileSync(file, "utf8"), {
        fontsDirectory: options.fontsDirectory, cache,
        onUnusedAssets: (level, ids) => console.log(`${level} skipped ${ids.length} unused 3D asset${ids.length === 1 ? "" : "s"}.`)
    });
    if (options.stream) {
        const split = externalizePackageStreams(serialized);
        serialized = split.serialized;
        if (split.chunks.length) {
            const chunks = path.join(stage, "streams");
            fs.mkdirSync(chunks);
            for (const chunk of split.chunks) {
                if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(chunk.id)) throw new Error("Invalid package stream id.");
                fs.writeFileSync(path.join(chunks, `${chunk.id}.bin`), chunk.bytes, { flag: "wx" });
            }
        }
    }
    if (options.worldPartition) serialized = attachWorldPartition(serialized, options.worldPartition);
    const player = await build({ entryPoints: [path.join(root, "src/player3d/index.ts")], bundle: true,
        platform: "browser", format: "iife", target: "es2020", minify: true, write: false });
    const provenance = await buildGameProvenance(serialized,
        { appVersion: require(path.join(root, "package.json")).version, sourceRevision: sourceRevision(root) }, cache);
    fs.writeFileSync(path.join(stage, "game.html"), game3DHtml(serialized, Buffer.from(player.outputFiles[0].contents), provenance), { flag: "wx" });
    fs.writeFileSync(path.join(output, "game.cfgame.json"), serialized, { flag: "wx" });
    fs.writeFileSync(path.join(output, "game.provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`, { flag: "wx" });
    await build({ entryPoints: [path.join(root, "src/player3d/desktopMain.js")], bundle: true,
        platform: "node", format: "cjs", target: "node22", external: ["electron"], outfile: path.join(stage, "main.cjs") });
    await build({ entryPoints: [path.join(root, "src/player3d/progressPreload.js")], bundle: true,
        platform: "node", format: "cjs", target: "node22", external: ["electron"], outfile: path.join(stage, "progressPreload.js") });
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({ name: "canvas-fogworks-game", version: "0.0.1",
        private: true, description: "Standalone Canvas Fogworks 3D game", main: "main.cjs" }, null, 2), { flag: "wx" });
    // This file was generated by this invocation at an exclusively created path.
    fs.unlinkSync(collector);
    if (options.desktop) {
        if (process.platform !== "win32") throw new Error("Executable packaging currently supports Windows only.");
        const { build: pack, Platform } = require("electron-builder");
        await pack({ projectDir: stage, targets: Platform.WINDOWS.createTarget("dir"), publish: "never",
            config: { extends: null, appId: "com.canvasfogworks.game", productName: "Canvas Fogworks Game",
                electronVersion: require("electron/package.json").version, asar: true, npmRebuild: false,
                directories: { output: path.join(output, "desktop") }, files: ["main.cjs", "progressPreload.js", "game.html", "package.json", "streams/**/*"],
                win: { signAndEditExecutable: false }, forceCodeSigning: false } });
    }
    if (cache) {
        console.log(cache.summary());
        options.onCache?.({ ...cache.stats });
    } else if (options.cache === false) console.log("Build cache disabled");
    console.log(`Game output: ${output}`);
    return output;
}
function parsePackageArgs(argv) {
    let project, destination, desktop = false, stream = false, fontsDirectory, worldPartition, cache = true, cacheDirectory;
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === "--desktop") desktop = true;
        else if (arg === "--stream") stream = true;
        else if (arg === "--no-cache") cache = false;
        else if (arg === "--cache-dir") {
            cacheDirectory = argv[++index];
            if (!cacheDirectory || cacheDirectory.startsWith("--")) throw new Error("Missing build cache directory.");
        }
        else if (arg === "--world-partition") {
            const file = argv[++index];
            if (!file || file.startsWith("--")) throw new Error("Missing world-partition declaration.");
            const text = fs.readFileSync(file, "utf8");
            if (Buffer.byteLength(text) > 1024 * 1024) throw new Error("World-partition declaration exceeds 1MB.");
            worldPartition = JSON.parse(text);
        }
        else if (arg === "--fonts") {
            fontsDirectory = argv[++index];
            if (!fontsDirectory || fontsDirectory.startsWith("--")) throw new Error("Missing font directory.");
        } else if (arg.startsWith("--")) throw new Error(`Unknown option ${arg}.`);
        else if (!project) project = arg;
        else if (!destination) destination = arg;
        else throw new Error("Too many arguments.");
    }
    if (!project || !destination) throw new Error("Missing project or output directory.");
    return { project, destination, desktop, stream, fontsDirectory, worldPartition, cache, cacheDirectory };
}
if (require.main === module) {
    try {
        const options = parsePackageArgs(process.argv.slice(2));
        packageGame(options.project, options.destination, options).catch(error => { console.error(error); process.exitCode = 1; });
    } catch (error) {
        console.error(`${error.message}\nUsage: npm run package:game -- "entry.vde" "NEW output directory" [--desktop] [--stream] [--fonts directory] [--world-partition declaration.json] [--no-cache] [--cache-dir directory]`);
        process.exitCode = 1;
    }
}
module.exports = { packageGame, parsePackageArgs };
