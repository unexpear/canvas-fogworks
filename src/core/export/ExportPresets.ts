/**
 * @module ExportPresets
 * @description Portable export settings shared by the editor, desktop bridge and game packager.
 */

export const TEXTURE_LIMITS = [0, 512, 1024, 2048, 4096] as const;
export type CookingTarget = "web" | "windows" | "linux";
export type CookOptions = {
    target: CookingTarget;
    maxTextureSize: typeof TEXTURE_LIMITS[number];
    optimize: boolean;
};

export interface GameExportOptions {
    cache: boolean;
    /** Omitted to preserve the original asset bytes. */
    cook?: CookOptions;
}

export interface ExportPreset extends GameExportOptions {
    format: "canvas-fogworks-export-preset";
    version: 1;
    name: string;
    /** Only used for CLI packages. The editor always writes standalone HTML. */
    stream: boolean;
}

export const PRESET_FILE_LIMIT = 8192;
export const PRESET_NAME_LIMIT = 64;

function preset(name: string, cook?: CookOptions): ExportPreset {
    return { format: "canvas-fogworks-export-preset", version: 1, name, cache: true, stream: false,
        ...(cook && { cook }) };
}

export const BUILTIN_PRESETS = {
    source: preset("Original assets"),
    web: preset("Web", { target: "web", maxTextureSize: 1024, optimize: true }),
    windows: preset("Windows", { target: "windows", maxTextureSize: 4096, optimize: true }),
    linux: preset("Linux", { target: "linux", maxTextureSize: 2048, optimize: true })
} as const;

function fields(value: unknown, allowed: string[], label: string): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid " + label + ".");
    const entries = Object.entries(value);
    if (entries.some(([key]) => !allowed.includes(key))) throw new Error("Unknown field in " + label + ".");
    // Copy only own fields. Never read inherited options from renderer-supplied data.
    return Object.assign(Object.create(null), value);
}

export function parseCookOptions(value: unknown): CookOptions {
    const { target, maxTextureSize, optimize } = fields(value, ["target", "maxTextureSize", "optimize"], "cooking options");
    if (target !== "web" && target !== "windows" && target !== "linux") throw new Error("Choose Web, Windows or Linux.");
    const size = TEXTURE_LIMITS.find(limit => limit === maxTextureSize);
    if (size === undefined) throw new Error("Choose a supported 3D texture limit.");
    if (typeof optimize !== "boolean") throw new Error("Invalid optimization option.");
    return { target, maxTextureSize: size, optimize };
}

export function parseGameExportOptions(value: unknown): GameExportOptions {
    const { cache, cook } = fields(value, ["cache", "cook"], "game export options");
    if (typeof cache !== "boolean") throw new Error("Invalid build cache option.");
    return cook === undefined ? { cache } : { cache, cook: parseCookOptions(cook) };
}

export function parseExportPreset(value: unknown): ExportPreset {
    const { format, version, name, stream, cache, cook } = fields(value,
        ["format", "version", "name", "stream", "cache", "cook"], "export preset");
    if (format !== "canvas-fogworks-export-preset" || version !== 1) throw new Error("Unsupported export preset format or version.");
    if (typeof name !== "string" || !name.trim() || name.length > PRESET_NAME_LIMIT || /[\u0000-\u001f\u007f]/.test(name)) {
        throw new Error("Enter a preset name of 1 to 64 characters.");
    }
    if (typeof stream !== "boolean") throw new Error("Invalid asset streaming option.");
    return { format, version, name: name.trim(), stream, ...parseGameExportOptions({ cache, cook }) };
}

/** File readers additionally check the byte count before decoding UTF-8. */
export function readExportPreset(text: string): ExportPreset {
    if (text.length > PRESET_FILE_LIMIT) throw new Error("Export preset exceeds 8 KiB.");
    let value: unknown;
    try { value = JSON.parse(text); }
    catch { throw new Error("Invalid JSON in export preset."); }
    return parseExportPreset(value);
}
