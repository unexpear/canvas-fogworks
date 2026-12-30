/**
 * @module package-game
 * @description Builds a standalone 3D game in a new directory with save checks, native players and per-user installers.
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
function desktopTarget(host, cook) {
    const target = host === "win32" ? "windows" : host === "linux" ? "linux" : null;
    if (!target) throw new Error("--desktop requires a Windows or Linux host.");
    if (cook && cook.target !== target) {
        throw new Error(`--desktop on this host requires the ${target} preset, a matching custom target or original assets.`);
    }
    return target;
}
async function packageGame(project, destination, desktopOrOptions = false) {
    const options = desktopOrOptions && typeof desktopOrOptions === "object" ? desktopOrOptions : { desktop: desktopOrOptions === true };
    if (options.worldPartition && !options.stream) throw new Error("World-partition cells require --stream.");
    const native = options.desktop || options.installer ? desktopTarget(process.platform, options.cook) : null;
    if ((options.publish || options.rollout !== undefined) && (!options.branding?.updates || !options.updateFrom || !options.signingKey)) {
        throw new Error("Publishing or staged rollout requires a feed preset, --update-from and --sign-key.");
    }
    return withExporter((exporter, root) => writeGame(project, options, native, root, path.resolve(destination), exporter));
}
async function withExporter(run) {
    const root = path.resolve(__dirname, "..");
    // Only run the exporter from private scratch space. Validate icons before
    // claiming the destination so a bad preset can be corrected and retried.
    const scratch = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "fogworks-collector-"));
    const collector = path.join(scratch, "collector.cjs");
    try {
        await build({ entryPoints: [path.join(root, "src/electron/GamePackager.ts")], bundle: true,
            platform: "node", format: "cjs", target: "node22", outfile: collector });
        return await run(require(collector), root);
    } finally {
        delete require.cache[collector];
        fs.rmSync(scratch, { recursive: true, force: true });
    }
}

async function writeGame(project, options, native, root, output, exporter) {
    const { collectGamePackage, externalizePackageStreams, attachWorldPartition, game3DHtml, GameBuildCache,
        buildGameProvenance, desktopIdentity, validateGameBranding, brandWindowsExecutable, checkSaveFile, createGameInstaller, prepareGameUpdate } = exporter;
    const branding = validateGameBranding(options.branding);
    const identity = desktopIdentity(branding);
    // No deletion or reuse. An existing path (including a link) fails before any build writes.
    fs.mkdirSync(output);
    const stage = path.join(output, "app");
    // CLI builds cache by default. Programmatic callers can opt in with a private
    // cache directory, leaving tests and one-off tooling isolated from the user.
    const cache = options.cache === false || (!options.cache && !options.cacheDirectory)
        ? undefined : new GameBuildCache(options.cacheDirectory);
    if (cache) {
        try {
            cache.stats.unavailable = !cacheOutsideOutput(cache.directory, output) ||
                (options.publish?.kind === "folder" && !cacheOutsideOutput(cache.directory, options.publish.directory));
        }
        catch { cache.stats.unavailable = true; }
    }
    const file = fs.realpathSync.native(project);
    if (fs.statSync(file).size > 20_000_000) throw new Error("Entry project exceeds 20MB.");
    let serialized = await collectGamePackage(file, fs.readFileSync(file, "utf8"), {
        fontsDirectory: options.fontsDirectory, cache, cook: options.cook,
        onCook: options.onCook ?? (summary => console.log(summary)),
        onUnusedAssets: (level, ids) => console.log(`${level} skipped ${ids.length} unused 3D asset${ids.length === 1 ? "" : "s"}.`)
    });
    let chunks = [];
    if (options.stream) ({ serialized, chunks } = externalizePackageStreams(serialized));
    if (options.worldPartition) serialized = attachWorldPartition(serialized, options.worldPartition);
    let update, publication;
    const buildData = { mode: "3d", serialized, chunks };
    try {
        if (options.publish) publication = await exporter.publicationOptions(branding.updates, options.publish, output, options.signingKey);
        if (options.updateFrom) update = await prepareGameUpdate(buildData, branding, options.updateFrom, {
            signingKey: options.signingKey, incremental: options.incremental, rollout: options.rollout
        });
        for (const previous of options.checkSaves ?? []) {
            const report = await checkSaveFile(buildData, previous);
            console.log(`Checked ${previous} (${report.fromGameId} → ${report.gameId}). ${report.messages.join(" ")}`);
            if (!report.compatible) throw new Error("Save compatibility check failed. No game was exported.");
        }
    } catch (error) {
        // Remove only the still-empty directory we claimed above.
        try { fs.rmdirSync(output); } catch { /* Another writer may now own files there. */ }
        throw error;
    }
    fs.mkdirSync(stage);
    if (chunks.length) {
        const directory = path.join(stage, "streams");
        fs.mkdirSync(directory);
        for (const chunk of chunks) {
            if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(chunk.id)) throw new Error("Invalid package stream id.");
            fs.writeFileSync(path.join(directory, `${chunk.id}.bin`), chunk.bytes, { flag: "wx" });
        }
    }
    const player = await build({ entryPoints: [path.join(root, "src/player3d/index.ts")], bundle: true,
        platform: "browser", format: "iife", target: "es2020", minify: true, write: false });
    const provenance = await buildGameProvenance(serialized,
        { appVersion: require(path.join(root, "package.json")).version, sourceRevision: sourceRevision(root) }, cache);
    fs.writeFileSync(path.join(stage, "game.html"), game3DHtml(serialized, Buffer.from(player.outputFiles[0].contents), provenance, branding), { flag: "wx" });
    fs.writeFileSync(path.join(output, "game.cfgame.json"), serialized, { flag: "wx" });
    fs.writeFileSync(path.join(output, "game.provenance.json"), `${JSON.stringify(provenance, null, 2)}\n`, { flag: "wx" });
    await build({ entryPoints: [path.join(root, "src/player3d/desktopMain.js")], bundle: true,
        platform: "node", format: "cjs", target: "node22", external: ["electron"], outfile: path.join(stage, "main.cjs") });
    await build({ entryPoints: [path.join(root, "src/player3d/progressPreload.js")], bundle: true,
        platform: "node", format: "cjs", target: "node22", external: ["electron"], outfile: path.join(stage, "progressPreload.js") });
    if (branding?.icon) fs.writeFileSync(path.join(stage, "icon.png"), Buffer.from(branding.icon, "base64"), { flag: "wx" });
    fs.writeFileSync(path.join(stage, "package.json"), JSON.stringify({ ...identity, gameMode: "3d",
        ...(branding?.updates && { updateFeed: branding.updates }),
        private: true, description: "Standalone Canvas Fogworks 3D game", main: "main.cjs" }, null, 2), { flag: "wx" });
    if (native) {
        const { build: pack, Platform } = require("electron-builder");
        let launcher;
        const platform = native === "linux" ? Platform.LINUX : Platform.WINDOWS;
        await pack({ projectDir: stage, targets: platform.createTarget("dir"), publish: "never",
            config: { extends: null, appId: "com.canvasfogworks.game", productName: identity.productName,
                electronVersion: require("electron/package.json").version, asar: true, npmRebuild: false,
                directories: { output: path.join(output, "desktop") }, files: ["main.cjs", "progressPreload.js", "game.html", "package.json", "icon.png", "streams/**/*"],
                linux: { executableName: identity.name },
                async afterPack({ electronPlatformName, appOutDir, packager }) {
                    launcher = path.join(appOutDir, electronPlatformName === "win32"
                        ? packager.appInfo.productFilename + ".exe" : identity.name);
                    if (electronPlatformName === "win32") {
                        fs.writeFileSync(launcher, brandWindowsExecutable(fs.readFileSync(launcher), branding));
                    }
                },
                win: { signAndEditExecutable: false }, forceCodeSigning: false } });
        if (options.installer) {
            const compiler = native === "windows" ? await require("app-builder-lib/out/toolsets/windows").getMakeNsisPath() : undefined;
            const setup = await createGameInstaller(output, launcher, { mode: "3d", branding }, compiler);
            console.log(`Game installer: ${setup}`);
        }
    }
    if (update) {
        for (const { filename, bytes } of update.files) {
            const file = path.join(output, filename);
            fs.writeFileSync(file, bytes, { flag: "wx" });
            console.log("Game update: " + file);
        }
        if (publication) {
            console.log(update.summary);
            try { console.log(await exporter.publishGameUpdate(update, branding.updates, publication)); }
            catch (error) {
                throw new Error("Local export saved. Publishing failed. " + error.message +
                    " Retry the signed JSON with npm run game:publish.");
            }
        } else console.log(update.message);
    }
    if (cache) {
        console.log(cache.summary());
        options.onCache?.({ ...cache.stats });
    } else if (options.cache === false) console.log("Build cache disabled");
    console.log(`Game ID: ${provenance.manifestSha256}`);
    console.log(`Game output: ${output}`);
    return output;
}
function loadPreset(value) {
    // Node 24 reads this dependency-free TypeScript module directly, keeping
    // command-line validation identical to the renderer before creating any output.
    const { BUILTIN_PRESETS, PRESET_FILE_LIMIT, readExportPreset } = require("../src/core/export/ExportPresets.ts");
    if (Object.hasOwn(BUILTIN_PRESETS, value)) return BUILTIN_PRESETS[value];
    if (!/\.json$/i.test(value)) throw new Error("Choose source, web, windows, linux or a preset JSON file.");
    const fd = fs.openSync(value, "r");
    try {
        const stat = fs.fstatSync(fd);
        if (!stat.isFile() || stat.size > PRESET_FILE_LIMIT) throw new Error("Expected a preset of 8 KiB plus the optional game icon.");
        const bytes = Buffer.alloc(stat.size + 1);
        let length = 0;
        while (length < bytes.length) {
            const count = fs.readSync(fd, bytes, length, bytes.length - length, null);
            if (!count) break;
            length += count;
        }
        if (length !== stat.size) throw new Error("The preset changed during the read.");
        return readExportPreset(new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, length)));
    } finally { fs.closeSync(fd); }
}
function channelBranding(branding, channel) {
    if (channel === undefined) return branding;
    if (!branding?.updates) throw new Error("Choose a preset with update channels.");
    const { selectUpdateChannel } = require("../src/core/export/ExportPresets.ts");
    return { ...branding, updates: selectUpdateChannel(branding.updates, channel) };
}

