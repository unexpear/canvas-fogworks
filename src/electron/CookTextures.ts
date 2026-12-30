/**
 * @module CookTextures
 * @description Bounded PNG recompression, native texture mipmaps, texture reduction and Radiance RGBE output.
 */
import { crc32, deflateSync, inflateSync } from "node:zlib";
import type { CookOptions } from "../core/export/ExportPresets";
import { decodeRadianceHdr } from "../renderer/HdrEnvironment";
import { BLOCK_CHUNK, BLOCK_TAGS, blockLayout } from "../renderer/Bc3Texture";
import { writeBlockMip } from "./CookBc3";

export interface CookStats {
    pixels: number; resized: number; skipped: number; indices: number;
    trianglesRemoved?: number; compressed?: number; compressionSkipped?: number;
    lodLevels?: number; animatedLods?: number; lodSkipped?: number;
}

const MAX_PIXELS = 16_777_216;
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const linear = Float64Array.from({ length: 256 }, (_, n) =>
    n <= 10 ? n / (255 * 12.92) : ((n / 255 + 0.055) / 1.055) ** 2.4);
const srgb = (n: number) => 255 * (n <= 0.0031308 ? 12.92 * n : 1.055 * n ** (1 / 2.4) - 0.055);

function dimensions(width: number, height: number, cap: number, stats: CookStats) {
    if (!width || !height || width * height > MAX_PIXELS || Math.max(width, height) > 65536) {
        throw new Error("Asset cooking requires a texture of at most 16 megapixels and 65536 pixels per side.");
    }
    stats.pixels += width * height;
    if (stats.pixels > 64 * 1024 * 1024) throw new Error("Model exceeds the texture cooking budget.");
    const ratio = cap ? Math.min(cap / width, cap / height, 1) : 1;
    return { w: Math.max(1, Math.round(width * ratio)), h: Math.max(1, Math.round(height * ratio)) };
}

/** Average in linear space, including partial texels at non-integer ratios.
 * Premultiply colour maps so invisible pixels don't bleed. Numeric material
 * channels and HDR light use linear samples and independent channel weights. */
function reduce(data: Uint8Array | Float32Array, width: number, height: number, channels: number,
                w: number, h: number, color: boolean, pixel: (x: number, y: number, values: number[]) => void) {
    const alpha = color && (channels === 4 || channels === 2);
    const colors = alpha ? channels - 1 : channels;
    const sum = new Array<number>(channels);
    for (let y = 0; y < h; y++) {
        const top = y * height / h, bottom = (y + 1) * height / h;
        for (let x = 0; x < w; x++) {
            const left = x * width / w, right = (x + 1) * width / w;
            sum.fill(0);
            let scale = 0;
            for (let j = Math.floor(top); j < bottom; j++) {
                const vertical = Math.min(j + 1, bottom) - Math.max(j, top);
                for (let i = Math.floor(left); i < right; i++) {
                    const offset = (j * width + i) * channels;
                    const area = vertical * (Math.min(i + 1, right) - Math.max(i, left));
                    const weight = alpha ? data[offset + colors] * area : area;
                    scale += weight;
                    for (let c = 0; c < colors; c++) {
                        const sample = data[offset + c];
                        sum[c] += (color ? linear[sample] : sample) * weight;
                    }
                }
            }
            if (scale) for (let c = 0; c < colors; c++) sum[c] = color ? srgb(sum[c] / scale) : sum[c] / scale;
            if (alpha) sum[colors] = scale / ((right - left) * (bottom - top));
            pixel(x, y, sum);
        }
    }
}

function chunk(name: string, bytes: Buffer) {
    const result = Buffer.alloc(12 + bytes.length);
    result.writeUInt32BE(bytes.length);
    result.write(name, 4, "ascii");
    bytes.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, bytes.length + 8)), bytes.length + 8);
    return result;
}

function paeth(a: number, b: number, c: number) {
    const p = a + b - c, da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
    return da <= db && da <= dc ? a : db <= dc ? b : c;
}

