/**
 * @module ElectronAPI
 * @description Renderer-side type contract for the narrow contextBridge API exposed by preload.
 */

import type { GameExportOptions } from "../core/export/ExportPresets";

export type GameExportResult = string | { path: string; cache: string; cook?: string; gameId?: string; update?: string };

export interface ElectronAPI {
    onMenuCommand: (cb: (command: string) => void) => () => void;
    onFileOpened: (cb: (payload: { filePath: string; content: string }) => void) => () => void;
    onRequestSave: (cb: (filePath: string) => void) => () => void;
    saveFile: (filePath: string, content: string, sourceProjectPath?: string | null) => Promise<import("./ProjectSession").WriteResult>;
    reloadProject: (filePath: string) => Promise<void>;
    confirmDiscard: () => boolean;
    readRecovery: () => Promise<import("./RecoveryRestore").DesktopRecoveryRead>;
    writeRecovery: (snapshot: import("./ProjectSession").RecoverySnapshot | null) => Promise<void>;
    desktopTarget: "linux" | "windows" | null;
    exportDesktopGame: (folder: string, content: string, sourceProjectPath: string | null, options: GameExportOptions,
        mode: "2d" | "3d", fonts?: { data: string }[], stream?: boolean, installer?: boolean) => Promise<GameExportResult>;
    gameUpdateKey: (action: "create" | "select") => Promise<string | null>;
    signRolloutRollback: (branding: import("../core/export/ExportPresets").GameBranding, id: string) => Promise<boolean>;
    checkRollout: (branding: import("../core/export/ExportPresets").GameBranding) =>
        Promise<Awaited<ReturnType<typeof import("../electron/GamePublishing").inspectRollout>> | null>;
    exportGameUpdate: (folder: string, content: string, project: string | null, options: GameExportOptions,
        mode: "2d" | "3d", fromId: string, fonts?: { data: string }[], stream?: boolean, incremental?: boolean,
        publish?: "https" | "folder", rollout?: import("../core/export/GameRollout").GameRollout) => Promise<GameExportResult | null>;
    checkGameSave: (content: string, project: string | null, options: GameExportOptions, mode: "2d" | "3d",
        fonts?: { data: string }[], stream?: boolean) => Promise<import("../electron/SaveCompatibility").SaveCheckResult | null>;
    exportGame: (folder: string, content: string, sourceProjectPath: string | null, options?: GameExportOptions) => Promise<GameExportResult>;
    exportGame3D: (folder: string, content: string, sourceProjectPath: string | null, fonts?: { data: string }[], options?: GameExportOptions) => Promise<GameExportResult>;
    readLevelFile: (currentFilePath: string, target: string) => Promise<{ filePath: string; content: string }>;
    /** Project-relative desktop links. Only the current approved project's folder is readable. */
    pickProjectScene: (project: string) => Promise<string | null>;
    readProjectScene: (project: string, source: string) => Promise<{ content: string; stamp: string; digest: string }>;
    projectSourceStamps: (project: string, sources: string[], modelSource?: string) => Promise<string[]>;
    requestSaveAs: () => Promise<boolean>;
    pickFolder: () => Promise<string | null>;
    readSourceFolder: (folder: string) => Promise<{ path: string; content: string }[]>;
    readAssetFolder: (folder: string) => Promise<{ path: string; name: string; relative: string }[]>;
    readImageDataUrl: (folder: string, filePath: string) => Promise<string>;
    writeIntoFolder: (folder: string, filename: string, content: string) => Promise<string>;
    writePngIntoFolder: (folder: string, filename: string, dataUrl: string) => Promise<string>;
    readFontFolder: (folder: string) => Promise<{ path: string; name: string; relative: string }[]>;
    readFontBytes: (filePath: string) => Promise<string>;
    readPaletteFolder: (folder: string) => Promise<{ path: string; name: string; relative: string }[]>;
    readPaletteFile: (folder: string, filePath: string) => Promise<string>;
    readTiledFolder: (folder: string) => Promise<{ path: string; name: string; relative: string }[]>;
    readTiledMap: (folder: string, mapPath: string) => Promise<string>;
    readTiledTileset: (folder: string, mapPath: string, relative: string) => Promise<string>;
    readTiledImage: (folder: string, mapPath: string, relative: string) => Promise<string>;
    readUnityFolder: (folder: string) => Promise<{ path: string; name: string; bytes: number; relative: string }[]>;
    readUnityPackage: (folder: string, filePath: string) => Promise<string>;
    readAsepriteFolder: (folder: string) => Promise<{ path: string; name: string; bytes: number; relative: string }[]>;
    readAsepriteBytes: (folder: string, filePath: string) => Promise<string>;
    read3DFolder: (folder: string) => Promise<{ path: string; name: string; bytes: number; relative: string }[]>;
    readEnvironmentFolder: (folder: string) => Promise<{ path: string; name: string; bytes: number; relative: string }[]>;
    readEnvironmentFile: (folder: string, filePath: string) => Promise<string>;
    read3DFile: (folder: string, filePath: string) => Promise<string>;
    read3DSidecar: (folder: string, modelPath: string, relative: string) => Promise<string>;
    project3DSource: (projectFilePath: string, modelPath: string) => Promise<string>;
    projectEnvironmentSource: (projectFilePath: string, filePath: string) => Promise<string>;
    readProjectEnvironmentFile: (projectFilePath: string, source: string) => Promise<string>;
    readProject3DFile: (projectFilePath: string, source: string) => Promise<string>;
    readProject3DSidecar: (projectFilePath: string, modelSource: string, relative: string) => Promise<string>;
    inflateSync: (base64: string) => { ok: boolean; data?: string; error?: string };
    gunzipSync: (base64: string) => { ok: boolean; data?: string; error?: string };
    reportProjectOpened: (filePath: string, ok: boolean, error?: string) => void;
}

declare global {
    interface Window {
        electronAPI?: ElectronAPI;
    }
}
