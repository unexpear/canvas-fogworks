/**
 * @module Bc3Texture
 * @description Optional native DXT5 mip chains carried in the private cfBC chunk of an ordinary PNG.
 */

export const BC3_CHUNK = "cfBC";
const PNG_URI = "data:image/png;base64,";
const MAX_FILE_BYTES = 16 * 1024 * 1024;

// WebGL 1 permits the full set of glTF repeat and mip samplers on power-of-two
// textures. The top level must contain at least one whole 4x4 S3TC block.
export function bc3Layout(width: number, height: number) {
    const valid = (n: number) => n >= 4 && n <= 4096 && (n & (n - 1)) === 0;
    if (!valid(width) || !valid(height)) return null;
    const levels = [];
    let bytes = 0;
    for (;;) {
        const length = Math.ceil(width / 4) * Math.ceil(height / 4) * 16;
        levels.push({ width, height, offset: bytes, length });
        bytes += length;
        if (bytes > MAX_FILE_BYTES) return null;
        if (width === 1 && height === 1) return { bytes, levels };
        width = Math.max(1, width >> 1);
        height = Math.max(1, height >> 1);
    }
}

// Bytes 39..44 are the last two type letters and the DXT5 tag. Check these
// aligned base64 characters before decoding anything or probing the extension.
export function hasBc3Chunk(source: string) {
    return source.startsWith(PNG_URI + "iVBORw0KGgoAAAANSUhEUg")
        && source.startsWith("QkNEWFQ1", PNG_URI.length + 52)
        && source.length <= PNG_URI.length + 4 * Math.ceil(MAX_FILE_BYTES / 3);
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
export function readBc3(source: string, maxSize: number) {
    if (!hasBc3Chunk(source)) return null;
    try {
        // Signature + IHDR end at byte 33, then length, cfBC, DXT5, blocks and CRC.
        const header = decode(source.slice(PNG_URI.length, PNG_URI.length + 60));
        const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
        const width = view.getUint32(16), height = view.getUint32(20);
        const layout = bc3Layout(width, height);
        if (!layout || width > maxSize || height > maxSize || header[24] !== 8 ||
            view.getUint32(29) !== crc(header, 12, 29) ||
            view.getUint32(33) !== layout.bytes + 4 || view.getUint16(37) !== 0x6366) return null;
        const end = 45 + layout.bytes;
        const raw = decode(source.slice(PNG_URI.length, PNG_URI.length + Math.ceil((end + 4) / 3) * 4));
        if (raw.length < end + 4 || new DataView(raw.buffer, raw.byteOffset).getUint32(end) !== crc(raw, 37, end)) return null;
        return { width, height, levels: layout.levels.map(({ width, height, offset, length }) =>
            ({ width, height, blocks: raw.subarray(45 + offset, 45 + offset + length) })) };
    } catch { return null; }
}
