/**
 * @module ConvexCollider3D.test
 * @description Exact, planar and bounded mesh fits, contact resolution, persistence and shape integrity.
 */
import { IDENTITY_TRANSFORM_3D, spatial3DError } from "../document/Spatial3D";
import { mergePrefabNode } from "../document/PrefabInstances";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { nodeMatrix } from "../import/Gltf";
import type { MeshInstance } from "../import/MeshData";
import { contact3D } from "../runtime/Collision3D";
import { queryCollisions3D, stepWorld3D, world3DFrom } from "../runtime/World3D";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { generateBlockout } from "./Blockout3D";
import { fitMeshCollider3D } from "./MeshCollision3D";
import { convexInnerRadius } from "./ConvexCollider3D";

function source(points: number[][]): MeshInstance {
    return { name: "model", matrix: nodeMatrix({}), primitive: {
        positions: new Float32Array(points.flat()), normals: null, material: null, uvs: null,
        indices: Uint32Array.from({ length: Math.ceil(points.length/3)*3 }, (_,i) => i % points.length)
    } };
}
const tetra = source([[0,0,0], [2,0,0], [0,2,0], [0,0,2], [.4,.4,.4], [0,0,0]]);
function fit(instance: MeshInstance, padding = 0) {
    const mesh = fitMeshCollider3D([instance], "convex", padding);
    if (mesh.kind !== "convex") throw new Error("Expected a convex collider");
    expect(spatial3DError({ transform: IDENTITY_TRANSFORM_3D, collider: mesh })).toBeNull();
    return mesh;
}
const ball = (x: number, y: number, z: number, radius = .05) => ({
    transform: { ...IDENTITY_TRANSFORM_3D, position: { x,y,z } }, collider: { kind: "sphere" as const, radius }
});
const body = (collider: ReturnType<typeof fit>) => ({ transform: IDENTITY_TRANSFORM_3D, collider });

test("the authored hull contains the actual corners and excludes a box's empty corner", () => {
    const shape = fit(tetra);
    expect(shape.center).toEqual({ x: 1, y: 1, z: 1 });
    expect(shape.simplified).toBeUndefined();
    expect(shape.vertices).toHaveLength(4);
    expect(shape.faces).toHaveLength(4);
    expect(convexInnerRadius(shape)).toBeCloseTo(.5 / Math.sqrt(3));
    // The bounds midpoint is outside this tetrahedron. Each contact uses the whole hull.
    expect(contact3D(body(shape), ball(1,1,1))).toBeNull();
    expect(contact3D(body(shape), ball(.2,.2,.2))).not.toBeNull();
    const outside = ball(.75,.75,.75);
    expect(contact3D(outside, body(shape))).toBeNull();
    const padded = fit(tetra, .15);
    const hit = contact3D(outside, body(padded))!;
    expect(hit.depth).toBeCloseTo(.2 - .25 / Math.sqrt(3));
    for (const component of hit.normal) expect(component).toBeCloseTo(1 / Math.sqrt(3));
    expect(JSON.stringify(fit(tetra,.15))).toEqual(JSON.stringify(padded));
});

test("planar Float32 positions become a thin prism along their own normal", () => {
    const surface = source([[0,0,0], [1,0,.2], [1,1,.3], [0,1,.1]]);
    const mesh = fit(surface);
    expect(mesh.simplified).toBeUndefined();
    expect(mesh.vertices).toHaveLength(8);
    expect(mesh.faces).toHaveLength(6);
    expect(convexInnerRadius(mesh)).toBeCloseTo(.01, 6);
    expect(contact3D(ball(.5,.5,.15),body(mesh))).not.toBeNull();
    expect(contact3D(body(mesh),ball(.5,.5,.23))).toBeNull();
    expect(() => fit(source([[0,0,0],[1,0,0],[2,0,0]]))).toThrow(/non-collinear/);
});

test("all transformed base primitives contribute, including a gap between placements", () => {
    const left = source([[0,0,0],[1,0,0],[0,1,0],[40,40,40]]);
    left.primitive.indices = new Uint32Array([0,1,2]);
    left.primitive.lods = [new Uint32Array([0,1,3])];
    left.matrix = nodeMatrix({ translation: [0,0,-3] });
    const right = { ...left, matrix: nodeMatrix({ translation: [0,0,1] }) };
    const joined = fitMeshCollider3D([left,right],"convex");
    if (joined.kind !== "convex") throw new Error("Missing hull");
    expect(joined.center).toEqual({ x:.5, y:.5, z:-1 });
    expect(joined.vertices).toHaveLength(6);
    expect(contact3D(body(joined),ball(.2,.2,0))).not.toBeNull();
    expect(contact3D(body(joined),ball(.8,.8,0))).toBeNull();
    expect(left.primitive.lods[0]).toEqual(new Uint32Array([0,1,3]));
});

test("a reflected and rotated child hull under parent shear uses world-space contact planes", () => {
    const doc = gameplayFixture();
    const child = doc.nodes.get("lever")!, parent = doc.nodes.get("camera")!;
    child.parent = parent.id;
    parent.children = [child.id];
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== child.id);
    child.spatial3d!.collider = fit(tetra);
    child.spatial3d!.transform = { position: { x: 1, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: Math.sin(Math.PI/8), w: Math.cos(Math.PI/8) },
        scale: { x: 1, y: 1, z: -1 } };
    parent.spatial3d!.transform.scale.x = 3;
    const hero = doc.nodes.get("player")!.spatial3d!;
    hero.collider = { kind: "sphere", radius: .04 };
    // A local point (t,t,t) maps to (3, sqrt(2)*t, 5-t).
    const contacts = (t: number) => {
        hero.transform.position = { x:3, y:Math.SQRT2*t, z:5-t };
        return queryCollisions3D(world3DFrom(doc), "player");
    };
    expect(contacts(.5)).toEqual(["lever"]);
    expect(contacts(.8)).toEqual([]);
});

