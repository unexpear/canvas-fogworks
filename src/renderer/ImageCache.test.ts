/** @jest-environment jsdom */

import { imageGeneration, resolveSurface, surfaceUrl } from "./ImageCache";
import { rasterHref } from "./RenderModel";
import * as codec from "../core/paint/PixelCodec";

// Both are valid 1×1 surfaces. Their position-weighted sums are both 2695.
const first = "AQEAUCr/";
const second = "AQEBASr/";

describe("painted surfaces", () => {
    const imageData = Object.getOwnPropertyDescriptor(globalThis, "ImageData");
    const putImageData = jest.fn();

    beforeEach(() => {
        Object.defineProperty(globalThis, "ImageData", { configurable: true, value: class {
            constructor(readonly data: Uint8ClampedArray) {}
        } });
        jest.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ putImageData } as unknown as CanvasRenderingContext2D);
    });
    afterEach(() => {
        jest.restoreAllMocks();
        putImageData.mockClear();
        if (imageData) Object.defineProperty(globalThis, "ImageData", imageData);
        else Reflect.deleteProperty(globalThis, "ImageData");
    });

    test("a new payload with the same href refreshes both canvas pixels and the lazy SVG URL", () => {
        const surface = { data: first, width: 1, height: 1 };
        const href = rasterHref("sprite", surface);
        const start = imageGeneration();
        const png = jest.spyOn(HTMLCanvasElement.prototype, "toDataURL")
            .mockReturnValueOnce("first.png").mockReturnValueOnce("second.png");
        const original = resolveSurface(href, surface);
        expect(original).not.toBeNull();
        expect(resolveSurface(href, surface)).toBe(original);
        expect(png).not.toHaveBeenCalled();
        expect(surfaceUrl(href, surface)).toBe("first.png");
        expect(surfaceUrl(href, surface)).toBe("first.png");

        surface.data = second;
        expect(rasterHref("sprite", surface)).toBe(href);
        expect(resolveSurface(href, surface)).not.toBe(original);
        expect(surfaceUrl(href, surface)).toBe("second.png");
        expect(png).toHaveBeenCalledTimes(2);
        expect(putImageData.mock.calls.map(([pixels]) => Array.from(pixels.data)))
            .toEqual([[0, 80, 42, 255], [1, 1, 42, 255]]);
        expect(imageGeneration()).toBe(start + 2);
    });

    test("a failed decode is remembered only for those dimensions and bytes", () => {
        const decode = jest.spyOn(codec, "decodeSurface");
        const surface = { data: first, width: 2, height: 1 };
        const href = rasterHref("layer", surface);
        expect(resolveSurface(href, surface)).toBeNull();
        expect(surfaceUrl(href, surface)).toBeNull();
        expect(decode).toHaveBeenCalledTimes(1);
        surface.width = 1;
        expect(resolveSurface(href, surface)).not.toBeNull();
        surface.data = "";
        expect(resolveSurface(href, surface)).toBeNull();
        surface.data = second;
        expect(resolveSurface(href, surface)).not.toBeNull();
        expect(decode).toHaveBeenCalledTimes(4);
    });

    test("namespaced layer ids and separate projects can draw concurrently", () => {
        const a = { data: first, width: 1, height: 1 };
        const b = { data: second, width: 1, height: 1 };
        const href = rasterHref("instance:a", a);
        const original = resolveSurface(href, a);
        const alternate = resolveSurface(rasterHref("instance:a", b), b);
        expect(alternate).not.toBe(original);
        expect(resolveSurface(rasterHref("instance:b", b), b)).toBe(alternate);
        expect(resolveSurface(href, a)).toBe(original);
        expect(putImageData).toHaveBeenCalledTimes(2);
    });
});
