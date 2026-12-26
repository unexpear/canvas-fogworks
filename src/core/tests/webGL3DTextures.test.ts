/** @jest-environment jsdom */

import { Draw3D, Frame3D, MAT4_IDENTITY } from "../../renderer/Scene3D";
import { disposeWebGL3D, emitWebGL3D, invalidateWebGL3DSource, MAX_UPLOAD_QUEUE_3D } from "../../renderer/emitWebGL3D";
import { cookPng } from "../../electron/CookTextures";

function frame(sources: string[]): Frame3D {
    const draws = sources.map((source, index): Draw3D => ({
        nodeId: String(index), model: [...MAT4_IDENTITY], color: [1, 1, 1, 1], unlit: true,
        primitive: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
            normals: null, uvs: null, indices: new Uint32Array([0, 1, 2]), material: null },
        baseColorTexture: source, baseColorTextureInfo: null, metallicRoughnessTexture: null,
        metallicRoughnessTextureInfo: null, normalTexture: null, normalTextureInfo: null,
        normalScale: 1, emissiveTexture: null, emissiveTextureInfo: null, emissive: [0, 0, 0],
        metallic: 0, roughness: 1, doubleSided: false, alphaMode: "OPAQUE", alphaCutoff: 0.5
    }));
    return { view: [...MAT4_IDENTITY], projection: [...MAT4_IDENTITY], draws, lights: [],
        cameraNodeId: null, cameraPosition: [0, 0, 5], worlds: new Map(), environment: null, shadow: null };
}

// Drive the production renderer with deterministic decode and animation timing. Only count
// decoded image uploads, excluding texture placeholders and framebuffer allocations.
function viewport() {
    const canvas = document.createElement("canvas");
    const images: HTMLImageElement[] = [], uploaded: HTMLImageElement[] = [];
    const animation: FrameRequestCallback[] = [];
    jest.spyOn(window, "Image").mockImplementation(() => {
        const image = document.createElement("img");
        image.width = image.height = 2;
        images.push(image);
        return image;
    });
    jest.spyOn(window, "requestAnimationFrame").mockImplementation(callback => animation.push(callback));
    const draw = jest.fn(), normalMatrices: Float32Array[] = [];
    const calls: Record<string, unknown> = {
        getShaderParameter: () => true, getProgramParameter: () => true,
        uniformMatrix3fv: (_location: unknown, _transpose: boolean, value: Float32Array) => normalMatrices.push(value),
        FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1, drawElements: draw,
        texImage2D: (...args: unknown[]) => {
            if (args[5] instanceof HTMLImageElement) uploaded.push(args[5]);
        }
    };
    const gl = new Proxy(calls, { get: (target, key: string) =>
        target[key] ?? (key.startsWith("create") ? () => ({}) : () => undefined) });
    Object.defineProperty(canvas, "getContext", { value: () => gl });
    const tick = () => animation.splice(0).forEach(callback => callback(0));
    return { canvas, images, uploaded, tick, draw, animation, normalMatrices, calls };
}

afterEach(() => jest.restoreAllMocks());

function compressedViewport(textureCompression: "bc1" | "bc3" | "etc1" = "bc3") {
    const view = viewport();
    const native = jest.fn(), generateMipmap = jest.fn();
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAYAAACzzX7wAAAAE0lEQVR4nGP4z8DwHxljgbRWAABhBD/BffB2WwAAAABJRU5ErkJggg==", "base64");
    const source = "data:image/png;base64," + cookPng(png, { maxTextureSize: 0, optimize: false, target: "web",
        textureCompression }, { pixels: 0, resized: 0, indices: 0, skipped: 0 }).toString("base64");
    Object.assign(view.calls, {
        compressedTexImage2D: native, generateMipmap,
        getParameter: () => 8192, NO_ERROR: 0, getError: () => 0,
        getExtension: (name: string) => {
            if (name === "WEBGL_compressed_texture_s3tc") return { COMPRESSED_RGBA_S3TC_DXT5_EXT: 0x83f3, COMPRESSED_RGB_S3TC_DXT1_EXT: 0x83f0 };
            if (name === "WEBGL_compressed_texture_etc1") return { COMPRESSED_RGB_ETC1_WEBGL: 0x8d64 };
            return null;
        }
    });
    return { ...view, native, generateMipmap, source };
}

