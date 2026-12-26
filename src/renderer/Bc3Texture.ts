/**
 * @module Bc3Texture
 * @description Native BC1, BC3 and ETC1 mip chains carried in the private cfBC chunk of an ordinary PNG.
 */

export const BLOCK_CHUNK = "cfBC";
export const BLOCK_TAGS = { bc1: "DXT1", bc3: "DXT5", etc1: "ETC1" } as const;
export type BlockFormat = keyof typeof BLOCK_TAGS;
const PNG_URI = "data:image/png;base64,";
const MAX_FILE_BYTES = 16 * 1024 * 1024;

// WebGL 1 permits the full set of glTF repeat and mip samplers on power-of-two
// textures. The top level must contain at least one whole 4x4 block.
export function blockLayout(width: number, height: number, format: BlockFormat) {
    const valid = (n: number) => Number.isInteger(n) && n >= 4 && n <= 4096 && (n & (n - 1)) === 0;
    if (!valid(width) || !valid(height)) return null;
    const levels = [];
    let bytes = 0;
    for (;;) {
        const length = Math.ceil(width / 4) * Math.ceil(height / 4) * (format === "bc3" ? 16 : 8);
        levels.push({ width, height, offset: bytes, length });
        bytes += length;
        if (bytes > MAX_FILE_BYTES) return null;
        if (width === 1 && height === 1) return { bytes, levels, format };
        width = Math.max(1, width >> 1);
        height = Math.max(1, height >> 1);
    }
}

export function bc3Layout(width: number, height: number) {
    return blockLayout(width, height, "bc3");
}

// Bytes 39..44 are the last two type letters and the format tag. Check these
// aligned base64 characters before decoding anything or probing the extension.
export function blockFormat(source: string): BlockFormat | null {
    if (!source.startsWith(PNG_URI + "iVBORw0KGgoAAAANSUhEUg")
        || source.length > PNG_URI.length + 4 * Math.ceil(MAX_FILE_BYTES / 3)) return null;
    switch (source.slice(PNG_URI.length + 52, PNG_URI.length + 60)) {
        case "QkNEWFQx": return "bc1";
        case "QkNEWFQ1": return "bc3";
        case "QkNFVEMx": return "etc1";
        default: return null;
    }
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
    return value;
});
function crc(bytes: Uint8Array, start: number, end: number) {
    let value = -1;
    for (let i = start; i < end; i++) value = (value >>> 8) ^ crcTable[(value ^ bytes[i]) & 255];
    return ~value >>> 0;
}

function decode(text: string) {
    const native = Uint8Array as typeof Uint8Array & { fromBase64?(text: string): Uint8Array };
    if (native.fromBase64) return native.fromBase64(text);
    const binary = atob(text);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
}

/** Validate the header, mip sizes and both checksums before any driver call.
 * Unknown versions, malformed payloads and incompatible cards use the PNG. */
export function readTextureBlocks(source: string, maxSize: number) {
    const format = blockFormat(source);
    if (!format) return null;
    try {
        // Signature + IHDR end at byte 33, then length, cfBC, format, blocks and CRC.
        const header = decode(source.slice(PNG_URI.length, PNG_URI.length + 60));
        const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
        const width = view.getUint32(16), height = view.getUint32(20);
        const layout = blockLayout(width, height, format);
        if (!layout || width > maxSize || height > maxSize || header[24] !== 8 ||
            view.getUint32(29) !== crc(header, 12, 29) ||
            view.getUint32(33) !== layout.bytes + 4 || view.getUint16(37) !== 0x6366) return null;
        const end = 45 + layout.bytes;
        const raw = decode(source.slice(PNG_URI.length, PNG_URI.length + Math.ceil((end + 4) / 3) * 4));
        if (raw.length < end + 4 || new DataView(raw.buffer, raw.byteOffset).getUint32(end) !== crc(raw, 37, end)) return null;
        return { width, height, format, levels: layout.levels.map(({ width, height, offset, length }) =>
            ({ width, height, blocks: raw.subarray(45 + offset, 45 + offset + length) })) };
    } catch { return null; }
}

export function readBc3(source: string, maxSize: number) {
    return blockFormat(source) === "bc3" ? readTextureBlocks(source, maxSize) : null;
}
