/**
 * @module ConvexDecomposition3D.test
 * @description Recesses, hollow objects, planar models, hull budgets and compound contacts.
 */
import { mergePrefabNode } from "../document/PrefabInstances";
import { deserializeDocument, serializeDocument } from "../document/Serializer";
import { IDENTITY_TRANSFORM_3D, spatial3DError } from "../document/Spatial3D";
import { nodeMatrix } from "../import/Gltf";
import type { MeshInstance } from "../import/MeshData";
import { contact3D } from "../runtime/Collision3D";
import { queryCollisions3D, stepWorld3D, world3DFrom } from "../runtime/World3D";
import { gameplayFixture } from "../tests/fixtures/GameplayFixture";
import { generateBlockout } from "./Blockout3D";
import { MAX_DECOMPOSITION_TRIANGLES } from "./ConvexDecomposition3D";
import { fitMeshCollider3D } from "./MeshCollision3D";

function mesh(vertices: number[], indices: number[]): MeshInstance {
    return { name: "model", matrix: nodeMatrix({}), primitive: {
        positions: new Float32Array(vertices), indices: new Uint32Array(indices), normals: null, uvs: null, material: null
    } };
}

// One continuous U-shaped surface, with triangles crossing the eventual cuts.
function arch(flat = false) {
    const outline = [[-3,0],[-1,0],[-1,3],[1,3],[1,0],[3,0],[3,4],[-3,4]];
    const cap = [0,1,2,0,2,7,7,2,3,7,3,6,6,3,4,6,4,5];
    const points = (z: number) => outline.flatMap(([x,y]) => [x,y,z]);
    if (flat) return mesh(points(0),cap);
    const indices = [...cap.slice().reverse(),...cap.map(i => i+8)];
    for (let i = 0; i < 8; i++) {
        const j = (i+1)%8;
        indices.push(i,j,i+8,j,i+8,j+8);
    }
    return mesh([...points(-.5),...points(.5)],indices);
}

const box = (x: number): MeshInstance => ({
    name: "box", matrix: nodeMatrix({translation:[x,0,0]}),
    primitive: generateBlockout({ kind:"box", width:1,height:1,depth:1 }).mesh
});
function fit(instances: MeshInstance[], maxParts?: number, padding = 0) {
    const collider = fitMeshCollider3D(instances,"compound",padding,undefined,maxParts);
    if (collider.kind !== "compound") throw new Error("Expected compound collider.");
    expect(spatial3DError({ transform: IDENTITY_TRANSFORM_3D, collider })).toBeNull();
    return { collider, transform: IDENTITY_TRANSFORM_3D };
}
const ball = (x: number,y: number,z: number,radius = .05) => ({
    collider: { kind:"sphere" as const, radius }, transform: { ...IDENTITY_TRANSFORM_3D, position: { x,y,z } }
});

test.each([false,true])("preserves the opening of one connected doorway, flat=%s", flat => {
    const source = arch(flat);
    const original = source.primitive.positions.slice();
    const shape = fit([source]);
    expect(shape.collider.parts).toHaveLength(3);
    expect(shape.collider.center).toEqual({ x:0, y:2, z:0 });
    expect(shape.collider.maxParts).toBe(8);
    expect(contact3D(fit([source],1),ball(0,1,0))).not.toBeNull();
    expect(contact3D(fit([source],3,.2),ball(.8,1,0))).not.toBeNull();
    for (const x of [-2.9,-1.1,-.9,0,.9,1.1,2.9]) for (const y of [.1,1.5,2.9,3.1,3.9]) {
        expect(!!contact3D(shape,ball(x,y,0))).toBe(Math.abs(x) >= 1 || y >= 3);
    }
    expect(!!contact3D(shape,ball(0,3.5,.3))).toBe(!flat);
    expect(source.primitive.positions).toEqual(original);
    expect(fit([source])).toEqual(shape);
});