test.each([
    { name: "bc3", code: 0x83f3, size: 16 },
    { name: "bc1", code: 0x83f0, size: 8 },
    { name: "etc1", code: 0x8d64, size: 8 },
    { name: "etc1", code: 0x9274, size: 8 }
] as const)("the renderer uploads native $name levels with format $code once per sampler", ({ name, code, size }) => {
    const { canvas, native, generateMipmap, source, tick, images, calls } = compressedViewport(name);
    if (code === 0x9274) calls.getExtension = (ext: string) =>
        ext === "WEBGL_compressed_texture_etc" ? { COMPRESSED_RGB8_ETC2: code } : null;
    const scene = frame([source, source, source]);
    scene.draws[2].baseColorTextureInfo = { texCoord: 0, transform: { offset: [0,0], scale: [1,1], rotation: 0 },
        sampler: { minFilter: 9729, magFilter: 9729, wrapS: 33071, wrapT: 33071 } };
    expect(emitWebGL3D(canvas, scene)).toBe(true);
    expect(native).not.toHaveBeenCalled();
    tick();
    expect(native.mock.calls.map(([, level, format, width, height, , bytes]) => [level, format, width, height, bytes.length]))
        .toEqual([[0,code,8,4,2 * size], [1,code,4,2,size], [2,code,2,1,size], [3,code,1,1,size], [0,code,8,4,2 * size]]);
    expect(generateMipmap).not.toHaveBeenCalled();
    expect(images).toHaveLength(0);
    invalidateWebGL3DSource(canvas, source);
    emitWebGL3D(canvas, scene);
    disposeWebGL3D(canvas);
    tick();
    expect(native).toHaveBeenCalledTimes(5);
});

test.each([
    { name: "bc1", failure: "missing extension" },
    { name: "etc1", failure: "missing extension" },
    { name: "bc3", failure: "missing extension" },
    { name: "bc3", failure: "GPU error" },
    { name: "bc3", failure: "exception" }
] as const)("$name falls back to PNG after $failure", ({ name, failure }) => {
    const { canvas, native, calls, source, tick, images, uploaded, generateMipmap } = compressedViewport(name);
    if (failure === "missing extension") calls.getExtension = () => null;
    if (failure === "GPU error") calls.getError = () => 0x0502;
    if (failure === "exception") native.mockImplementation(() => { throw new Error("driver error"); });
    emitWebGL3D(canvas, frame([source]));
    tick();
    expect(images).toHaveLength(1);
    expect(images[0].getAttribute("src")).toBe(source);
    images[0].dispatchEvent(new Event("load"));
    tick();
    expect(uploaded).toEqual(images);
    expect(generateMipmap).toHaveBeenCalledTimes(1);
    disposeWebGL3D(canvas);
});

test("a device that cannot fit the BC3 base level receives a scaled PNG fallback", () => {
    const { canvas, native, calls, source, tick, images } = compressedViewport();
    const drawImage = jest.fn();
    jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ drawImage } as unknown as CanvasRenderingContext2D);
    calls.getParameter = () => 4;
    emitWebGL3D(canvas, frame([source]));
    tick();
    expect(native).not.toHaveBeenCalled();
    expect(images).toHaveLength(1);
    images[0].width = 8; images[0].height = 4;
    images[0].dispatchEvent(new Event("load"));
    tick();
    expect(drawImage).toHaveBeenCalledWith(images[0], 0, 0, 4, 2);
    disposeWebGL3D(canvas);
});

test("normal uploads preserve Z-up orientation, reflection and inverse scale at tiny model units", () => {
    const { canvas, normalMatrices } = viewport();
    const scene = frame(["uniform", "reflected", "collapsed"]);
    const s = 0.0001 * 0.5; // Minimum model import scale followed by an instance scale.
    scene.draws[0].model = [s, 0, 0, 0, 0, 0, -s, 0, 0, s, 0, 0, 2, 3, 4, 1];
    scene.draws[1].model = [-s, 0, 0, 0, 0, 0, -2 * s, 0, 0, 4 * s, 0, 0, 2, 3, 4, 1];
    scene.draws[2].model[0] = 0;
    expect(emitWebGL3D(canvas, scene)).toBe(true);
    // The vertex shader normalizes the result, so compare up to a positive scalar.
    const direction = (matrix: Float32Array) => Array.from(matrix, v => v === 0 ? 0 : v / Math.abs(matrix[0]));
    expect(direction(normalMatrices[0])).toEqual([1, 0, 0, 0, 0, -1, 0, 1, 0]);
    expect(direction(normalMatrices[1])).toEqual([-1, 0, 0, 0, 0, -.5, 0, .25, 0]);
    expect(direction(normalMatrices[2])).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    disposeWebGL3D(canvas);
});

