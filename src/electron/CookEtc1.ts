/**
 * @module CookEtc1
 * @description Encode opaque 4×4 blocks using ETC1 individual mode for ETC1 and ETC2 RGB8 devices.
 */

// ETC1 selector order is +small, +large, -small, -large.
const modifiers = [[2, 8], [5, 17], [9, 29], [13, 42], [18, 60], [24, 80], [33, 106], [47, 183]]
    .map(([a, b]) => [a, b, -a, -b]);
const clamp = (n: number) => Math.max(0, Math.min(255, n));

// The source has row-major RGBA texels. The two selector bitplanes are column-major.
const partitions = [
    [0, 1, 4, 5, 8, 9, 12, 13, 2, 3, 6, 7, 10, 11, 14, 15],
    [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]
];

/** Fit both possible splits into two independent eight-texel palettes. No
 * per-block allocations, including the scratch palette shared by the mip. */
export function writeEtc1Block(pixels: Uint8Array, palette: Uint8Array, output: Buffer, offset: number) {
    let bestError = Infinity;
    for (let flip = 0; flip < 2; flip++) {
        const order = partitions[flip];
        let header = flip, selectors = 0, error = 0;
        for (let start = 0; start < 16 && error < bestError; start += 8) {
            let r = 0, g = 0, b = 0;
            for (let i = start; i < start + 8; i++) {
                const at = order[i] * 4;
                r += pixels[at]; g += pixels[at + 1]; b += pixels[at + 2];
            }
            // Individual mode stores the two base colours as interleaved RGB4.
            r = Math.round(r / (8 * 17)); g = Math.round(g / (8 * 17)); b = Math.round(b / (8 * 17));
            header |= ((r << 24) | (g << 16) | (b << 8)) << (start ? 0 : 4);
            let halfError = Infinity, halfSelectors = 0, table = 0;
            for (let t = 0; t < modifiers.length && halfError > 0; t++) {
                for (let s = 0; s < 4; s++) {
                    const delta = modifiers[t][s];
                    palette[s * 3] = clamp(r * 17 + delta);
                    palette[s * 3 + 1] = clamp(g * 17 + delta);
                    palette[s * 3 + 2] = clamp(b * 17 + delta);
                }
                let bits = 0, cost = 0;
                for (let i = start; i < start + 8 && cost < halfError; i++) {
                    const pixel = order[i], at = pixel * 4;
                    let nearest = 0, distance = Infinity;
                    for (let j = 0; j < 12; j += 3) {
                        const dr = pixels[at] - palette[j], dg = pixels[at + 1] - palette[j + 1];
                        const db = pixels[at + 2] - palette[j + 2];
                        const d = dr * dr + dg * dg + db * db;
                        if (d < distance) { distance = d; nearest = j / 3; }
                    }
                    cost += distance;
                    const bit = (pixel % 4) * 4 + (pixel >> 2);
                    bits |= ((nearest & 1) << bit) | ((nearest >> 1) << (bit + 16));
                }
                if (cost < halfError) { halfError = cost; halfSelectors = bits; table = t; }
            }
            error += halfError;
            selectors |= halfSelectors;
            header |= table << (start ? 2 : 5);
        }
        if (error >= bestError) break;
        bestError = error;
        output.writeUInt32BE(header >>> 0, offset);
        output.writeUInt32BE(selectors >>> 0, offset + 4);
        if (!error) break;
    }
}
