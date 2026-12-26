/** @module PlayerBranding @description Render validated display metadata outside the hashed game and progress identity. */
import { parseGameBranding, type GameBranding } from "./ExportPresets";

export function playerBranding(mode: "2d" | "3d", value?: GameBranding) {
    if (!value) return mode === "2d"
        ? { head: "<title>Canvas Fogworks Game</title>", label: "" }
        : { head: "<title>Canvas Fogworks — 3D Player</title>", label: "<strong>Canvas Fogworks · 3D Player</strong>" };
    const { title, version, icon } = parseGameBranding(value);
    // The title can contain an ampersand, including strings such as &copy;.
    const name = title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const favicon = icon ? '<link rel="icon" type="image/png" href="data:image/png;base64,' + icon + '">' : "";
    return {
        head: "<title>" + name + "</title>" + favicon,
        label: '<strong style="overflow-wrap:anywhere">' + name + ' <small>v' + version + "</small></strong>"
    };
}
