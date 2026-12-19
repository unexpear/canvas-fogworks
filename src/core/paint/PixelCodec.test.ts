import { decodeSurface, encodeSurface } from "./PixelCodec";

// Every pixel differs from its neighbour, so the version 1 payload is known
// without using the decoder. Start the RGBA view one byte into a larger buffer.
function singlePixelRuns(height: number) {
    const width = 1024;
    const count = width * height;
    const data = new Uint8ClampedArray(count * 4 + 2).subarray(1, -1);
    const payload = Buffer.alloc(1 + count * 5);
    payload[0] = 1;
    for (let i = 0; i < count; i++) {
        const pixel = [i & 255, i >> 8, 73, 255 - (i & 255)];
        data.set(pixel, i * 4);
        payload.set([1, ...pixel], 1 + i * 5);
    }
    return { buffer: { width, height, data }, payload };
}

// A full block has 24,576 runs. Exercise an exact fit, then one and two joins.
test.each([24, 25, 49])("1024 by %i pixels keep one continuous base64 payload", height => {
    const { buffer, payload } = singlePixelRuns(height);
    const encoded = encodeSurface(buffer);
    expect(encoded.rawBytes).toBe(buffer.data.length);
    expect(encoded.packedBytes).toBe(payload.length);
    expect(encoded.data).toBe(payload.toString("base64"));
    const decoded = decodeSurface(encoded.data, buffer.width, height)!;
    expect(Buffer.from(decoded.data).equals(Buffer.from(buffer.data))).toBe(true);
});

test("a flat run crosses row boundaries and splits only at the count limit", () => {
    const data = new Uint8ClampedArray(256 * 4);
    for (let i = 0; i < data.length; i += 4) data.set([16, 9, 241, 0], i);
    const encoded = encodeSurface({ width: 16, height: 16, data });
    expect([...Buffer.from(encoded.data, "base64")]).toEqual([1, 255, 16, 9, 241, 0, 1, 16, 9, 241, 0]);
});

test("a zero-length run is rejected even when the remaining pixels fill the surface", () => {
    const encoded = Buffer.from([1, 0, 11, 12, 13, 14, 1, 21, 22, 23, 24]).toString("base64");
    expect(decodeSurface(encoded, 1, 1)).toBeNull();
});

test("browser base64 functions produce the same bytes without Node Buffer", () => {
    const { buffer, payload } = singlePixelRuns(25);
    const original = Object.getOwnPropertyDescriptor(globalThis, "Buffer")!;
    let encoded, decoded;
    try {
        Object.defineProperty(globalThis, "Buffer", { configurable: true, value: undefined });
        encoded = encodeSurface(buffer);
        decoded = decodeSurface(encoded.data, buffer.width, buffer.height);
    } finally {
        Object.defineProperty(globalThis, "Buffer", original);
    }
    expect(encoded.data).toBe(payload.toString("base64"));
    expect(Buffer.from(decoded!.data).equals(Buffer.from(buffer.data))).toBe(true);
});
