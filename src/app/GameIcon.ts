/** @module GameIcon @description Normalize a local square PNG to one portable 256px game icon. */
export async function gameIcon(file: File): Promise<string> {
    if (file.size < 33 || file.size > 4 * 1024 * 1024) throw new Error("Choose a PNG icon up to 4 MiB.");
    const header = new DataView(await file.slice(0, 24).arrayBuffer());
    if (header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
        header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) throw new Error("Choose a PNG game icon.");
    const size = header.getUint32(16);
    if (!size || size > 2048 || size !== header.getUint32(20)) throw new Error("Use a square PNG up to 2048×2048.");
    const image = await createImageBitmap(file);
    try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 256;
        const context = canvas.getContext("2d");
        if (!context) throw new Error("Could not prepare this icon.");
        context.imageSmoothingEnabled = size > 256;
        context.imageSmoothingQuality = "high";
        context.drawImage(image, 0, 0, 256, 256);
        return canvas.toDataURL("image/png").split(",")[1];
    } finally { image.close(); }
}