/** Undo all five PNG row filters in-place, removing the filter bytes as we go. */
function unfilter(raw: Buffer, stride: number, channels: number) {
    let dest = 0;
    for (let at = 0; at < raw.length;) {
        const filter = raw[at++];
        if (filter > 4) throw new Error("Invalid PNG scanline filter.");
        for (let x = 0; x < stride; x++) {
            const a = x < channels ? 0 : raw[dest - channels];
            const b = dest < stride ? 0 : raw[dest - stride];
            const c = x < channels || dest < stride ? 0 : raw[dest - stride - channels];
            const prediction = filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b
                : filter === 3 ? (a + b) >> 1 : paeth(a, b, c);
            raw[dest++] = raw[at++] + prediction;
        }
    }
}

/** Insert the GPU representation immediately after IHDR. PNG decoders
 * ignore this private ancillary chunk and still see the complete fallback. */
function withBlocks(png: Buffer, layout: NonNullable<ReturnType<typeof blockLayout>>, data: Buffer, channels: number,
                    filteredRows: boolean, stats: CookStats) {
    if (png.length + layout.bytes + 16 > 16 * 1024 * 1024) {
        stats.compressionSkipped = (stats.compressionSkipped ?? 0) + 1;
        return png;
    }
    let { width, height } = layout.levels[0];
    let rgba = data;
    if (channels !== 4 || filteredRows) {
        rgba = Buffer.alloc(width * height * 4);
        for (let y = 0, out = 0, i = 0; y < height; y++) {
            if (filteredRows) i++; // The reduced PNG rows each begin with filter 0.
            for (let x = 0; x < width; x++, i += channels) {
                rgba[out++] = data[i];
                rgba[out++] = data[channels < 3 ? i : i + 1];
                rgba[out++] = data[channels < 3 ? i : i + 2];
                rgba[out++] = channels % 2 ? 255 : data[i + channels - 1];
            }
        }
    }
    const payload = Buffer.alloc(4 + layout.bytes);
    payload.write(BLOCK_TAGS[layout.format], 0, "ascii");
    for (const level of layout.levels) {
        if (width !== level.width || height !== level.height) {
            const next = Buffer.alloc(4 * level.width * level.height);
            reduce(rgba, width, height, 4, level.width, level.height, true, (x, y, values) => {
                const dest = 4 * (y * level.width + x);
                for (let c = 0; c < 4; c++) next[dest + c] = Math.round(values[c]);
            });
            rgba = next; width = level.width; height = level.height;
        }
        writeBlockMip(rgba, width, height, payload, 4 + level.offset, layout.format);
    }
    stats.compressed = (stats.compressed ?? 0) + 1;
    return Buffer.concat([png.subarray(0, 33), chunk(BLOCK_CHUNK, payload), png.subarray(33)]);
}

/** Recompress the original filtered rows when no resizing was requested. Keep
 * non-PNG formats, APNG, interlaced images and unsupported sample layouts intact. */
