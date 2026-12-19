import { BitmapTextures } from "./BitmapTextures";

function setup() {
    const gl = {
        TEXTURE_2D: 1, TEXTURE_MIN_FILTER: 2, TEXTURE_MAG_FILTER: 3, NEAREST: 4, LINEAR: 5,
        createTexture: jest.fn((): WebGLTexture | null => ({})),
        bindTexture: jest.fn(), texImage2D: jest.fn(), texParameteri: jest.fn(), deleteTexture: jest.fn()
    };
    const scratch = {};
    return { gl, scratch, textures: new BitmapTextures(gl as unknown as WebGLRenderingContext, scratch) };
}
const canvas = (size = 16) => ({ width: size, height: size } as HTMLCanvasElement);

test("alternating layers upload once, switch filters per draw and retire replaced pixels", () => {
    const { gl, textures } = setup();
    const a = canvas(), b = canvas(), stroke = canvas();
    textures.bind(a, true);
    const first = gl.createTexture.mock.results[0].value;
    expect(gl.texParameteri).toHaveBeenCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    textures.bind(b, true);
    textures.finishFrame();
    textures.bind(a, false);
    expect(gl.bindTexture.mock.lastCall![1]).toBe(first);
    expect(gl.texParameteri).toHaveBeenLastCalledWith(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    textures.bind(b, true);
    textures.finishFrame();
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    expect(gl.deleteTexture).not.toHaveBeenCalled();
    textures.bind(stroke, true);
    textures.bind(b, true);
    textures.finishFrame();
    expect(gl.texImage2D.mock.calls.map(call => call[5])).toEqual([a, b, stroke]);
    expect(gl.deleteTexture.mock.calls[0][0]).toBe(first);
    textures.finishFrame();
    expect(gl.deleteTexture).toHaveBeenCalledTimes(3);
});

test("pixel budget counts natural size, uses scratch for overflow and recovers after eviction", () => {
    const { gl, scratch, textures } = setup();
    const sheet = { width: 1, height: 1, naturalWidth: 4096, naturalHeight: 4096 } as HTMLImageElement;
    const other = canvas();
    textures.bind(sheet, true);
    textures.bind(other, false);
    textures.bind(other, true);
    expect(gl.bindTexture.mock.lastCall![1]).toBe(scratch);
    expect(gl.createTexture).toHaveBeenCalledTimes(1);
    expect(gl.texImage2D).toHaveBeenCalledTimes(2);
    textures.finishFrame();
    textures.finishFrame();
    textures.bind(other, false);
    expect(gl.createTexture).toHaveBeenCalledTimes(2);
    expect(gl.bindTexture.mock.lastCall![1]).not.toBe(scratch);
});

test("small textures have an independent count limit and allocation failure still draws", () => {
    const { gl, textures, scratch } = setup();
    gl.createTexture.mockReturnValueOnce(null);
    textures.bind(canvas(), true);
    expect(gl.bindTexture.mock.calls[0][1]).toBe(scratch);
    for (let i = 0; i < 65; i++) textures.bind(canvas(), true);
    expect(gl.createTexture).toHaveBeenCalledTimes(65);
    expect(gl.texImage2D).toHaveBeenCalledTimes(66);
    expect(gl.bindTexture.mock.lastCall![1]).toBe(scratch);
});
