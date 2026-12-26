/** @module GameBranding @description Check the portable icon before passing any of its bytes to a native desktop packager. */
import { parseGameBranding, type GameBranding } from "../core/export/ExportPresets";
import { cookPng } from "./CookTextures";

export function validateGameBranding(value?: GameBranding) {
    if (value === undefined) return undefined;
    const branding = parseGameBranding(value);
    if (branding.icon) {
        const bytes = Buffer.from(branding.icon, "base64");
        const stats = { pixels: 0, resized: 0, skipped: 0, indices: 0 };
        // Canvas produces RGB or RGBA. Check chunks, CRCs and decompressed
        // row lengths with the same bounded decoder used by the cooker.
        if (bytes.toString("base64") !== branding.icon || ![2, 6].includes(bytes[25])) {
            throw new Error("Expected a 256×256 RGB or RGBA PNG game icon.");
        }
        cookPng(bytes, { target: "web", maxTextureSize: 0, optimize: true }, stats, true);
        if (stats.skipped || stats.pixels !== 256 * 256) throw new Error("Unsupported PNG game icon.");
    }
    return branding;
}
