/**
 * @module ExportPresets
 * @description Portable export settings shared by the editor, desktop bridge and game packager.
 */

export const TEXTURE_LIMITS = [0, 512, 1024, 2048, 4096] as const;
export const MESH_RATIOS = [100, 75, 50, 25] as const;
export type CookingTarget = "web" | "windows" | "linux";
export type CookOptions = {
    target: CookingTarget;
    maxTextureSize: typeof TEXTURE_LIMITS[number];
    optimize: boolean;
    textureCompression?: "none" | "bc1" | "bc3" | "etc1";
    autoLod?: boolean;
    /** Target percentage of triangles to keep. */
    meshRatio?: typeof MESH_RATIOS[number];
};

export interface GameBranding {
    title: string;
    version: string;
    /** Portable 256×256 PNG, base64 without the data URL prefix. */
    icon?: string;
}

export interface GameExportOptions {
    cache: boolean;
    /** Omitted to preserve the original asset bytes. */
    cook?: CookOptions;
    branding?: GameBranding;
}

export interface ExportPreset extends GameExportOptions {
    format: "canvas-fogworks-export-preset";
    version: 1;
    name: string;
    /** CLI and desktop games only. Single-page HTML is always self-contained. */
    stream: boolean;
    installer?: boolean;
}

// Only a base64 icon can extend the original 8 KiB preset budget.
const ICON_LIMIT = 384 * 1024;
export const PRESET_FILE_LIMIT = ICON_LIMIT + 8192;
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
    const { target, maxTextureSize, optimize, textureCompression, meshRatio, autoLod } = fields(value,
        ["target", "maxTextureSize", "optimize", "textureCompression", "meshRatio", "autoLod"], "cooking options");
    if (target !== "web" && target !== "windows" && target !== "linux") throw new Error("Choose Web, Windows or Linux.");
    const size = TEXTURE_LIMITS.find(limit => limit === maxTextureSize);
    if (size === undefined) throw new Error("Choose a supported 3D texture limit.");
    if (typeof optimize !== "boolean") throw new Error("Invalid optimization option.");
    const result: CookOptions = { target, maxTextureSize: size, optimize };
    if (textureCompression !== undefined) {
        if (textureCompression !== "none" && textureCompression !== "bc3" &&
            textureCompression !== "bc1" && textureCompression !== "etc1") throw new Error("Invalid texture compression.");
        result.textureCompression = textureCompression;
    }
    if (autoLod !== undefined) {
        if (typeof autoLod !== "boolean") throw new Error("Invalid automatic LOD option.");
        result.autoLod = autoLod;
    }
    if (meshRatio !== undefined) {
        const ratio = MESH_RATIOS.find(r => r === meshRatio);
        if (!ratio) throw new Error("Choose a supported mesh percentage.");
        result.meshRatio = ratio;
    }
    return result;
}

const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;
export function parseGameBranding(value: unknown): GameBranding {
    const { title, version, icon } = fields(value, ["title", "version", "icon"], "game branding");
    // The product name doubles as a portable filename and must never form a path.
    if (typeof title !== "string" || !title.trim() || title.length > 64 ||
        /[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u.test(title) ||
        /^[.-]|\.$/.test(title.trim()) || reserved.test(title.trim())) {
        throw new Error("Enter a game title of 1 to 64 characters suitable for a Windows filename.");
    }
    if (typeof version !== "string" || !/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(version)
        || version.split(".").some(part => Number(part) > 65535)) {
        throw new Error("Enter a game version like 1.0.0 with each number between 0 and 65535.");
    }
    const branding: GameBranding = { title: title.trim(), version };
    if (icon !== undefined) {
        if (typeof icon !== "string" || icon.length > ICON_LIMIT || icon.length % 4 !== 0 ||
            !/^iVBORw0KGgoAAAANSUhEUgAAAQAAAAEA[A-Za-z0-9+/]+=*$/.test(icon) || icon.endsWith("===")) {
            throw new Error("Choose a 256×256 PNG game icon.");
        }
        branding.icon = icon;
    }
    return branding;
}

export function desktopIdentity(value?: GameBranding) {
    if (!value) return { name: "canvas-fogworks-game", productName: "Canvas Fogworks Game", version: "0.0.1" };
    const { title, version } = parseGameBranding(value);
    const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    const conflict = !slug || reserved.test(slug) || ["chrome-sandbox", "resources", "locales", "license"].includes(slug);
    const name = conflict ? "fogworks-game" : slug;
    return { name, productName: title, version };
}

export function parseGameExportOptions(value: unknown): GameExportOptions {
    const { cache, cook, branding } = fields(value, ["cache", "cook", "branding"], "game export options");
    if (typeof cache !== "boolean") throw new Error("Invalid build cache option.");
    return { cache, ...(cook !== undefined && { cook: parseCookOptions(cook) }),
        ...(branding !== undefined && { branding: parseGameBranding(branding) }) };
}

export function parseExportPreset(value: unknown): ExportPreset {
    const { format, version, name, stream, installer, cache, cook, branding } = fields(value,
        ["format", "version", "name", "stream", "installer", "cache", "cook", "branding"], "export preset");
    if (format !== "canvas-fogworks-export-preset" || version !== 1) throw new Error("Unsupported export preset format or version.");
    if (typeof name !== "string" || !name.trim() || name.length > PRESET_NAME_LIMIT || /[\u0000-\u001f\u007f]/.test(name)) {
        throw new Error("Enter a preset name of 1 to 64 characters.");
    }
    if (typeof stream !== "boolean") throw new Error("Invalid asset streaming option.");
    if (installer !== undefined && typeof installer !== "boolean") throw new Error("Invalid desktop installer option.");
    return { format, version, name: name.trim(), stream, ...(installer !== undefined && { installer }),
        ...parseGameExportOptions({ cache, cook, branding }) };
}

/** File readers additionally check the byte count before decoding UTF-8. */
export function readExportPreset(text: string): ExportPreset {
    const tooLarge = () => new Error("Export preset exceeds 8 KiB plus the optional game icon.");
    if (text.length > PRESET_FILE_LIMIT) throw tooLarge();
    let value;
    try { value = JSON.parse(text); }
    catch { if (text.length > 8192) throw tooLarge(); throw new Error("Invalid JSON in export preset."); }
    const icon = value?.branding?.icon;
    if (new Blob([text]).size - (typeof icon === "string" ? icon.length : 0) > 8192) throw tooLarge();
    return parseExportPreset(value);
}
