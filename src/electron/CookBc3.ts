/**
 * @module CookBc3
 * @description Encode BC1 and BC3 colour endpoints and selectors and tile native texture mip levels.
 */
import type { BlockFormat } from "../renderer/Bc3Texture";
import { writeEtc1Block } from "./CookEtc1";

// Quantize the two colour endpoints to RGB565 before fitting selectors.
function rgb565(r: number, g: number, b: number) {
    const quantize = (value: number, steps: number) => Math.max(0, Math.min(steps, Math.round(value * steps / 255)));
    return (quantize(r, 31) << 11) | (quantize(g, 63) << 5) | quantize(b, 31);
}
function unpack(color: number, palette: Uint8Array, at: number) {
    const r = color >> 11, g = (color >> 5) & 63, b = color & 31;
    palette[at] = (r << 3) | (r >> 2);
    palette[at + 1] = (g << 2) | (g >> 4);
    palette[at + 2] = (b << 3) | (b >> 2);
}

function encodeBlock(pixels: Uint8Array, palette: Uint8Array, output: Buffer, offset: number, bc3: boolean) {
    let low = 255, high = 0;
    let r = 0, g = 0, b = 0, weight = 0;
    for (let i = 0; i < 64; i += 4) {
        const a = pixels[i + 3];
        low = Math.min(low, a); high = Math.max(high, a);
        r += a * pixels[i]; g += a * pixels[i + 1]; b += a * pixels[i + 2]; weight += a;
    }

    if (bc3) {
        // Alpha uses two exact endpoints and six equally spaced interpolants.
        output[offset] = high;
        output[offset + 1] = low;
        let alpha = 0;
        if (high !== low) for (let i = 63; i >= 3; i -= 4) {
            const step = Math.round(7 * (high - pixels[i]) / (high - low));
            alpha = alpha * 8 + (step === 0 ? 0 : step === 7 ? 1 : step + 1);
        }
        output.writeUIntLE(alpha, offset + 2, 6);
        offset += 8;
    }
    if (!weight) return; // Fully transparent. The output buffer is zero-filled.
    r /= weight; g /= weight; b /= weight;

    // Start with the furthest visible texel from the average, then span the
    // block along that axis. Transparent border colours cannot skew the fit.
    let dr = 0, dg = 0, db = 0, distance = -1;
    for (let i = 0; i < 64; i += 4) {
        const x = pixels[i] - r, y = pixels[i + 1] - g, z = pixels[i + 2] - b;
        const error = (x * x + y * y + z * z) * pixels[i + 3];
        if (error > distance) { distance = error; dr = x; dg = y; db = z; }
    }
    let min = Infinity, max = -Infinity, first = 0, last = 0;
    for (let i = 0; i < 64; i += 4) {
        if (!pixels[i + 3]) continue;
        const t = dr * pixels[i] + dg * pixels[i + 1] + db * pixels[i + 2];
        if (t < min) { min = t; first = i; }
        if (t > max) { max = t; last = i; }
    }
    let color0 = rgb565(pixels[first], pixels[first + 1], pixels[first + 2]);
    let color1 = rgb565(pixels[last], pixels[last + 1], pixels[last + 2]);
    let best = Infinity;
    for (let pass = 0; pass < 2; pass++) {
        // BC1 only uses the four-colour palette with strictly descending endpoints.
        if (!bc3 && color0 <= color1) {
            if (color0 < color1) [color0, color1] = [color1, color0];
            else if (color0 === 0xffff) color1--;
            else color0++;
        }
        unpack(color0, palette, 0);
        unpack(color1, palette, 3);
        for (let c = 0; c < 3; c++) {
            palette[6 + c] = Math.round((2 * palette[c] + palette[3 + c]) / 3);
            palette[9 + c] = Math.round((palette[c] + 2 * palette[3 + c]) / 3);
        }
        let selectors = 0, error = 0;
        let uu = 0, vv = 0, uv = 0, ur = 0, ug = 0, ub = 0, vr = 0, vg = 0, vb = 0;
        for (let i = 0; i < 64; i += 4) {
            const red = pixels[i], green = pixels[i + 1], blue = pixels[i + 2], opacity = pixels[i + 3];
            let nearest = 0, d = Infinity;
            for (let j = 0; j < 12; j += 3) {
                const x = red - palette[j], y = green - palette[j + 1], z = blue - palette[j + 2];
                const value = x * x + y * y + z * z;
                if (value < d) { d = value; nearest = j / 3; }
            }
            selectors |= nearest << (i / 2);
            error += d * opacity;
            const u = nearest === 0 ? 3 : nearest === 1 ? 0 : nearest === 2 ? 2 : 1, v = 3 - u;
            uu += opacity * u * u; vv += opacity * v * v; uv += opacity * u * v;
            ur += opacity * u * red; ug += opacity * u * green; ub += opacity * u * blue;
            vr += opacity * v * red; vg += opacity * v * green; vb += opacity * v * blue;
        }
        if (error >= best) break;
        best = error;
        output.writeUInt16LE(color0, offset);
        output.writeUInt16LE(color1, offset + 2);
        output.writeUInt32LE(selectors >>> 0, offset + 4);

        // One weighted least-squares refinement with the chosen selectors.
        const det = uu * vv - uv * uv;
        if (pass || !error || !det) break;
        color0 = rgb565(3 * (ur * vv - vr * uv) / det, 3 * (ug * vv - vg * uv) / det, 3 * (ub * vv - vb * uv) / det);
        color1 = rgb565(3 * (vr * uu - ur * uv) / det, 3 * (vg * uu - ug * uv) / det, 3 * (vb * uu - ub * uv) / det);
    }
}

/** The final mip levels can be smaller than one block. Replicate edge texels. */
export function writeBlockMip(data: Uint8Array, width: number, height: number, output: Buffer, offset: number, format: BlockFormat) {
    const pixels = new Uint8Array(64), palette = new Uint8Array(12);
    for (let y = 0; y < height; y += 4) for (let x = 0; x < width; x += 4) {
        let dest = 0;
        for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
            const at = 4 * (Math.min(height - 1, y + j) * width + Math.min(width - 1, x + i));
            for (let c = 0; c < 4; c++) pixels[dest++] = data[at + c];
        }
        if (format === "etc1") writeEtc1Block(pixels, palette, output, offset);
        else encodeBlock(pixels, palette, output, offset, format === "bc3");
        offset += format === "bc3" ? 16 : 8;
    }
}
