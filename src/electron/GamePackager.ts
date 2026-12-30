/** @module GamePackager @description Build-time entry for the command-line packager, separate from the code installed in a game. */
export * from "./GamePackageExport";
export { desktopIdentity } from "../core/export/ExportPresets";
export { brandWindowsExecutable } from "./DesktopExport";
export { validateGameBranding } from "./GameBranding";
export { createGameInstaller } from "./GameInstaller";
export { checkSaveFile, gameBuildId } from "./SaveCompatibility";
export { prepareGameUpdate } from "./GameUpdateExport";
export { publishGameUpdate } from "./GameUpdatePublish";
export { publicationOptions, publishExportedUpdate, monitorRegistration } from "./GamePublishing";