test("welds duplicate vertices across faces and preserves a hollow room", () => {
    const instance = (primitive: MeshInstance["primitive"]) => ({ name:"model", primitive, matrix:nodeMatrix({}) });
    const room = fit([instance(generateBlockout({kind:"room",width:4,height:4,depth:4,thickness:.2,ceiling:true}).mesh)]);
    expect(room.collider.parts.length).toBeLessThanOrEqual(8);
    expect(contact3D(room,ball(0,2,0,1.75))).toBeNull();
    for (const [x,y,z] of [[2,2,0],[-2,2,0],[0,2,2],[0,2,-2],[0,0,0],[0,4,0]]) {
        expect(contact3D(room,ball(x,y,z))).not.toBeNull();
    }
    const stairs = fit([instance(generateBlockout({kind:"stairs",width:4,height:4,depth:4,steps:4}).mesh)]);
    for (let i = 0; i < 4; i++) {
        expect(contact3D(stairs,ball(0,i+.9,i-1.5))).not.toBeNull();
        expect(contact3D(stairs,ball(0,i+1.1,i-1.5))).toBeNull();
    }
    expect(fit([box(0)]).collider.parts).toHaveLength(1);
});

test("a curved rim decomposes without closing its center", () => {
    const vertices: number[] = [], indices: number[] = [], count = 12;
    for (let i = 0; i < count; i++) for (let j = 0; j < count; j++) {
        const a = i*2*Math.PI/count, b = j*2*Math.PI/count, r = 2+.5*Math.cos(b);
        vertices.push(Math.cos(a)*r,Math.sin(a)*r,.5*Math.sin(b));
        const k = i*count+j, l = i*count+(j+1)%count, q = (i+1)%count*count+j, w = (i+1)%count*count+(j+1)%count;
        indices.push(k,l,q,q,l,w);
    }
    const ring = fit([mesh(vertices,indices)]);
    expect(contact3D(ring,ball(0,0,0,.5))).toBeNull();
    expect(contact3D(ring,ball(2,0,0))).not.toBeNull();
});

test("disconnected pieces keep their gap, including against a second compound shape", () => {
    const parts = fit([box(-3),box(3)]);
    expect(parts.collider.parts).toHaveLength(2);
    expect(contact3D(parts,fit([box(-1),box(1)]))).toBeNull();
    expect(contact3D(parts,fit([box(-1),box(3)]))).not.toBeNull();
    const clustered = fit([box(-5),box(-3),box(3),box(5)],2);
    expect(clustered.collider.parts).toHaveLength(2);
    for (const x of [-5,-3,3,5]) expect(contact3D(ball(x,.5,0),clustered)).not.toBeNull();
    expect(contact3D(ball(0,.5,0),clustered)).toBeNull();
    const evenlySpaced = fit([box(-5),box(-3),box(-1),box(1),box(3),box(5)],2);
    expect(contact3D(ball(0,.5,0),evenlySpaced)).toBeNull();
});

test("the player can pass through a doorway, stop at the solid post and use it as a trigger", () => {
    const doc = gameplayFixture();
    const door = doc.nodes.get("lever")!, player = doc.nodes.get("player")!;
    door.entity = { body:"static" };
    door.spatial3d!.collider = fit([arch()]).collider;
    door.spatial3d!.transform.position.x = 0;
    const move = (x: number) => {
        player.spatial3d!.transform.position = { x, y:1, z:-3 };
        return stepWorld3D(doc,world3DFrom(doc), new Map([["player",{ x:0,y:0,z:1,speed:360 }]]));
    };
    expect(move(0).bodies.get("player")!.transform.position.z).toBeCloseTo(3);
    const stopped = move(-2).bodies.get("player")!;
    expect(stopped.velocity.z).toBe(0);
    expect(stopped.transform.position.z).toBeLessThanOrEqual(-1);
    door.entity = { goal:true };
    player.spatial3d!.transform.position = { x:0,y:1,z:0 };
    expect(stepWorld3D(doc,world3DFrom(doc)).outcome).toBe("running");
    player.spatial3d!.transform.position.x = 2;
    expect(stepWorld3D(doc,world3DFrom(doc)).outcome).toBe("won");
});

