/**
 * @module PixelCodec
 * @description A surface as text a document can hold.
 *
 * A document is JSON, so a buffer has to become a string. The obvious answer is to hand it to the
 * platform's PNG encoder — and that is the wrong one HERE, because it needs a DOM. Every reader in
 * this codebase is pure with compression INJECTED, and serialization is the one place that rule
 * would hurt most to break: a document format that only round-trips inside a browser cannot be
 * tested in node, cannot be diffed deterministically, and makes `serializeDocument` impure.
 *
 * SO THE CODEC IS RUN-LENGTH ENCODING, which pixel art happens to be ideal for. Flat regions —
 * which is most of a sprite — collapse to a count and a colour, and the whole thing is arithmetic
 * a test can check exactly.
 *
 * IT IS NOT ALWAYS SMALLER, and that is stated rather than hidden. Per-pixel noise encodes LARGER
 * than raw, because every run costs a length byte for one pixel. `encodeSurface` therefore reports
 * what it achieved and a caller can decide; a codec that silently inflated a photograph while
 * claiming to compress it would be the quiet kind of wrong this codebase keeps finding.
 */

import { PixelBuffer, createPixelBuffer, pixelBufferError } from "./PixelBuffer";

/**
 * The format's version, first byte of every payload.
 *
 * A stored surface outlives the code that wrote it. Without this, a later change to the run format
 * would decode old documents into plausible garbage rather than refusing them.
 */
export const PIXEL_CODEC_VERSION = 1;

/** The longest run one length byte can carry. */
export const PIXEL_RUN_MAX = 255;

// Keep the scratch buffer below 121 KiB even if every pixel has a different colour.
const RUNS_PER_BLOCK = 3 * 8192;
const RUN_BYTES = 5;

/** A surface encoded, with what it cost. */
export interface EncodedSurface {
    /** Base64 of the run-length payload. */
    data: string;
    /** Bytes before encoding — `width * height * 4`. */
    rawBytes: number;
    /** Bytes after, BEFORE base64 (which adds a third regardless of the codec). */
    packedBytes: number;
}

/** Use byte-oriented base64 where available, with a fallback for older browsers. */
function toBase64(bytes: Uint8Array): string {
    if (typeof Buffer !== "undefined") {
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
    }
    const native = bytes as Uint8Array & { toBase64?(): string };
    if (native.toBase64) return native.toBase64();
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) {
        binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    }
    return btoa(binary);
}

function fromBase64(text: string): Uint8Array | null {
    try {
        if (typeof Buffer !== "undefined") return Buffer.from(text, "base64");
        const native = Uint8Array as typeof Uint8Array & { fromBase64?(data: string): Uint8Array };
        if (native.fromBase64) return native.fromBase64(text);
        const binary = atob(text);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    } catch { return null; }
}

/**
 * A surface as runs of identical pixels.
 *
 * The payload is `[version][runs...]`, each run `[count][r][g][b][a]`. Dimensions are NOT stored —
 * they live on the node beside this, so a surface resized in the document and a payload written
 * before it cannot disagree about which is authoritative. `decodeSurface` is told the size.
 */
export function encodeSurface(buffer: PixelBuffer): EncodedSurface {
    const total = buffer.width * buffer.height;
    // DataView handles both unaligned input views and the five-byte stride of the output.
    // Reading and writing in the same byte order preserves RGBA on every host.
    const source = new DataView(buffer.data.buffer, buffer.data.byteOffset, buffer.data.byteLength);
    const out = new Uint8Array(1 + RUN_BYTES * Math.min(total, RUNS_PER_BLOCK));
    const target = new DataView(out.buffer);
    const parts: string[] = [];
    out[0] = PIXEL_CODEC_VERSION;
    let used = 1;
    let packedBytes = 0;
    let at = 0;
    while (at < total) {
        const pixel = source.getUint32(at * 4, true);
        let run = 1;
        while (run < PIXEL_RUN_MAX && at + run < total
            && source.getUint32((at + run) * 4, true) === pixel) run++;

        if (used + RUN_BYTES > out.length) {
            // Only the final block may have base64 padding. Carry any incomplete
            // group of three bytes into the next block, including across runs.
            const size = used - used % 3;
            parts.push(toBase64(out.subarray(0, size)));
            out.copyWithin(0, size, used);
            used -= size;
            packedBytes += size;
        }
        out[used] = run;
        target.setUint32(used + 1, pixel, true);
        used += RUN_BYTES;
        at += run;
    }
    parts.push(toBase64(out.subarray(0, used)));
    return {
        data: parts.join(""),
        rawBytes: total * 4,
        packedBytes: packedBytes + used
    };
}

/**
 * A surface decoded at a known size, or null when the payload does not describe one.
 *
 * REFUSES RATHER THAN PADS. A payload holding fewer pixels than the size claims would otherwise
 * leave a transparent band at the bottom of a sprite, which reads as an art mistake; one holding
 * more would silently drop the tail. Both are refused so a corrupt document fails at the boundary,
 * the same rule `validateDocumentIntegrity` already applies to everything else.
 */
export function decodeSurface(data: string, width: number, height: number): PixelBuffer | null {
    if (pixelBufferError(width, height) !== null) return null;
    const bytes = fromBase64(data);
    if (!bytes || bytes.length < 1) return null;
    if (bytes[0] !== PIXEL_CODEC_VERSION) return null;
    // A run is five bytes, so anything else is truncated or from another format.
    if ((bytes.length - 1) % RUN_BYTES !== 0) return null;

    const buffer = createPixelBuffer(width, height);
    const source = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const target = new DataView(buffer.data.buffer);
    const total = width * height;
    let at = 0;
    for (let i = 1; i < bytes.length; i += RUN_BYTES) {
        const run = bytes[i];
        if (run === 0) return null;
        if (at + run > total) return null;
        const pixel = source.getUint32(i + 1, true);
        for (let n = 0; n < run; n++) {
            target.setUint32((at + n) * 4, pixel, true);
        }
        at += run;
    }
    return at === total ? buffer : null;
}