test("padding a sharp tip stays within the expanded bounds of the mesh", () => {
    const wedge = source([[0,0,0],[1,0,0],[0,1,0],[1,1,.001]]);
    const shape = fit(wedge,.02);
    for (const [x,y,z] of shape.vertices) {
        expect(Math.abs(x)).toBeLessThanOrEqual(.520001);
        expect(Math.abs(y)).toBeLessThanOrEqual(.520001);
        expect(Math.abs(z)).toBeLessThanOrEqual(.020501);
    }
    expect(contact3D(body(shape),ball(2,.5,0))).toBeNull();
});

test("a player can occupy empty space above a convex ramp, collide with its slope and stop at speed", () => {
    const doc = gameplayFixture();
    const wall = doc.nodes.get("lever")!;
    wall.entity = { body: "static" };
    const primitive = generateBlockout({ kind: "ramp", width: 4, height: 2, depth: 4 }).mesh;
    const hull = fit({ name: "ramp", matrix: nodeMatrix({}), primitive });
    expect(hull.vertices).toHaveLength(6);
    expect(hull.faces).toHaveLength(5);
    wall.spatial3d!.transform.position.x = 0;
    wall.spatial3d!.collider = hull;
    const hero = doc.nodes.get("player")!.spatial3d!;
    hero.transform.position = { x: 0, y: 1.6, z: -1 };
    expect(queryCollisions3D(world3DFrom(doc), "player")).toEqual([]);
    hero.transform.position.y = .5;
    expect(queryCollisions3D(world3DFrom(doc), "player")).toEqual(["lever"]);
    hero.transform.position = { x: -4, y: .5, z: 1 };
    hero.collider = fit(tetra);
    const moved = stepWorld3D(doc, world3DFrom(doc), new Map([["player", { x: 1, y: 0, z: 0, speed: 420 }]]));
    expect(moved.bodies.get("player")!.velocity.x).toBe(0);
    expect(moved.bodies.get("player")!.transform.position.x).toBe(-4);
    expect(queryCollisions3D(moved, "player")).toEqual([]);
});

test.each([180, 16500])("a dense mesh of %i vertices yields a bounded outer approximation, even for a late outlier", count => {
    const points = Array.from({ length: count }, (_,i) => {
        const z = 2*i/count - 1, r = Math.sqrt(1-z*z);
        return [r*Math.cos(i*2.4),r*Math.sin(i*2.4),z];
    });
    points.push([3,1,.25]);
    const shape = fit(source(points));
    expect(shape.simplified).toBe(true);
    expect(shape.faces.length).toBeLessThanOrEqual(26);
    expect(shape.vertices.length).toBeLessThanOrEqual(48);
    for (const i of [0, 5, Math.floor(count/2), count-1, count]) {
        const [x,y,z] = points[i];
        expect(contact3D(body(shape),ball(x,y,z,.001))).not.toBeNull();
    }
    expect(contact3D(body(shape),ball(-.95,.95,.95))).toBeNull();
});

test("invalid persisted shapes cannot supply truncated, open, inverted or hollow contact surfaces", () => {
    const good = fit(tetra);
    const doc = gameplayFixture();
    doc.nodes.get("lever")!.spatial3d!.collider = good;
    const serialized = serializeDocument(doc);
    const saved = JSON.parse(serialized);
    for (const patch of [
        { vertices: [] }, { vertices: null }, { vertices: Array(49).fill(good.vertices[0]) },
        { vertices: [good.vertices[1], ...good.vertices.slice(1)] },
        { vertices: [[0,0,1e12], ...good.vertices.slice(1)] },
        { vertices: [[0,0,null], ...good.vertices.slice(1)] },
        { faces: null }, { faces: [null, ...good.faces.slice(1)] }, { faces: good.faces.slice(1) },
        { faces: [[...good.faces[0]].reverse(), ...good.faces.slice(1)] },
        { faces: [[0,0,1], ...good.faces.slice(1)] }, { faces: [[0,1,17], ...good.faces.slice(1)] },
        { faces: [...good.faces, good.faces[0]] }, { simplified: "yes" }
    ]) {
        saved.document.nodes.lever.spatial3d.collider = { ...good, ...patch };
        expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/collider/i);
    }
    expect(serializeDocument(deserializeDocument(serialized))).toEqual(serialized);
});

test("prefab conflict resolution keeps the center, polygon loops and vertices of a convex fit together", () => {
    const base = gameplayFixture().nodes.get("lever")!;
    const local = gameplayFixture().nodes.get("lever")!;
    const next = gameplayFixture().nodes.get("lever")!;
    base.spatial3d!.collider = fit(tetra);
    local.spatial3d!.collider = fit(tetra,.2);
    next.spatial3d!.collider = fit(source([[1,1,1],[1,0,0],[0,0,0]]));
    expect(mergePrefabNode(base,local,next).spatial3d!.collider).toEqual(local.spatial3d!.collider);
    const take = jest.fn(() => true);
    expect(mergePrefabNode(base,local,next,take).spatial3d!.collider).toEqual(next.spatial3d!.collider);
    expect(take).toHaveBeenCalledTimes(1);
    expect(take).toHaveBeenCalledWith(["spatial3d","collider"], base.spatial3d!.collider, local.spatial3d!.collider, next.spatial3d!.collider);
});