test("a burst of textures eventually reaches the GPU in bounded batches without external repaints", () => {
    const { canvas, images, uploaded, tick, animation } = viewport();
    const sources = Array.from({ length: MAX_UPLOAD_QUEUE_3D + 9 }, (_, i) => `texture-${i}`);
    expect(emitWebGL3D(canvas, frame([...sources, sources[0]]))).toBe(true);
    const initialCount = images.length;
    let decoded = 0;
    for (let i = 0; i < sources.length; i++) {
        while (decoded < images.length) images[decoded++].dispatchEvent(new Event("load"));
        const before = uploaded.length;
        tick();
        expect(uploaded.length - before).toBeLessThanOrEqual(2);
        if (animation.length === 0 && images.length === decoded) break;
    }
    expect(uploaded.map(image => image.getAttribute("src"))).toEqual(sources);
    expect(initialCount).toBe(MAX_UPLOAD_QUEUE_3D);
    expect(animation).toHaveLength(0);
});

test("decode errors free all slots and retry only the deferred textures", () => {
    const { canvas, images, uploaded, tick, animation } = viewport();
    const broken = Array.from({ length: MAX_UPLOAD_QUEUE_3D }, (_, i) => `broken-${i}`);
    emitWebGL3D(canvas, frame([...broken, "valid"]));
    expect(images).toHaveLength(broken.length);
    images.forEach(image => image.dispatchEvent(new Event("error")));
    tick();
    expect(images).toHaveLength(broken.length + 1);
    const valid = images[broken.length];
    valid.dispatchEvent(new Event("load"));
    tick();
    expect(uploaded).toEqual([valid]);
    expect(images).toHaveLength(broken.length + 1);
    expect(animation).toHaveLength(0);
});

test("hot reload cancels queued uploads and pending decodes for the invalidated sources", () => {
    const { canvas, images, uploaded, tick } = viewport();
    const scene = frame(["queued", "decoding"]);
    emitWebGL3D(canvas, scene);
    images[0].dispatchEvent(new Event("load"));
    invalidateWebGL3DSource(canvas, "queued");
    invalidateWebGL3DSource(canvas, "decoding");
    emitWebGL3D(canvas, scene);
    images[1].dispatchEvent(new Event("load"));
    images[2].dispatchEvent(new Event("load"));
    images[3].dispatchEvent(new Event("load"));
    tick();
    expect(uploaded).toEqual(images.slice(2));
});

test.each(["lost", "restoring"])("disposal while %s prevents a stale redraw", phase => {
    const { canvas, images, uploaded, tick, draw } = viewport();
    emitWebGL3D(canvas, frame(["queued", "decoding"]));
    images[0].dispatchEvent(new Event("load"));
    canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
    if (phase === "lost") disposeWebGL3D(canvas);
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    if (phase === "restoring") disposeWebGL3D(canvas);
    draw.mockClear();
    images[1].dispatchEvent(new Event("load"));
    tick();
    expect(draw).not.toHaveBeenCalled();
    expect(uploaded).toHaveLength(0);
    expect(images).toHaveLength(2);
});

test("restoration replays the last frame unless a newer render supersedes it", () => {
    const { canvas, images, tick, draw } = viewport();
    emitWebGL3D(canvas, frame(["old"]));
    const restore = () => {
        canvas.dispatchEvent(new Event("webglcontextlost", { cancelable: true }));
        canvas.dispatchEvent(new Event("webglcontextrestored"));
    };
    restore();
    tick();
    expect(images).toHaveLength(2);
    restore();
    emitWebGL3D(canvas, frame(["new"]));
    draw.mockClear();
    tick();
    expect(draw).not.toHaveBeenCalled();
    expect(images).toHaveLength(3);
});
