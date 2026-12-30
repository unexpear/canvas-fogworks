/**
 * @module MeshCollision3D
 * @description Bake imported triangles into local collision shapes and locate their center under signed scale.
 */

import { Collider3D, SPATIAL_3D_VALUE_MAX, Transform3D, Vec3 } from "../document/Spatial3D";
import { GLTF_MAX_PRIMITIVES, GLTF_MAX_VERTICES, multiplyMat4, nodeMatrix } from "../import/Gltf";
import type { MeshInstance } from "../import/MeshData";
import type { GltfMotion } from "../import/GltfMotion";
import { fitBoneBoxes } from "./BoneCollision3D";
import { fitConvexMesh } from "./ConvexCollider3D";
import { DEFAULT_CONVEX_PARTS, decomposeMesh, MAX_DECOMPOSITION_TRIANGLES } from "./ConvexDecomposition3D";

/** The center follows the full signed transform, even when the radius uses the largest absolute scale. */
export function colliderCenter3D(t: Transform3D, collider: Collider3D | null, rotation?: readonly number[]): Vec3 {
    const c = collider?.center;
    if (!c) return t.position;
    const q = t.rotation;
    const m = rotation ?? nodeMatrix({ rotation: [q.x, q.y, q.z, q.w] });
    const x = c.x * t.scale.x, y = c.y * t.scale.y, z = c.z * t.scale.z;
    return {
        x: t.position.x + m[0] * x + m[4] * y + m[8] * z,
        y: t.position.y + m[1] * x + m[5] * y + m[9] * z,
        z: t.position.z + m[2] * x + m[6] * y + m[10] * z
    };
}

// A flat floor or wall needs nonzero thickness to participate in contact and sweep tests.
export const MIN_HALF_EXTENT = 0.01;

/** Decoded, unanimated instances already include glTF hierarchy and source settings.
 * Only the folder import path supplies a pending import transform for a reused source.
 * Omit node and parent transforms here. They follow the body at runtime.
 */
export function fitMeshCollider3D(instances: readonly MeshInstance[], kind: Collider3D["kind"], padding = 0,
                                  importTransform?: readonly number[], maxParts = DEFAULT_CONVEX_PARTS, motion?: GltfMotion): Collider3D {
    if (!Number.isFinite(padding) || padding < 0) throw new Error("Padding must be a finite, nonnegative distance.");
    if (kind === "bones") return fitBoneBoxes(instances, motion, padding, importTransform, MIN_HALF_EXTENT, SPATIAL_3D_VALUE_MAX);
    if (kind !== "box" && kind !== "sphere" && kind !== "convex" && kind !== "compound")
        throw new Error("Choose a box, sphere, convex hull, convex decomposition or per-bone boxes.");
    if (instances.length > GLTF_MAX_PRIMITIVES) throw new Error("Too many mesh instances to generate collision.");

    // Bound total work across repeated placements of the same primitive. Traverse indexed
    // vertices only, ignoring unused accessor entries and lower-detail index sets.
    let count = 0;
    const parts = instances.map(({ matrix, primitive: { positions, indices } }) => {
        count += indices.length;
        if (count > GLTF_MAX_VERTICES) throw new Error("Collision fitting is limited to 4 million triangle indices.");
        if (positions.length % 3 || indices.length % 3) throw new Error("Incomplete mesh triangles.");
        const m = importTransform ? multiplyMat4(importTransform, matrix) : matrix;
        if (m.length !== 16 || !m.every(Number.isFinite) || m[3] || m[7] || m[11] || m[15] !== 1) {
            throw new Error("Collision fitting requires finite affine transforms.");
        }
        return { m, positions, indices };
    });
    if (!count) throw new Error("No triangles available to fit.");
    if (kind === "compound" && count > MAX_DECOMPOSITION_TRIANGLES*3) {
        throw new Error("Convex decomposition supports up to 65,536 triangles. Use a simpler mesh or a single hull.");
    }
    function visit(point: (x: number, y: number, z: number) => void) {
        for (const { m, positions, indices } of parts) {
            for (let i = 0; i < indices.length; i++) {
                const at = indices[i] * 3;
                if (at + 2 >= positions.length) throw new Error("Mesh triangle references a missing vertex.");
                const x = positions[at], y = positions[at + 1], z = positions[at + 2];
                point(m[0] * x + m[4] * y + m[8] * z + m[12],
                    m[1] * x + m[5] * y + m[9] * z + m[13],
                    m[2] * x + m[6] * y + m[10] * z + m[14]);
            }
        }
    }

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    visit((x, y, z) => {
        minX = Math.min(minX, x); minY = Math.min(minY, y); minZ = Math.min(minZ, z);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y); maxZ = Math.max(maxZ, z);
    });
    if (minX === maxX && minY === maxY && minZ === maxZ) throw new Error("Mesh collapses to a single point.");
    function checked(value: number) {
        if (!Number.isFinite(value) || Math.abs(value) > SPATIAL_3D_VALUE_MAX) {
            throw new Error("Collision shape exceeds the scene limits. Check model units and padding.");
        }
        return value;
    }
    const x = checked((minX + maxX) / 2), y = checked((minY + maxY) / 2), z = checked((minZ + maxZ) / 2);
    const offset = x || y || z ? { center: { x, y, z } } : {};
    if (kind === "convex" || kind === "compound") {
        const spans = [maxX-minX, maxY-minY, maxZ-minZ], extent = Math.max(...spans);
        checked(extent / 2 + padding);
        const local = (take: (a:number,b:number,c:number) => void) => visit((px, py, pz) => take(px-x, py-y, pz-z));
        if (kind === "compound") return { kind, ...offset,
            ...decomposeMesh(local,maxParts,padding,MIN_HALF_EXTENT,SPATIAL_3D_VALUE_MAX) };
        const hull = fitConvexMesh(local, spans.indexOf(extent), extent, padding, MIN_HALF_EXTENT, SPATIAL_3D_VALUE_MAX);
        return { kind, ...offset, ...hull };
    }
    if (kind === "box") {
        const half = (span: number) => checked(Math.max(MIN_HALF_EXTENT, span / 2) + padding);
        return { kind, ...offset, halfExtents: { x: half(maxX - minX), y: half(maxY - minY), z: half(maxZ - minZ) } };
    }

    // Test the actual vertices rather than unoccupied corners of the bounding box.
    let squared = 0;
    visit((px, py, pz) => {
        squared = Math.max(squared, (px - x) ** 2 + (py - y) ** 2 + (pz - z) ** 2);
    });
    return { kind, ...offset, radius: checked(Math.max(MIN_HALF_EXTENT, Math.sqrt(squared)) + padding) };
}
