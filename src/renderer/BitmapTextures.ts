/**
 * @module BitmapTextures
 * @description Reuse decoded 2D bitmaps across WebGL draws in one context.
 */

type Bitmap = HTMLCanvasElement | HTMLImageElement;
type Entry = { texture: WebGLTexture; bytes: number; used: boolean };

// Bound the retained RGBA pixels and the number of small allocations independently.
// The draw path always has one additional scratch texture for overflow.
const MAX_BYTES = 64 * 1024 * 1024;
const MAX_ENTRIES = 64;

export class BitmapTextures {
    private readonly entries = new Map<Bitmap, Entry>();
    private bytes = 0;
    private lastScratch: Bitmap | null = null;

    constructor(private readonly gl: WebGLRenderingContext, private readonly scratch: WebGLTexture) {}

    /** The caller selects the texture unit. Each decoded bitmap is immutable after publication. */
    bind(source: Bitmap, pixelated: boolean): void {
        const { gl } = this;
        const held = this.entries.get(source);
        if (held) {
            held.used = true;
            gl.bindTexture(gl.TEXTURE_2D, held.texture);
        } else {
            const bytes = "naturalWidth" in source
                ? source.naturalWidth * source.naturalHeight * 4
                : source.width * source.height * 4;
            // Keep frequently used entries even if a scene exceeds the budget. Evicting
            // the oldest on every miss would upload the whole scene on every redraw.
            const texture = this.entries.size < MAX_ENTRIES && this.bytes + bytes <= MAX_BYTES
                ? gl.createTexture() : null;
            gl.bindTexture(gl.TEXTURE_2D, texture ?? this.scratch);
            if (texture || this.lastScratch !== source) {
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
                gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
                if (texture) {
                    this.entries.set(source, { texture, bytes, used: true });
                    this.bytes += bytes;
                } else {
                    this.lastScratch = source;
                }
            }
        }
        // The same bitmap may appear in two shapes with different sampling modes.
        const filter = pixelated ? gl.NEAREST : gl.LINEAR;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    }

    /** Retire removed layers, old brush strokes and previous text scales after their last frame. */
    finishFrame(): void {
        this.lastScratch = null;
        for (const [source, entry] of this.entries) {
            if (entry.used) {
                entry.used = false;
            } else {
                this.gl.deleteTexture(entry.texture);
                this.bytes -= entry.bytes;
                this.entries.delete(source);
            }
        }
    }
}
