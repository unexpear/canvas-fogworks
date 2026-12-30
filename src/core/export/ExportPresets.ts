/**
 * @module ExportPresets
 * @description Portable export settings shared by the editor, desktop bridge and game packager.
 */

export const TEXTURE_LIMITS = [0, 512, 1024, 2048, 4096] as const;
export const MESH_RATIOS = [100, 75, 50, 25] as const;
export interface MeshLodLevel {
    /** Percentage of the near mesh's triangles to keep. */
    ratio: number;
    /** Maximum normalized meshoptimizer error. */
    error: number;
    /** Largest projected bounding sphere diameter at which to use this level. */
    pixels: number;
}
export const DEFAULT_LOD_LEVELS = [
    { ratio: 50, error: 0.02, pixels: 160 },
    { ratio: 25, error: 0.04, pixels: 64 }
] as const;
export const MAX_LOD_PIXELS = 16384;
export type CookingTarget = "web" | "windows" | "linux";
export type CookOptions = {
    target: CookingTarget;
    maxTextureSize: typeof TEXTURE_LIMITS[number];
    optimize: boolean;
    textureCompression?: "none" | "bc1" | "bc3" | "etc1";
    autoLod?: boolean;
    /** One or two overrides, ordered from nearest to farthest. */
    lodLevels?: readonly MeshLodLevel[];
    /** Target percentage of triangles to keep. */
    meshRatio?: typeof MESH_RATIOS[number];
};

export type UpdateFeed = {
    url: string;
    publicKey: string;
    /** Selected channel for exports, initial channel in the installed player. Omit for a flat v1 feed. */
    channel?: string;
    /** Only these names can be selected. Omit to lock the game to one channel. */
    channels?: readonly string[];
};

export interface GameBranding {
    title: string;
    version: string;
    /** Portable 256×256 PNG, base64 without the data URL prefix. */
    icon?: string;
    /** Desktop-only HTTPS directory and Ed25519 verification key. */
    updates?: UpdateFeed;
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

/** Shared by portable presets and source-specific overrides in project files. */
export function parseLodLevels(value: unknown): MeshLodLevel[] {
    if (!Array.isArray(value) || value.length < 1 || value.length > DEFAULT_LOD_LEVELS.length) {
        throw new Error("Choose one or two mesh LOD levels.");
    }
    const result: MeshLodLevel[] = [];
    for (let i = 0; i < value.length; i++) {
        const label = "LOD " + (i + 1);
        const { ratio, error, pixels } = fields(value[i], ["ratio", "error", "pixels"], label);
        if (typeof ratio !== "number" || !Number.isInteger(ratio) || ratio < 1 || ratio > 99) {
            throw new Error(label + " triangles must be a whole percentage from 1 to 99.");
        }
        if (typeof error !== "number" || !Number.isFinite(error) || error < 0 || error > 1) {
            throw new Error(label + " error must be between 0 and 1.");
        }
        if (typeof pixels !== "number" || !Number.isInteger(pixels) || pixels < 1 || pixels > MAX_LOD_PIXELS) {
            throw new Error(label + " diameter must be a whole number from 1 to " + MAX_LOD_PIXELS + " pixels.");
        }
        const previous = result[i - 1];
        if (previous && ratio >= previous.ratio) throw new Error(label + " must keep fewer triangles than LOD 1.");
        if (previous && pixels >= previous.pixels) throw new Error(label + " must start at a smaller diameter than LOD 1.");
        if (previous && error < previous.error) throw new Error(label + " error must be at least the LOD 1 error.");
        result.push({ ratio, error, pixels });
    }
    return result;
}

export function parseCookOptions(value: unknown): CookOptions {
    const { target, maxTextureSize, optimize, textureCompression, meshRatio, autoLod, lodLevels } = fields(value,
        ["target", "maxTextureSize", "optimize", "textureCompression", "meshRatio", "autoLod", "lodLevels"], "cooking options");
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
    if (lodLevels !== undefined) {
        if (!autoLod) throw new Error("Enable automatic mesh LODs to configure custom levels.");
        result.lodLevels = parseLodLevels(lodLevels);
    }
    return result;
}

const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]|conin\$|conout\$) *(?:\.|$)/i;
export function parseUpdateFeed(value: unknown): UpdateFeed {
    const { url, publicKey, channel, channels } = fields(value, ["url", "publicKey", "channel", "channels"], "automatic updates");
    const bad = () => new Error("Use a public HTTPS folder URL without credentials, query or fragment.");
    if (typeof url !== "string" || url.length > 1024 || !/^https:\/\//i.test(url) ||
        /[?#@\\\s\u0000-\u001f]/.test(url)) throw bad();
    let base;
    try { base = new URL(url); } catch { throw bad(); }
    if (base.username || base.password || base.protocol !== "https:" || !base.hostname) throw bad();
    if (!base.pathname.endsWith("/")) base.pathname += "/";
    if (base.href.length > 1024) throw bad();
    if (typeof publicKey !== "string" || !/^MCowBQYDK2VwAyEA[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(publicKey)) {
        throw new Error("Choose the public key for this game's automatic updates.");
    }
    const feed: UpdateFeed = { url: base.href, publicKey };
    if (channel === undefined && channels === undefined) return feed;
    function name(raw: unknown) {
        if (typeof raw !== "string" || raw.length > 32 || reserved.test(raw) || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw)) {
            throw new Error("Use a channel name of up to 32 lowercase letters, digits and hyphens, starting with a letter.");
        }
        return raw;
    }
    feed.channel = name(channel);
    if (channels !== undefined) {
        if (!Array.isArray(channels) || !channels.length || channels.length > 8) throw new Error("Choose one to eight update channels.");
        const allowed = Array.from(channels, name);
        if (new Set(allowed).size !== allowed.length) throw new Error("Choose distinct update channel names.");
        if (!allowed.includes(feed.channel)) throw new Error("Select one of the available update channels.");
        feed.channels = allowed;
    }
    return feed;
}

export function selectUpdateChannel(value: UpdateFeed, channel: string): UpdateFeed {
    const feed = parseUpdateFeed(value);
    if (channel === feed.channel) return feed;
    if (!feed.channels?.includes(channel)) throw new Error("This update channel is not enabled in the preset.");
    return { ...feed, channel };
}

export function updateFeedUrl(value: UpdateFeed): string {
    const feed = parseUpdateFeed(value);
    return feed.channel ? new URL(feed.channel + "/", feed.url).href : feed.url;
}

export function parseGameBranding(value: unknown): GameBranding {
    const { title, version, icon, updates } = fields(value, ["title", "version", "icon", "updates"], "game branding");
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
    if (updates !== undefined) branding.updates = parseUpdateFeed(updates);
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
