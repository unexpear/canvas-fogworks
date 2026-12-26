/**
 * @module build
 * @description Build orchestrator. Emits seven esbuild bundles — the React app, 2D/3D offline players, desktop host and progress bridge,
 * the Electron main process, and the preload script (which must be its own file,
 * because Electron loads it at runtime rather than importing it) — then copies
 * index.html with the bundle injected.
 *
 * `npm run dist` also packages an installer; `--watch` rebuilds on change.
 */

const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const watch = process.argv.includes("--watch");
const launchElectron = process.argv.includes("--electron");

const rootDir = path.join(__dirname, "..");
const srcDir = path.join(rootDir, "src");
const distDir = path.join(rootDir, "dist");
const distAppDir = path.join(distDir, "app");
const distElectronDir = path.join(distDir, "electron");
const htmlSrc = path.join(srcDir, "app", "index.html");
const mainSrc = path.join(srcDir, "electron", "main.js");
const preloadSrc = path.join(srcDir, "electron", "preload.js");

function licenses(...files) {
    const text = files.map(file => fs.readFileSync(path.join(rootDir, "node_modules", file), "utf8")).join("\n");
    return { js: "/*!\n" + text + "\n*/" };
}

function copyHtml() {
    let html = fs.readFileSync(htmlSrc, "utf-8");
    html = html.replace(/<\/body>/i, '    <script src="bundle.js"></script>\n</body>');
    fs.writeFileSync(path.join(distAppDir, "index.html"), html);
}

async function build() {
    if (fs.existsSync(distDir)) {
        fs.rmSync(distDir, { recursive: true });
    }
    fs.mkdirSync(distAppDir, { recursive: true });
    fs.mkdirSync(distElectronDir, { recursive: true });

    if (process.platform === "win32") {
        await require("../build/gameInstallerTools.cjs")(path.join(distDir, "game-installer"));
    }

    const appCtx = await esbuild.context({
        entryPoints: [path.join(srcDir, "app", "index.tsx")],
        bundle: true,
        outfile: path.join(distAppDir, "bundle.js"),
        format: "iife",
        platform: "browser",
        target: "es2020",
        jsx: "automatic",
        define: {
            "process.env.NODE_ENV": '"production"'
        },
        minify: true,
        sourcemap: false
    });

    const electronCtx = await esbuild.context({
        entryPoints: [mainSrc],
        banner: licenses("meshoptimizer/LICENSE.md", "resedit/LICENSE", "pe-library/LICENSE"),
        bundle: true,
        outfile: path.join(distElectronDir, "main.js"),
        platform: "node",
        target: "node18",
        format: "cjs",
        sourcemap: false,
        external: ["electron"]
    });

    // The preload script is loaded by Electron via webPreferences.preload at
    // runtime (main.js -> dist/electron/preload.js); it is NOT imported by
    // main.js, so it must be emitted as its own file or window.electronAPI is
    // undefined and every IPC-backed menu/save feature silently dies.
    const preloadCtx = await esbuild.context({
        entryPoints: [preloadSrc],
        bundle: true,
        outfile: path.join(distElectronDir, "preload.js"),
        platform: "node",
        target: "node18",
        format: "cjs",
        sourcemap: false,
        external: ["electron"]
    });

    const playerCtx = await esbuild.context({ entryPoints: [path.join(srcDir, "player", "index.ts")], bundle: true,
        banner: licenses("uuid/LICENSE.md"), outfile: path.join(distAppDir, "player.js"), platform: "browser", format: "iife", target: "es2020", minify: true });
    const player3dCtx = await esbuild.context({ entryPoints: [path.join(srcDir, "player3d", "index.ts")], bundle: true,
        outfile: path.join(distAppDir, "player3d.js"), platform: "browser", format: "iife", target: "es2020", minify: true });
    // The installed editor can export offline. Only these dedicated player
    // bundles are copied into a game, never the editor or its preload.
    const desktop = await esbuild.context({
        entryPoints: [path.join(srcDir, "player3d", "desktopMain.js")],
        outfile: path.join(distElectronDir, "desktopMain.cjs"), bundle: true, platform: "node",
        format: "cjs", target: "node22", external: ["electron"]
    });
    const progress = await esbuild.context({
        entryPoints: [path.join(srcDir, "player3d", "progressPreload.js")],
        outfile: path.join(distElectronDir, "progressPreload.js"), bundle: true, platform: "node",
        format: "cjs", target: "node22", external: ["electron"]
    });
    const contexts = [appCtx, electronCtx, preloadCtx, playerCtx, player3dCtx, desktop, progress];
    await Promise.all(contexts.map(context => context.rebuild()));
    copyHtml();

    if (watch) {
        await Promise.all(contexts.map(context => context.watch()));
        // index.html is not part of any esbuild entry graph, so watch it directly.
        fs.watch(htmlSrc, () => {
            try { copyHtml(); console.log("index.html re-copied"); } catch (e) { console.error(e); }
        });
        console.log("Watching for changes... (Ctrl+C to stop)");
        if (launchElectron) {
            const npx = process.platform === "win32" ? "npx.cmd" : "npx";
            const child = spawn(npx, ["electron", "."], { stdio: "inherit", shell: true, cwd: rootDir });
            child.on("exit", () => process.exit(0));
        }
    } else {
        await Promise.all(contexts.map(context => context.dispose()));
        console.log("Build complete: dist/");
        console.log("  dist/app/index.html");
        console.log("  dist/app/bundle.js");
        console.log("  dist/app/player.js");
        console.log("  dist/app/player3d.js");
        console.log("  dist/electron/main.js");
        console.log("  dist/electron/preload.js");
        console.log("  dist/electron/desktopMain.cjs");
        console.log("  dist/electron/progressPreload.js");
    }
}

build().catch(err => {
    console.error("Build failed:", err);
    process.exit(1);
});
