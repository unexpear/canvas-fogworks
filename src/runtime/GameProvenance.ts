/**
 * @module GameProvenance
 * @description Compute an unsigned manifest and file inventory for a desktop export or game update.
 */
import { createHash } from "node:crypto";
import { createPackageReader, type PackageFileKind, type PackageFont, type PackagePayloadFile } from "./GamePackage";
import type { PackageDiagnostic } from "./PackageProfile";

export interface ProvenanceIdentity { appVersion: string; sourceRevision: string | null }
export interface GameProvenance {
    format: "canvas-fogworks-game-provenance";
    version: 1;
    profile: "spatial3d-v1";
    packageFormat: "canvas-fogworks-game";
    packageVersion: 1;
    appVersion: string;
    sourceRevision: string | null;
    manifestSha256: string;
    authenticity: "unsigned";
    /** This exporter has no publisher identity. A non-null value is refused. */
    publisher: null;
    /** This exporter has no signature. A non-null value is refused. */
    signature: null;
    /** This exporter has no certificate. A non-null value is refused. */
    certificate: null;
    files: { id: string; kind: PackageFileKind; bytes: number; sha256: string; placement: "inline" | "stream" }[];
    fonts: { family: string; weight: number; italic: boolean; file: string; sha256: string }[];
    warnings: Pick<PackageDiagnostic, "code" | "feature" | "subject" | "detail">[];
}

/** Unsigned release identity. The manifest hash detects accidental damage, not a substituted publisher. */
export function gameProvenance(serialized: string, identity: ProvenanceIdentity): GameProvenance {
    if (!/^\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.(?:0|[1-9]\d*))?$/.test(identity.appVersion)) throw new Error("Invalid provenance app version.");
    if (identity.sourceRevision !== null && !/^[0-9a-f]{7,64}$/.test(identity.sourceRevision)) throw new Error("Invalid provenance revision.");
    const manifest = JSON.parse(serialized) as { files: PackagePayloadFile[]; fonts?: PackageFont[] };
    const streamed = manifest.files.some(file => "sha256" in file);
    const reader = createPackageReader(serialized, streamed ? { async read() { throw new Error("Provenance does not load stream bytes."); } } : undefined);
    const sha256 = (data: string) => createHash("sha256").update(Buffer.from(data, "base64")).digest("hex");
    const fileHash = (file: PackagePayloadFile) => "sha256" in file ? file.sha256 : sha256(file.data);
    const files = new Map(manifest.files.map(file => [file.id, file]));
    return { format: "canvas-fogworks-game-provenance", version: 1, profile: "spatial3d-v1",
        packageFormat: "canvas-fogworks-game", packageVersion: 1, appVersion: identity.appVersion,
        sourceRevision: identity.sourceRevision, manifestSha256: createHash("sha256").update(serialized).digest("hex"),
        authenticity: "unsigned", publisher: null, signature: null, certificate: null,
        files: manifest.files.map(file => ({ id: file.id, kind: file.kind, bytes: file.bytes, sha256: fileHash(file),
            placement: "sha256" in file ? "stream" as const : "inline" as const })),
        fonts: (manifest.fonts ?? []).map(font => {
            const payload = files.get(font.file);
            if (!payload || !("data" in payload)) throw new Error("Packaged font file is missing or streamed.");
            return { family: font.family, weight: font.weight, italic: font.italic, file: font.file, sha256: sha256(payload.data) };
        }),
        warnings: reader.warnings.map(warning => ({ code: warning.code, feature: warning.feature, subject: warning.subject, detail: warning.detail })) };
}