test("a rotated child compound follows signed parent scale including its center", () => {
    const doc = gameplayFixture();
    const child = doc.nodes.get("lever")!, parent = doc.nodes.get("camera")!;
    child.parent = parent.id; parent.children = [child.id];
    doc.rootNodeUuids = doc.rootNodeUuids.filter(id => id !== child.id);
    child.spatial3d!.collider = fit([box(2),box(6)]).collider;
    child.spatial3d!.transform = { position:{ x:1,y:0,z:0 }, scale:{ x:1,y:1,z:1 },
        rotation:{ x:0,y:0,z:Math.SQRT1_2,w:Math.SQRT1_2 } };
    parent.spatial3d!.transform.scale.x = -3;
    const player = doc.nodes.get("player")!.spatial3d!;
    for (const y of [2,4,6]) {
        player.transform.position = { x:-1.5,y,z:5 };
        expect(queryCollisions3D(world3DFrom(doc),"player")).toEqual(y === 4 ? [] : ["lever"]);
    }
});

test("a fast compound mover checks its thinnest piece and its full reach", () => {
    const doc = gameplayFixture();
    const thin = box(9);
    thin.matrix = nodeMatrix({ translation:[9,0,0], scale:[1,1,.12] });
    const player = doc.nodes.get("player")!.spatial3d!;
    player.collider = fit([box(-9),thin]).collider;
    player.transform.position.z = -.8;
    const post = doc.nodes.get("lever")!;
    post.entity = { body:"static" };
    post.spatial3d!.collider = { kind:"sphere",radius:.03 };
    const move = (x: number) => {
        post.spatial3d!.transform.position = { x,y:.5,z:0 };
        return stepWorld3D(doc,world3DFrom(doc),new Map([["player",{ x:0,y:0,z:1,speed:96 }]])).bodies.get("player")!;
    };
    expect(move(0).transform.position.z).toBeCloseTo(.8);
    const blocked = move(9);
    expect(blocked.transform.position.z).toBeLessThanOrEqual(-.09);
    expect(blocked.velocity.z).toBe(0);
});

test("part budgets, triangle budgets and invalid fits fail early", () => {
    for (const max of [0,-1,2.5,17,NaN]) expect(() => fit([box(0)],max)).toThrow(/maximum hulls/);
    expect(() => fit([mesh([1,0,0,2,0,0,3,0,0],[0,1,2])])).toThrow(/area/);
    const dense = box(0);
    dense.primitive.indices = new Uint32Array(3 * (MAX_DECOMPOSITION_TRIANGLES+1));
    expect(() => fit([dense])).toThrow(/65,536/);
});

test("stored compounds reject arbitrary nested data, open surfaces and excessive part counts", () => {
    const doc = gameplayFixture(), good = fit([box(0),box(4)]).collider;
    doc.nodes.get("lever")!.spatial3d!.collider = good;
    const serialized = serializeDocument(doc), saved = JSON.parse(serialized), [part] = good.parts;
    expect(serializeDocument(deserializeDocument(serialized))).toBe(serialized);
    expect(() => contact3D({ transform:IDENTITY_TRANSFORM_3D,collider:{ ...good,parts:Array(17).fill(part) } },
        ball(0,0,0))).toThrow(/part count/);
    for (const patch of [{ parts:null }, { parts:[] }, { parts:[null] }, { parts:[good] },
        { parts:[{...part,faces:part.faces.slice(1)}] }, { parts:[{...part,center:{x:1,y:2,z:3}}] },
        { maxParts:1 }, { maxParts:2.5 }, { maxParts:17 }, { parts:Array(17).fill(part) }]) {
        saved.document.nodes.lever.spatial3d.collider = { ...good,...patch };
        expect(() => deserializeDocument(JSON.stringify(saved))).toThrow(/collider/i);
    }
});

test("prefab overrides merge the entire fitted set including its center and budget", () => {
    const actor = (x: number) => {
        const node = gameplayFixture().nodes.get("lever")!;
        node.spatial3d!.collider = fit([box(-x),box(2)],x+1).collider;
        return node;
    };
    const base = actor(1), local = actor(2), incoming = actor(3);
    expect(mergePrefabNode(base,local,incoming).spatial3d!.collider).toEqual(local.spatial3d!.collider);
    const accept = jest.fn(() => true);
    expect(mergePrefabNode(base,local,incoming,accept).spatial3d!.collider).toEqual(incoming.spatial3d!.collider);
    expect(accept).toHaveBeenCalledTimes(1);
});