function parsePackageArgs(argv) {
    const checkSaves = [];
    let signingKey, channel, publish, rollout, monitor, resume, fullOnly = false;
    let project, destination, installer, updateFrom, desktop = false, stream, fontsDirectory, worldPartition, cache, cacheDirectory, preset;
    for (let index = 0; index < argv.length; index++) {
        const arg = argv[index];
        if (arg === "--desktop") desktop = true;
        else if (arg === "--installer" || arg === "--unpacked") {
            desktop = true;
            installer = arg === "--installer";
        }
        else if (arg === "--full-only") fullOnly = true;
        else if (arg === "--auto-resume") {
            if (resume) throw new Error("Choose only one automatic resume policy.");
            resume = require("../src/core/export/GameRollout.ts").parseResumeFlag(argv[++index] || "");
        }
        else if (arg === "--monitor") {
            if (monitor) throw new Error("Choose only one monitoring policy.");
            monitor = require("../src/core/export/GameRollout.ts").parseMonitorFlag(argv[++index] || "");
        }
        else if (arg === "--rollout") {
            if (rollout) throw new Error("Choose only one rollout schedule.");
            const value = argv[++index];
            if (!value || value.startsWith("--")) throw new Error("Missing rollout schedule.");
            rollout = require("../src/core/export/GameRollout.ts").parseRolloutFlag(value);
        }
        else if (arg === "--channel") {
            if (channel) throw new Error("Choose only one update channel.");
            channel = argv[++index];
            if (!channel || channel.startsWith("--")) throw new Error("Missing update channel.");
        }
        else if (arg === "--publish" || arg === "--publish-dir") {
            if (publish) throw new Error("Choose only one publishing destination.");
            publish = { kind: "https" };
            if (arg === "--publish-dir") {
                const directory = argv[++index];
                if (!directory || directory.startsWith("--")) throw new Error("Missing publishing directory.");
                publish = { kind: "folder", directory };
            }
        }
        else if (arg === "--sign-key") {
            if (signingKey) throw new Error("Choose only one signing key.");
            signingKey = argv[++index];
            if (!signingKey || signingKey.startsWith("--")) throw new Error("Missing signing key file.");
        }
        else if (arg === "--update-from") {
            if (updateFrom) throw new Error("Choose only one previous game build per update.");
            updateFrom = argv[++index];
            if (!updateFrom || updateFrom.startsWith("--")) throw new Error("Missing previous game build or ID.");
        }
        else if (arg === "--check-save") {
            const file = argv[++index];
            if (!file || file.startsWith("--")) throw new Error("Missing save or previous build file.");
            checkSaves.push(file);
        }
        else if (arg === "--stream" || arg === "--inline") stream = arg === "--stream";
        else if (arg === "--cache" || arg === "--no-cache") cache = arg === "--cache";
        else if (arg === "--preset") {
            const value = argv[++index];
            if (!value || value.startsWith("--")) throw new Error("Missing export preset.");
            if (preset) throw new Error("Choose only one export preset.");
            preset = loadPreset(value);
        }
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
    if ((fullOnly || signingKey) && !updateFrom) throw new Error("--sign-key and --full-only require --update-from.");
    const branding = channelBranding(preset?.branding, channel);
    if (resume && !monitor) throw new Error("Automatic resume requires --monitor.");
    if (resume) monitor.resume = resume;
    if (monitor && !rollout) throw new Error("Monitoring requires --rollout.");
    if (monitor) rollout.monitor = monitor;
    if ((publish || rollout) && (!branding?.updates || !updateFrom || !signingKey)) {
        throw new Error("Publishing or staged rollout requires a feed preset, --update-from and --sign-key.");
    }
    installer ??= preset?.installer ?? false;
    return { project, destination, desktop: desktop || installer, ...(installer && { installer }),
        ...(updateFrom && { updateFrom }), ...(fullOnly && { incremental: false }), ...(signingKey && { signingKey }),
        ...(checkSaves.length && { checkSaves }), stream: stream ?? preset?.stream ?? false, fontsDirectory, worldPartition,
        cache: cache ?? preset?.cache ?? true, cacheDirectory, ...(branding && { branding }), ...(publish && { publish }),
        ...(rollout && { rollout }), ...(preset?.cook && { cook: { ...preset.cook } }) };
}
if (require.main === module) {
    try {
        const options = parsePackageArgs(process.argv.slice(2));
        packageGame(options.project, options.destination, options).catch(error => { console.error(error); process.exitCode = 1; });
    } catch (error) {
        console.error(`${error.message}\nUsage: npm run package:game -- "entry.vde" "NEW output directory" [--preset source|web|windows|linux|file.json] [--desktop] [--installer|--unpacked] [--check-save file] [--update-from previous-file|game-id [--full-only] [--sign-key private.cfkey] [--rollout 10,100@2027-01-03T16:00Z [--monitor 20,10 [--auto-resume 60,1]]] [--publish|--publish-dir site-root]] [--channel name] [--stream|--inline] [--fonts directory] [--world-partition declaration.json] [--cache|--no-cache] [--cache-dir directory]`);
        process.exitCode = 1;
    }
}
module.exports = { packageGame, parsePackageArgs, desktopTarget, loadPreset, withExporter, channelBranding };