export function cookPng(bytes: Buffer, options: CookOptions, stats: CookStats, artwork = false, linearMap = false) {
    const keep = () => { stats.skipped++; return bytes; };
    if (!bytes.subarray(0, 8).equals(PNG)) return keep();
    const parts: { name: string; chunk: Buffer }[] = [];
    const compressed: Buffer[] = [];
    let ended = false;
    for (let at = 8; at < bytes.length;) {
        if (at + 12 > bytes.length || parts.length >= 8192 || ended) throw new Error("Invalid PNG chunk table.");
        const end = at + 12 + bytes.readUInt32BE(at);
        if (end > bytes.length || crc32(bytes.subarray(at + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) {
            throw new Error("Invalid PNG length or checksum.");
        }
        const name = bytes.toString("latin1", at + 4, at + 8);
        if (name === "IHDR" && (at !== 8 || end - at !== 25)) throw new Error("Invalid PNG header.");
        if (name === "IDAT") {
            if (compressed.length && parts[parts.length - 1].name !== "IDAT") throw new Error("Invalid PNG image data order.");
            compressed.push(bytes.subarray(at + 8, end - 4));
        }
        if (name === "IEND") {
            if (end - at !== 12) throw new Error("Invalid PNG end marker.");
            ended = true;
        }
        parts.push({ name, chunk: bytes.subarray(at, end) });
        at = end;
    }
    if (parts[0]?.name !== "IHDR" || !ended || !compressed.length) throw new Error("Incomplete PNG image.");
    const header = Buffer.from(bytes.subarray(16, 29));
    const width = header.readUInt32BE(0), height = header.readUInt32BE(4);
    const { w, h } = dimensions(width, height, artwork ? 0 : options.maxTextureSize, stats);
    const resize = w !== width || h !== height;
    let channels = [1, 0, 3, 1, 2, 0, 4][header[9]];
    if (!channels || header[8] !== 8 || header[10] || header[11] || header[12] ||
        parts.some(p => p.name === "acTL" || (/^[A-Z]/.test(p.name) && !["IHDR", "IDAT", "IEND", "PLTE"].includes(p.name)))) {
        return keep();
    }
    const format = artwork || linearMap ? "none" : options.textureCompression ?? "none";
    let layout = format !== "none" ? blockLayout(w, h, format) : null;
    if (format !== "none" && !layout) stats.compressionSkipped = (stats.compressionSkipped ?? 0) + 1;
    // Remove stale blocks even if the new cook disables compression or falls back to PNG.
    if (parts.some(p => p.name === BLOCK_CHUNK)) {
        bytes = Buffer.concat([PNG, ...parts.filter(p => p.name !== BLOCK_CHUNK).map(p => p.chunk)]);
    }
    if (!resize && !options.optimize && !layout) return bytes;
    const rawSize = height * (1 + width * channels);
    let raw = inflateSync(Buffer.concat(compressed), { maxOutputLength: rawSize });
    if (raw.length !== rawSize) throw new Error("Invalid PNG scanline length.");
    for (let i = 0; i < raw.length; i += 1 + width * channels) {
        if (raw[i] > 4) throw new Error("Invalid PNG scanline filter.");
    }
    function assemble() {
        if (!resize && !options.optimize) return bytes;
        const level = { web: 9, windows: 6, linux: 2 }[options.target];
        const idat = chunk("IDAT", deflateSync(raw, { level }));
        const result = [PNG];
        let inserted = false;
        for (const part of parts) {
            if (part.name === BLOCK_CHUNK) continue;
            if (part.name === "IDAT") {
                if (!inserted) result.push(idat);
                inserted = true;
            } else if (part.name === "IHDR") result.push(chunk("IHDR", header));
            else if (!resize || ["IEND", "gAMA", "sRGB", "cHRM", "iCCP", "pHYs"].includes(part.name)) result.push(part.chunk);
        }
        const output = Buffer.concat(result);
        return resize || output.length < bytes.length ? output : bytes;
    }
    // Save the original filtered rows before unfiltering them in place.
    const original = resize ? undefined : assemble();
    if (resize || layout) {
        unfilter(raw, width * channels, channels);
        const transparent = parts.find(p => p.name === "tRNS")?.chunk.subarray(8, -4);
        if (header[9] === 3) {
            // Expand the palette before filtering. Averaging palette indices
            // would select unrelated colours and lose partial alpha coverage.
            const palette = parts.find(p => p.name === "PLTE")?.chunk.subarray(8, -4);
            if (!palette || palette.length % 3 || palette.length > 768) throw new Error("Invalid PNG palette.");
            const pixels = Buffer.alloc(width * height * 4);
            for (let i = 0; i < width * height; i++) {
                const index = raw[i];
                if (3 * index >= palette.length) throw new Error("Invalid PNG palette index.");
                for (let c = 0; c < 3; c++) pixels[4 * i + c] = palette[3 * index + c];
                pixels[4 * i + 3] = transparent?.[index] ?? 255;
            }
            raw = pixels;
            channels = 4;
            header[9] = 6;
        } else if (transparent) {
            if (transparent.length !== 2 * channels || channels % 2 === 0) throw new Error("Invalid PNG transparency key.");
            const pixels = Buffer.alloc(width * height * (channels + 1));
            for (let i = 0; i < width * height; i++) {
                let alpha = 0;
                for (let c = 0; c < channels; c++) {
                    const value = raw[i * channels + c];
                    if (transparent.readUInt16BE(c * 2) !== value) alpha = 255;
                    pixels[i * (channels + 1) + c] = value;
                }
                pixels[i * (channels + 1) + channels] = alpha;
            }
            raw = pixels;
            channels++;
            header[9] += 4;
        }
        // RGB-only formats must preserve even a single translucent texel.
        // Inspect expanded source samples before resizing can round alpha up.
        if (layout && layout.format !== "bc3" && channels % 2 === 0) {
            for (let i = channels - 1; i < width * height * channels; i += channels) {
                if (raw[i] === 255) continue;
                layout = null;
                stats.compressionSkipped = (stats.compressionSkipped ?? 0) + 1;
                break;
            }
        }
    }
    if (resize) {
        const reduced = Buffer.alloc(h * (w * channels + 1));
        reduce(raw, width, height, channels, w, h, !linearMap, (x, y, values) => {
            const dest = y * (w * channels + 1) + x * channels + 1;
            for (let c = 0; c < channels; c++) reduced[dest + c] = Math.round(values[c]);
        });
        raw = reduced;
        header.writeUInt32BE(w, 0);
        header.writeUInt32BE(h, 4);
        stats.resized++;
    }
    const fallback = original ?? assemble();
    return layout ? withBlocks(fallback, layout, raw, channels, resize, stats) : fallback;
}

/** Encode a planar Radiance scanline with bounded literal and run packets. */
function writeChannel(line: Buffer, result: Buffer, offset: number) {
    let at = 0;
    while (at < line.length) {
        const start = at++;
        while (at - start < 127 && line[at] === line[start]) at++;
        if (at - start >= 4) {
            result[offset++] = 128 + at - start;
            result[offset++] = line[start];
        } else {
            while (at < line.length && at - start < 128 &&
                !(line[at] === line[at + 1] && line[at] === line[at + 2] && line[at] === line[at + 3])) at++;
            result[offset++] = at - start;
            line.copy(result, offset, start, at);
            offset += at - start;
        }
    }
    return offset;
}

export function cookEnvironment(bytes: Buffer, options: CookOptions, stats: CookStats) {
    const { width, height, rgb } = decodeRadianceHdr(bytes);
    const { w, h } = dimensions(width, height, options.maxTextureSize, stats);
    if (w === width && h === height) return bytes;
    const header = Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${h} +X ${w}\n`);
    const out = Buffer.alloc(Math.min(16 * 1024 * 1024, header.length + h * (4 + w * 8)));
    let at = header.copy(out);
    const row = Buffer.alloc(w * 4);
    reduce(rgb, width, height, 3, w, h, false, (x, _y, values) => {
        const maximum = Math.max(...values);
        const exponent = maximum === 0 ? 0 : Math.max(1, Math.min(255, Math.floor(Math.log2(maximum)) + 129));
        const scale = exponent ? 2 ** (136 - exponent) : 0;
        for (let c = 0; c < 3; c++) row[c * w + x] = Math.min(255, Math.round(values[c] * scale));
        row[w * 3 + x] = exponent;
        if (x < w - 1) return;
        if (w < 8) {
            for (let i = 0; i < w; i++) for (let c = 0; c < 4; c++) out[at++] = row[c * w + i];
        } else {
            out[at++] = 2; out[at++] = 2; out[at++] = w >> 8; out[at++] = w & 255;
            for (let c = 0; c < 4; c++) at = writeChannel(row.subarray(c * w, c * w + w), out, at);
        }
        if (at > out.length) throw new Error("Cooked HDR exceeds 16 MiB. Reduce the texture size.");
    });
    stats.resized++;
    return out.subarray(0, at);
}
