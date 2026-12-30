/**
 * @module MeshCollision3D.test
 * @description Fitted colliders, signed transforms, world-space contacts and broad-phase sweeps.
 */
import { fitMeshCollider3D, MIN_HALF_EXTENT } from "./MeshCollision3D";
import { IDENTITY_TRANSFORM_3D, spatial3DError } from "../document/Spatial3D";
import { nodeMatrix } from "../import/Gltf";
import type { MeshInstance } from "../import/MeshData";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { bodyWorldPosition3D } from "../runtime/BodyContact3D";
import { contact3D } from "../runtime/Collision3D";
import { queryCollisions3D, stepWorld3D, world3DFrom } from "../runtime/World3D";
import { generateBlockout } from "./Blockout3D";
import { transformedHull3D } from "../runtime/ConvexContact3D";

function patch(x = 0): MeshInstance {
    return { name: "patch", matrix: nodeMatrix({ translation: [x, 0, 0] }),
        primitive: {
            positions: new Float32Array([-2,0,0, 0,2,0, 2,0,0, 0,-2,0, 100,100,100]),
            indices: new Uint32Array([0,1,2, 0,2,3]), lods: [new Uint32Array([0,1,2])],
            material: null, normals: null, uvs: null
        }
    };
}

test("fits all transformed base triangles, excluding unused vertices and lower-detail cuts", () => {
    const left = patch(-5), right = patch(3);
    right.matrix = nodeMatrix({ translation: [3, 1, 2], scale: [-2, 1, .5] });
    expect(fitMeshCollider3D([left, right], "box", .1)).toEqual({
        kind: "box", center: { x: 0, y: .5, z: 1 }, halfExtents: { x: 7.1, y: 2.6, z: 1.1 }
    });
    expect(fitMeshCollider3D([left], "box")).toMatchObject({ halfExtents: { z: MIN_HALF_EXTENT } });
    expect(fitMeshCollider3D([patch()], "sphere", .25)).toEqual({ kind: "sphere", radius: 2.25 });
    expect(left.matrix).toEqual(nodeMatrix({ translation: [-5,0,0] }));
});

test("refuses invalid or unbounded fits and malformed serialized centers", () => {
    expect(() => fitMeshCollider3D([], "sphere")).toThrow(/triangles/);
    const source = patch();
    for (const padding of [-1, NaN, Infinity, 1e10]) expect(() => fitMeshCollider3D([source], "box", padding)).toThrow();
    source.primitive.indices[2] = 99;
    expect(() => fitMeshCollider3D([source], "box")).toThrow(/vertex/);
    source.primitive.indices[2] = 2;
    source.primitive.positions[0] = NaN;
    expect(() => fitMeshCollider3D([source], "sphere")).toThrow(/limits/);
    source.matrix[3] = 1;
    expect(() => fitMeshCollider3D([source], "box")).toThrow(/affine/);
    expect(() => fitMeshCollider3D(Array(8193).fill(patch()), "box")).toThrow(/instances/);
    const heavy = patch();
    heavy.primitive.indices = new Uint32Array(3000);
    expect(() => fitMeshCollider3D(Array(1400).fill(heavy), "box")).toThrow(/indices/);
    for (const center of [null, [], { x: 0, y: 1, z: Infinity }, { x: 1, z: 0 }]) {
        expect(spatial3DError({ transform: IDENTITY_TRANSFORM_3D, collider: { kind: "sphere", radius: 1, center } })).toMatch(/center/);
    }
});

test.each(["box", "sphere", "convex"] as const)("a %s follows reflected scale and rotation around an unchanged pivot", kind => {
    const doc = gameplayFixture();
    const node = doc.nodes.get("lever")!;
    node.spatial3d!.collider = fitMeshCollider3D([patch(5)], kind);
    node.spatial3d!.transform.position = { x: 0, y: 10, z: 0 };
    node.spatial3d!.transform.rotation = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };
    node.spatial3d!.transform.scale.x = -2;
    const world = world3DFrom(doc);
    expect(queryCollisions3D(world, "player")).toEqual(["lever"]);
    expect(bodyWorldPosition3D(world.bodies, world.bodies.get("lever")!)).toEqual({ x: 0, y: 10, z: 0 });
    node.spatial3d!.transform.position.y = 0;
    expect(queryCollisions3D(world3DFrom(doc), "player")).toEqual([]);
});

test.each(["box", "sphere", "convex"] as const)("nested %s offsets work in trigger checks and against compound solids", kind => {
    const doc = gameplayFixture(), parent = doc.nodes.get("camera")!, node = doc.nodes.get("lever")!;
    parent.spatial3d!.transform.position = { x: -9, y: 0, z: 0 };
    parent.spatial3d!.transform.scale.x = 3;
    node.parent = parent.id;
    node.entity = { goal: true };
    parent.children = [node.id];
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== node.id);
    node.spatial3d!.collider = fitMeshCollider3D([patch(2)], kind);
    const world = world3DFrom(doc);
    expect(stepWorld3D(doc, world).outcome).toBe("won");
    expect(bodyWorldPosition3D(world.bodies, world.bodies.get("lever")!)).toEqual({ x: -6, y: 0, z: 0 });
    const block = generateBlockout({ kind: "box", width: 1, height: 1, depth: 1 });
    const hull = transformedHull3D(block.parts[0], nodeMatrix({ translation: [8,-.5,0] }));
    const solid = { transform: IDENTITY_TRANSFORM_3D, collider: null, convexParts: [hull] };
    expect(contact3D(solid, { transform: IDENTITY_TRANSFORM_3D, collider: fitMeshCollider3D([patch(8)], kind) })).not.toBeNull();
    expect(contact3D(solid, { transform: IDENTITY_TRANSFORM_3D, collider: fitMeshCollider3D([patch()], kind) })).toBeNull();
});

test("a fast moving actor stops at the fitted wall instead of moving through its distant pivot", () => {
    const doc = gameplayFixture(), wall = doc.nodes.get("lever")!;
    wall.spatial3d!.transform.position.x = 30;
    wall.spatial3d!.collider = fitMeshCollider3D([patch(-26)], "box");
    const moved = stepWorld3D(doc, world3DFrom(doc), new Map([["player", { x: 1, y: 0, z: 0, speed: 300 }]]));
    expect(moved.bodies.get("player")!.velocity.x).toBe(0);
    expect(moved.bodies.get("player")!.transform.position.x).toBeCloseTo(1.5);
});
