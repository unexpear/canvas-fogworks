/** @module GameBranding.test @description Portable display identity, native icon validation and independent progress hashes. */
import { desktopIdentity, BUILTIN_PRESETS, readExportPreset } from "../core/export/ExportPresets";
import { gameHtml } from "../core/export/GameExport";
import { serializeDocument } from "../core/document/Serializer";
import { gameReference } from "../core/examples/ReferenceProjects";
import { validateGameBranding } from "./GameBranding";
import { collectGamePackage, game3DHtml } from "./GamePackageExport";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const icon = "iVBORw0KGgoAAAANSUhEUgAAAQAAAAEACAYAAABccqhmAAABFUlEQVR4nO3BMQEAAADCoPVP7WsIo"
    + "A".repeat(339) + "eAMBPAABPO1TCQAAAABJRU5ErkJggg==";
const branding = { title: "Copper & Sky", version: "1.2.3", icon };

test("portable identity does not shadow runtime files and icons require an intact PNG", () => {
    expect(desktopIdentity(branding)).toEqual({ name: "copper-sky", productName: branding.title, version: "1.2.3" });
    expect(desktopIdentity({ ...branding, title: "Chrome Sandbox" }).name).toBe("fogworks-game");
    expect(validateGameBranding(branding)).toEqual(branding);
    const bytes = Buffer.from(icon, "base64");
    bytes[76]++;
    expect(() => validateGameBranding({ ...branding, icon: bytes.toString("base64") })).toThrow(/checksum/);
    expect(() => readExportPreset(JSON.stringify({ ...BUILTIN_PRESETS.source, branding: { ...branding, icon: icon.repeat(1024) } })))
        .toThrow(/8 KiB/);
});

test("both HTML players show the game name and version with the same save identity as the unbranded game", async () => {
    const file = resolve(__dirname, "../../reference-projects/animated-3d.vde");
    const serialized = await collectGamePackage(file, readFileSync(file, "utf8"));
    const bundle = Buffer.from("Player");
    const entry = { entry: "only", levels: { only: { content: serializeDocument(gameReference()), links: {} } } };
    const html2d = (brand?: typeof branding) => gameHtml(entry, bundle.toString("base64"), brand);
    const html3d = (brand?: typeof branding) => game3DHtml(serialized, bundle, undefined, brand);
    for (const html of [html2d, html3d]) {
        const body = html(branding);
        expect(body).toContain("<title>Copper &amp; Sky</title>");
        expect(body).toContain("data:image/png;base64," + icon);
        expect(body).toContain("v1.2.3");
        expect(body.slice(body.indexOf("<script"))).toBe(html().slice(html().indexOf("<script")));
        expect(() => html({ ...branding, title: "</title><script>" })).toThrow(/title/);
    }
});
