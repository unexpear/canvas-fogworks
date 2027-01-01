/**
 * @jest-environment jsdom
 * @module ThreeDInspector.test
 * @description SHELL-001 DOM coverage for extracted 3D inspector authoring controls.
 */

import React from "react";
import { act } from "react";
import { createRoot, Root } from "react-dom/client";
import { Node } from "../core/document/Node";
import { IDENTITY_TRANSFORM_3D, Spatial3D } from "../core/document/Spatial3D";
import { fitMeshCollider3D } from "../core/geometry/MeshCollision3D";
import { ThreeDInspector } from "./ThreeDInspector";
import { animatedTriangle } from "../core/examples/AnimatedTriangle";
import { gameReference } from "../core/examples/ReferenceProjects";
import { ActionDispatcher } from "../core/actions/ActionDispatcher";
import { SetSpatial3DAction } from "../core/actions/SetSpatial3DAction";
import { serializeDocument, deserializeDocument } from "../core/document/Serializer";
import { emitMeshCollider3D, emitTranslateGizmo3D } from "../renderer/emitGizmo3D";
import { copySpatial3D, meshColliderPath3D } from "../renderer/Gizmo3D";
import { buildFrame3D } from "../renderer/Scene3D";

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

describe("SHELL-001 extracted 3D inspector DOM", () => {
    let host: HTMLDivElement;
    let root: Root;

    beforeEach(() => {
        host = document.createElement("div");
        document.body.appendChild(host);
        root = createRoot(host);
    });

    afterEach(async () => {
        await act(async () => root.unmount());
        host.remove();
    });

    it("edits blockout dimensions through Actions and reopens the edited shape", async () => {
        const doc=gameReference();doc.nodes.get("goal")!.spatial3d={transform:IDENTITY_TRANSFORM_3D,blockout:{kind:"room",width:4,height:3,depth:5,thickness:.2,ceiling:false}};
        const dispatcher=new ActionDispatcher(doc);
        const render=()=>root.render(<ThreeDInspector node={dispatcher.getDocument().nodes.get("goal") as Node} assets={[]} meshes={new Map()} onChange={next=>{
            expect(dispatcher.dispatchAction(new SetSpatial3DAction(dispatcher.getDocument(),"goal",next)).success).toBe(true);render();
        }}/>);
        await act(async()=>render());
        await act(async()=>setInputValue(host.querySelector<HTMLInputElement>('[aria-label="Blockout width"]')!,"8"));
        expect(deserializeDocument(serializeDocument(dispatcher.getDocument())).nodes.get("goal")!.spatial3d!.blockout!.width).toBe(8);
        await act(async()=>setInputValue(host.querySelector<HTMLInputElement>('[aria-label="Blockout width"]')!,"-2"));
        expect(dispatcher.getDocument().nodes.get("goal")!.spatial3d!.blockout!.width).toBe(8);
        dispatcher.undo();expect(dispatcher.getDocument().nodes.get("goal")!.spatial3d!.blockout!.width).toBe(4);
        expect(host.textContent).toContain("Visual blockout only");
        await act(async()=>render());
        await act(async()=>host.querySelector<HTMLInputElement>('[aria-label="Blockout solid collision"]')!.click());
        expect(deserializeDocument(serializeDocument(dispatcher.getDocument())).nodes.get("goal")!.spatial3d!.blockoutCollision).toBe(true);
        expect(host.textContent).toContain("Solid collision follows the generated shape");
        dispatcher.undo();expect(dispatcher.getDocument().nodes.get("goal")!.spatial3d!.blockoutCollision).toBeUndefined();
        dispatcher.redo();expect(dispatcher.getDocument().nodes.get("goal")!.spatial3d!.blockoutCollision).toBe(true);
    });

    it("authors light kind and clamps numeric light values", async () => {
        const spatial: Spatial3D = {
            transform: IDENTITY_TRANSFORM_3D,
            light: { kind: "directional", color: { x: 1, y: 1, z: 1 }, intensity: 2 }
        };
        const changes: Spatial3D[] = [];
        const node = { spatial3d: spatial } as Node;
        await act(async () => root.render(<ThreeDInspector node={node} assets={[]} meshes={new Map()}
            onChange={next => changes.push(next)} />));

        const kind = host.querySelector<HTMLSelectElement>("[data-light-kind-3d]")!;
        await act(async () => {
            kind.value = "point";
            kind.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(changes[changes.length - 1]?.light).toEqual({
            kind: "point", color: { x: 1, y: 1, z: 1 }, intensity: 2, range: 10
        });

        const intensity = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="number"]'))
            .find(input => input.value === "2")!;
        await act(async () => {
            setInputValue(intensity, "-4");
        });
        expect(changes[changes.length - 1]?.light?.intensity).toBe(0);
    });

    it("generates, replaces and removes a collider without changing the actor or a shared mesh", async () => {
        const doc = gameReference(), asset = animatedTriangle();
        doc.assets3d = [{ id: "mesh", kind: "mesh", source: "actor.glb" }];
        doc.nodes.get("player")!.spatial3d = { transform: IDENTITY_TRANSFORM_3D,
            animation: { clip: 0 }, renderable: { meshAssetId: "mesh" } };
        const dispatcher = new ActionDispatcher(doc);
        const failures = new Map<string, string>();
        const meshes = new Map([["mesh", { instances: asset.instances, motion: asset.motion }]]);
        const actor = () => dispatcher.getDocument().nodes.get("player") as Node;
        const render = () => root.render(<ThreeDInspector node={actor()} assets={doc.assets3d!} meshes={meshes}
            assetFailures={failures} onChange={next => {
                expect(dispatcher.dispatchAction(new SetSpatial3DAction(dispatcher.getDocument(), "player", next)).success).toBe(true);
                render();
            }} />);
        const button = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!;
        const padding = () => host.querySelector<HTMLInputElement>('[aria-label="Mesh collider padding"]')!;
        await act(async () => render());
        await act(async () => setInputValue(padding(), "-1"));
        expect(button("Generate collider").disabled).toBe(true);
        await act(async () => setInputValue(padding(), "0.25"));
        await act(async () => button("Generate collider").click());
        const saved = serializeDocument(dispatcher.getDocument());
        expect(actor().spatial3d!.collider?.kind).toBe("box");
        expect(actor().spatial3d!.animation).toEqual({ clip: 0 });
        expect(host.querySelector('[role="status"]')!.textContent).toContain("Box size");
        await act(async () => setInputValue(padding(), "0.5"));
        await act(async () => button("Refit collider").click());
        const refitted = serializeDocument(dispatcher.getDocument());
        expect(refitted).not.toBe(saved);
        dispatcher.undo();
        expect(serializeDocument(dispatcher.getDocument())).toBe(saved);
        dispatcher.redo();
        await act(async () => render());
        expect(serializeDocument(dispatcher.getDocument())).toBe(refitted);
        await act(async () => setInputValue(padding(), "10000000000"));
        await act(async () => button("Refit collider").click());
        expect(host.querySelector('[role="alert"]')!.textContent).toContain("scene limits");
        expect(serializeDocument(dispatcher.getDocument())).toBe(refitted);
        await act(async () => setInputValue(padding(), "0.25"));
        await act(async () => {
            const select = host.querySelector<HTMLSelectElement>('[aria-label="Mesh collider shape"]')!;
            select.value = "sphere";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await act(async () => button("Replace with sphere").click());
        const shape = actor().spatial3d!.collider;
        expect(shape?.kind).toBe("sphere");
        expect(actor().spatial3d!.transform).toEqual(IDENTITY_TRANSFORM_3D);
        await act(async () => {
            const select = host.querySelector<HTMLSelectElement>('[aria-label="Mesh collider shape"]')!;
            select.value = "convex";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        await act(async () => button("Replace with hull").click());
        expect(host.querySelector('[role="status"]')!.textContent).toContain("Convex hull · 10 vertices · 7 faces");
        expect(actor().spatial3d!.collider?.kind).toBe("convex");
        const firstHull = serializeDocument(dispatcher.getDocument());
        await act(async () => {
            const select = host.querySelector<HTMLSelectElement>('[aria-label="Mesh collider shape"]')!;
            select.value = "compound";
            select.dispatchEvent(new Event("change", { bubbles: true }));
        });
        const maxHulls = () => host.querySelector<HTMLInputElement>('[aria-label="Maximum hulls"]')!;
        expect(maxHulls().value).toBe("8");
        await act(async () => setInputValue(maxHulls(), "17"));
        expect(button("Replace with compound").disabled).toBe(true);
        await act(async () => setInputValue(maxHulls(), "4"));
        await act(async () => button("Replace with compound").click());
        expect(host.querySelector('[role="status"]')!.textContent).toContain("Convex decomposition · 1 hull");
        expect(actor().spatial3d!.collider).toMatchObject({ kind: "compound", maxParts: 4 });
        dispatcher.undo();
        await act(async () => render());
        expect(serializeDocument(dispatcher.getDocument())).toEqual(firstHull);
        await act(async () => setInputValue(padding(), "0.1"));
        await act(async () => button("Refit collider").click());
        expect(serializeDocument(dispatcher.getDocument())).not.toEqual(firstHull);
        dispatcher.undo();
        expect(serializeDocument(dispatcher.getDocument())).toEqual(firstHull);
        dispatcher.undo();
        await act(async () => render());
        expect(actor().spatial3d!.collider).toEqual(shape);
        failures.set("mesh", "Missing sidecar");
        await act(async () => render());
        expect(host.textContent).toContain("Missing sidecar");
        expect(button("Refit collider").disabled).toBe(true);
        await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Remove mesh collider"]')!.click());
        expect(actor().spatial3d!.collider).toBeUndefined();
        dispatcher.undo();
        expect(actor().spatial3d!.collider).toEqual(shape);
        dispatcher.undo();
        await act(async () => render());
        expect(serializeDocument(dispatcher.getDocument())).toEqual(refitted);
        expect(host.querySelector<HTMLSelectElement>('[aria-label="Mesh collider shape"]')!.value).toBe("box");
    });

    async function skinnedInspector() {
        const asset = animatedTriangle(), doc = gameReference();
        const { motion, instances } = asset;
        motion.nodes[1].name = "Upper";
        motion.nodes.push({ name: "Lower" });
        motion.parents.push(1);
        motion.skins[0].joints.push(2);
        motion.skins[0].inverseBind.push([...motion.skins[0].inverseBind[0]]);
        motion.influences.get(instances[0])!.joints[4] = 1;
        doc.assets3d = [{ id: "mesh", kind: "mesh", source: "actor.glb" }];
        doc.nodes.get("player")!.spatial3d = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "mesh" } };
        const dispatcher = new ActionDispatcher(doc);
        const actor = () => dispatcher.getDocument().nodes.get("player") as Node;
        const render = () => root.render(<ThreeDInspector node={actor()} assets={doc.assets3d!} meshes={new Map([["mesh",asset]])}
            onChange={next => {
                expect(dispatcher.dispatchAction(new SetSpatial3DAction(dispatcher.getDocument(), "player", next)).success).toBe(true);
                render();
            }} />);
        const button = (name: string) => Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!;
        const field = (name: string) => host.querySelector<HTMLInputElement>(`[aria-label="${name}"]`)!;
        const choose = (name: string,value: string) => act(async () => {
            field(name).value = value;
            field(name).dispatchEvent(new Event("change", { bubbles: true }));
        });
        await act(async () => render());
        await choose("Mesh collider shape", "bones");
        await act(async () => button("Generate collider").click());
        return { motion, dispatcher, actor, render, button, field, choose };
    }

    it("fits a skinned mesh and edits each local box as an undoable change", async () => {
        const { dispatcher, actor, render, button, field, choose } = await skinnedInspector();
        expect(host.textContent).toContain("2 of 2 active");
        expect(field("Collision bone").textContent).toContain("Lower");
        await act(async () => field("Enable bone box").click());
        await choose("Collision bone","1");
        expect(field("Enable bone box").disabled).toBe(true);
        await act(async () => setInputValue(field("Bone half size x"),"0"));
        expect(button("Apply bone box").disabled).toBe(true);
        await act(async () => setInputValue(field("Bone half size x"),"0.75"));
        await act(async () => setInputValue(field("Bone center y"),"-0.25"));
        await act(async () => button("Apply bone box").click());
        expect(actor().spatial3d!.collider).toMatchObject({ kind:"bones", bones:[
            {joint:1,disabled:true}, {joint:2,center:{y:-.25},halfExtents:{x:.75}}
        ] });
        dispatcher.undo();
        expect(actor().spatial3d!.collider).toMatchObject({ bones:[{disabled:true},{halfExtents:{x:.01}}] });
        await act(async () => render());
        await act(async () => field("Ragdoll physics").click());
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll:{gravity:9.81, delay:0} });
        for (const label of ["Self-collision", "Dynamic body contacts"]) {
            expect(field(label).checked).toBe(false);
            await act(async () => field(label).click());
            expect(button("Apply ragdoll settings").disabled).toBe(false);
            await act(async () => field(label).click());
            expect(button("Apply ragdoll settings").disabled).toBe(true);
        }
        await act(async () => setInputValue(field("Ragdoll Joint limit (°)"),"181"));
        expect(button("Apply ragdoll settings").disabled).toBe(true);
        expect(host.querySelector('[role="alert"]')?.textContent).toContain("180");
        await act(async () => setInputValue(field("Ragdoll Joint limit (°)"),"45"));
        await act(async () => setInputValue(field("Ragdoll Delay (s)"),"0.4"));
        await act(async () => field("Wait for velocity command").click());
        await act(async () => button("Apply ragdoll settings").click());
        const timing = { gravity:9.81, damping:1, delay:.4, limitDegrees:45, onVelocity:true };
        await act(async () => field("Self-collision").click());
        await act(async () => field("Dynamic body contacts").click());
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll: timing });
        expect(actor().spatial3d!.collider).not.toHaveProperty("ragdoll.selfCollision");
        await act(async () => button("Apply ragdoll settings").click());
        const ragdoll = { ...timing, selfCollision:true, dynamicContacts:true };
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll });
        expect(button("Apply ragdoll settings").disabled).toBe(true);
        await act(async () => field("Self-collision").click());
        await act(async () => button("Apply ragdoll settings").click());
        expect(actor().spatial3d!.collider).not.toHaveProperty("ragdoll.selfCollision");
        expect(actor().spatial3d!.collider).toHaveProperty("ragdoll.dynamicContacts",true);
        dispatcher.undo();
        await act(async () => render());
        expect(field("Self-collision").checked).toBe(true);
        expect(field("Dynamic body contacts").checked).toBe(true);
        await act(async () => setInputValue(field("Bone half size x"),"0.5"));
        await act(async () => button("Apply bone box").click());
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll });
        await act(async () => button("Refit collider").click());
        const saved = deserializeDocument(serializeDocument(dispatcher.getDocument()));
        expect(saved.nodes.get("player")!.spatial3d!.collider).toMatchObject({ ragdoll });
        const copy = copySpatial3D(actor().spatial3d!);
        if (copy.collider?.kind !== "bones" || !copy.collider.ragdoll) throw new Error("Lost physics settings.");
        copy.collider.ragdoll.delay = 3;
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll });
        await act(async () => field("Ragdoll physics").click());
        expect(actor().spatial3d!.collider).not.toHaveProperty("ragdoll");
        dispatcher.undo();
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll });
        dispatcher.redo();
        expect(actor().spatial3d!.collider).not.toHaveProperty("ragdoll");
    });

    it("authors a timed get-up and visual weight, preserving the clips across edits, refit and undo", async () => {
        const { motion, dispatcher, actor, render, button, field, choose } = await skinnedInspector();
        const input = (name: string, value: string) => act(async () => setInputValue(field("Ragdoll " + name), value));
        const toggle = () => act(async () => field("Automatic get-up").click());
        const apply = () => button("Apply ragdoll settings");
        await act(async () => field("Ragdoll physics").click());
        const before = serializeDocument(dispatcher.getDocument());
        expect(field("Ragdoll Blend in (s)").value).toBe("0");
        expect(field("Ragdoll Physics weight").value).toBe("1");
        expect(field("Automatic get-up").checked).toBe(false);
        await toggle();
        expect(field("Ragdoll Get up after (s)").value).toBe("2");
        expect(field("Ragdoll Blend (s)").value).toBe("0.25");
        expect(field("Get-up clip").value).toBe("");
        expect(field("Face-down clip")).toBeNull();
        await toggle();
        expect(apply().disabled).toBe(true);
        await input("Blend in (s)", "0.4");
        await input("Physics weight", "1.1");
        expect(apply().disabled).toBe(true);
        await input("Physics weight", "0.65");
        await toggle();
        await input("Get up after (s)", "1.5");
        await input("Blend (s)", "");
        expect(apply().disabled).toBe(true);
        await input("Blend (s)", "0.2");
        expect(field("Get-up clip").textContent).toContain("Up");
        await choose("Get-up clip", "0");
        await choose("Face-down clip", "1");
        await toggle();
        await toggle();
        expect(field("Face-down clip").value).toBe("1");
        expect(serializeDocument(dispatcher.getDocument())).toBe(before);
        await act(async () => apply().click());
        const saved = { blendIn:.4, blendWeight:.65, getUp:{ after:1.5, blend:.2, clip:0, faceDownClip:1 } };
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll:saved });
        expect(apply().disabled).toBe(true);
        dispatcher.undo();
        await act(async () => render());
        expect(serializeDocument(dispatcher.getDocument())).toBe(before);
        expect(field("Automatic get-up").checked).toBe(false);
        dispatcher.redo();
        await act(async () => render());
        await act(async () => button("Refit collider").click());
        const reopened = deserializeDocument(serializeDocument(dispatcher.getDocument()));
        expect(reopened.nodes.get("player")!.spatial3d!.collider).toMatchObject({ ragdoll:saved });
        // A project reopened with replacement assets keeps stale indices visible until explicitly cleared.
        motion.clips.pop();
        await act(async () => render());
        expect(field("Face-down clip").value).toBe("1");
        expect(host.textContent).toContain("Play uses the get-up clip");
        motion.clips.pop();
        await act(async () => render());
        expect(field("Get-up clip").value).toBe("0");
        expect(host.textContent).toContain("Play returns directly to animation");
        await choose("Get-up clip", "");
        expect(field("Face-down clip")).toBeNull();
        await act(async () => apply().click());
        const collider = actor().spatial3d!.collider;
        if (collider?.kind !== "bones") throw new Error("Lost bone collider.");
        expect(collider.ragdoll!.getUp).toEqual({ after:1.5, blend:.2 });
        await input("Blend in (s)", "0");
        await input("Physics weight", "1");
        await toggle();
        await act(async () => apply().click());
        expect(actor().spatial3d!.collider).toMatchObject({ ragdoll: { delay:0 } });
        for (const key of Object.keys(saved)) expect(actor().spatial3d!.collider).not.toHaveProperty("ragdoll." + key);
    });

    it("edits joint limits and active motors with independent drafts, undo and safe refits", async () => {
        const { motion, dispatcher, actor, render, button, field, choose } = await skinnedInspector();
        const input = (name: string, value: string) => act(async () => setInputValue(field(name),value));
        const click = (name: string) => act(async () => button(name).click());
        const collider = () => {
            const c = actor().spatial3d!.collider;
            if (c?.kind !== "bones") throw new Error("Missing collider.");
            return c;
        };
        await act(async () => field("Ragdoll physics").click());
        expect(host.textContent).toContain("Root bone");
        expect(field("Active ragdoll").checked).toBe(false);
        await act(async () => field("Active ragdoll").click());
        expect(field("Ragdoll Stiffness (1/s²)").value).toBe("100");
        await input("Ragdoll Stiffness (1/s²)","401");
        expect(button("Apply ragdoll settings").disabled).toBe(true);
        await input("Ragdoll Stiffness (1/s²)","200");
        await input("Ragdoll Drive damping (1/s)","24");
        await input("Ragdoll Max acceleration (rad/s²)","150");
        await choose("Collision bone","1");
        expect(host.textContent).toContain("Linked to Upper");
        await choose("Joint limits","swing");
        await choose("Twist axis","z");
        await input("Ragdoll Swing (°)","65");
        await input("Ragdoll Min twist (°)","1");
        expect(button("Apply joint settings").disabled).toBe(true);
        await input("Ragdoll Min twist (°)","-15");
        await input("Ragdoll Max twist (°)","120");
        await input("Ragdoll Drive weight","");
        expect(button("Apply joint settings").disabled).toBe(true);
        await input("Ragdoll Drive weight","0.35");
        await input("Bone center y","2");
        expect(collider().ragdoll?.drive).toBeUndefined();
        expect(collider().bones[1].jointLimit).toBeUndefined();
        await click("Apply joint settings");
        const jointLimit = { axis:"z", swingDegrees:65, twistMinDegrees:-15, twistMaxDegrees:120 };
        const drive = { stiffness:200, damping:24, maxAcceleration:150 };
        expect(collider().bones[0]).not.toHaveProperty("jointLimit");
        expect(collider().bones[1]).toMatchObject({ jointLimit, driveWeight:.35 });
        expect(field("Bone center y").value).toBe("2");
        expect(field("Ragdoll Drive damping (1/s)").value).toBe("24");
        await choose("Joint limits","hinge");
        await click("Apply bone box");
        await click("Apply ragdoll settings");
        expect(collider().bones[1].center.y).toBe(2);
        expect(collider().ragdoll?.drive).toEqual(drive);
        expect(field("Joint limits").value).toBe("hinge");
        expect(field("Ragdoll Swing (°)")).toBeNull();
        await click("Apply joint settings");
        expect(collider().bones[1].jointLimit).toEqual({ ...jointLimit, swingDegrees:0 });
        await choose("Joint limits","locked");
        await input("Ragdoll Drive weight","0");
        await click("Apply joint settings");
        expect(collider().bones[1]).toMatchObject({ driveWeight:0,
            jointLimit:{ axis:"z", swingDegrees:0, twistMinDegrees:0, twistMaxDegrees:0 } });
        dispatcher.undo();
        await act(async () => render());
        expect(field("Joint limits").value).toBe("hinge");
        expect(field("Ragdoll Drive weight").value).toBe("0.35");
        await click("Reset joint");
        await click("Apply joint settings");
        expect(collider().bones[1]).not.toHaveProperty("jointLimit");
        expect(collider().bones[1]).not.toHaveProperty("driveWeight");
        dispatcher.undo();
        await act(async () => render());
        await click("Refit collider");
        expect(collider().bones[1]).toMatchObject({ driveWeight:.35, jointLimit:{ ...jointLimit,swingDegrees:0 } });
        expect(collider().bones[1].center.y).not.toBe(2);
        const reopened = deserializeDocument(serializeDocument(dispatcher.getDocument()));
        expect(reopened.nodes.get("player")!.spatial3d!.collider).toEqual(collider());
        motion.nodes[2].name = "Different bone";
        await click("Refit collider");
        expect(collider().bones[1]).not.toHaveProperty("jointLimit");
        expect(collider().bones[1]).not.toHaveProperty("driveWeight");
        expect(collider().ragdoll?.drive).toEqual(drive);
        await act(async () => field("Active ragdoll").click());
        await click("Apply ragdoll settings");
        expect(collider().ragdoll).not.toHaveProperty("drive");
    });

    it("shows the current collision wireframe behind the gizmo and clears it on the next frame", () => {
        const doc = gameReference();
        const spatial = copySpatial3D({ transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "mesh" },
            collider: { kind: "box", center: { x: .25, y: 0, z: 0 }, halfExtents: { x: .2, y: .3, z: .1 } } });
        doc.nodes.get("player")!.spatial3d = spatial;
        const frame = buildFrame3D(doc, new Map(), 200, 200);
        const outline = () => meshColliderPath3D(doc, frame, "player", 200, 200);
        const box = outline();
        expect(box.match(/M/g)).toHaveLength(12);
        const copy = copySpatial3D(spatial);
        copy.collider!.center!.x = 10;
        expect(spatial.collider!.center!.x).toBe(.25);
        const hull = fitMeshCollider3D(animatedTriangle().instances, "convex");
        spatial.collider = hull;
        expect(outline().match(/M/g)).toHaveLength(9);
        expect(outline()).not.toMatch(/NaN|Infinity/);
        const cloned = copySpatial3D(spatial).collider!;
        if (cloned.kind !== "convex" || hull.kind !== "convex") throw new Error("Missing hull");
        expect(cloned.vertices).toEqual(hull.vertices);
        expect(cloned.vertices[0]).not.toBe(hull.vertices[0]);
        expect(cloned.faces[0]).not.toBe(hull.faces[0]);
        const { vertices, faces } = hull;
        spatial.collider = { kind: "compound", maxParts: 3, parts: [
            { vertices, faces }, { vertices: vertices.map(([x,y,z]) => [x-1,y,z]), faces }
        ] };
        const compound = copySpatial3D(spatial).collider!;
        if (compound.kind !== "compound") throw new Error("Missing compound collider");
        expect(compound).toEqual(spatial.collider);
        expect(compound.parts[1].faces[0]).not.toBe(faces[0]);
        expect(outline().match(/M/g)).toHaveLength(18);
        spatial.collider = { kind: "sphere", radius: .3 };
        const sphere = outline();
        expect(sphere.match(/M/g)).toHaveLength(144);
        expect(sphere).not.toMatch(/NaN|Infinity/);
        emitTranslateGizmo3D(host, null);
        emitMeshCollider3D(host, sphere);
        expect(host.querySelector("[data-mesh-collider]")!.getAttribute("d")).toBe(sphere);
        emitTranslateGizmo3D(host, null);
        expect(host.querySelector("[data-mesh-collider]")).toBeNull();
        spatial.collider.center = { x: 0, y: 0, z: 999 };
        expect(outline()).toBe("");
    });

    it("authors nested solid cuts, transforms and safe failure through undoable saved Actions",async()=>{
        const doc=gameReference();doc.nodes.get("goal")!.spatial3d={transform:IDENTITY_TRANSFORM_3D,blockout:{kind:"wall",width:4,height:3,depth:.4},blockoutCollision:true};
        const dispatcher=new ActionDispatcher(doc);
        const render=()=>root.render(<ThreeDInspector node={dispatcher.getDocument().nodes.get("goal") as Node} assets={[]} meshes={new Map()} onChange={next=>{
            expect(dispatcher.dispatchAction(new SetSpatial3DAction(dispatcher.getDocument(),"goal",next)).success).toBe(true);render();
        }}/>);
        const click=async(text:string)=>act(async()=>{const button=Array.from(host.querySelectorAll("button")).find(b=>b.textContent===text);expect(button).toBeDefined();button!.click();});
        await act(async()=>render());await click("Edit solid operations");await click("subtract operand base");
        let tree=dispatcher.getDocument().nodes.get("goal")!.spatial3d!.solidTree!;
        expect(tree.kind).toBe("operation");
        await act(async()=>setInputValue(host.querySelector<HTMLInputElement>('[aria-label="Solid solid-2 position x"]')!,"0.4"));
        const saved=serializeDocument(dispatcher.getDocument()),reopened=deserializeDocument(saved);
        tree=reopened.nodes.get("goal")!.spatial3d!.solidTree!;
        expect(tree.kind==="operation"&&tree.right.kind==="shape"&&tree.right.position[0]).toBe(.4);
        await act(async()=>setInputValue(host.querySelector<HTMLInputElement>('[aria-label="Solid solid-2 width"]')!,"-1"));
        expect(host.querySelector('[role="alert"]')!.textContent).toContain("Previous solid retained");
        expect(serializeDocument(dispatcher.getDocument())).toBe(saved);
        await click("add operand solid-2");
        tree=dispatcher.getDocument().nodes.get("goal")!.spatial3d!.solidTree!;
        expect(tree.kind==="operation"&&tree.right.kind).toBe("operation");
        dispatcher.undo();expect(serializeDocument(dispatcher.getDocument())).toBe(saved);
        dispatcher.redo();await act(async()=>render());await click("Keep left solid-3");
        expect(dispatcher.getDocument().nodes.get("goal")!.spatial3d!.blockoutCollision).toBe(true);
        expect(serializeDocument(dispatcher.getDocument())).toBe(saved);
    });

    it("selects an imported animation through an Action and preserves playback across save/reopen and undo", async () => {
        const doc = gameReference(), fixture = animatedTriangle();
        doc.assets3d = [{ id: "mesh", kind: "mesh", source: "animated.gltf" }];
        doc.nodes.get("player")!.spatial3d = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "mesh" } };
        const dispatcher = new ActionDispatcher(doc);
        await act(async () => root.render(<ThreeDInspector node={doc.nodes.get("player")!} assets={doc.assets3d!}
            meshes={new Map([["mesh", { instances: fixture.instances, motion: fixture.motion }]])}
            onChange={next => { expect(dispatcher.dispatchAction(new SetSpatial3DAction(dispatcher.getDocument(), "player", next)).success).toBe(true); }} />));
        const clip = host.querySelector<HTMLSelectElement>('[aria-label="3D animation clip"]')!;
        await act(async () => { clip.value = "0"; clip.dispatchEvent(new Event("change", { bubbles: true })); });
        expect(deserializeDocument(serializeDocument(dispatcher.getDocument())).nodes.get("player")!.spatial3d!.animation)
            .toEqual({ clip: 0, speed: 1, loop: true });
        expect(dispatcher.undo()?.nodes.get("player")!.spatial3d!.animation).toBeUndefined();
    });

    it("stores an optional 3D clip crossfade and treats zero as off", async () => {
        const doc = gameReference(), fixture = animatedTriangle();
        doc.assets3d = [{ id: "mesh", kind: "mesh", source: "animated.gltf" }];
        doc.nodes.get("player")!.spatial3d = { transform: IDENTITY_TRANSFORM_3D, renderable: { meshAssetId: "mesh" } };
        const dispatcher = new ActionDispatcher(doc);
        const render = () => root.render(<ThreeDInspector node={dispatcher.getDocument().nodes.get("player") as Node} assets={doc.assets3d!}
            meshes={new Map([["mesh", { instances: fixture.instances, motion: fixture.motion }]])}
            onChange={next => {
                expect(dispatcher.dispatchAction(new SetSpatial3DAction(dispatcher.getDocument(), "player", next)).success).toBe(true);
                render();
            }} />);
        await act(async () => render());
        const clip = host.querySelector<HTMLSelectElement>('[aria-label="3D animation clip"]')!;
        await act(async () => { clip.value = "0"; clip.dispatchEvent(new Event("change", { bubbles: true })); });
        const fade = [...host.querySelectorAll("label")].find(label => label.textContent?.includes("Crossfade seconds"))?.nextElementSibling as HTMLInputElement;
        expect(fade.value).toBe("0");
        await act(async () => setInputValue(fade, "0.4"));
        expect(dispatcher.getDocument().nodes.get("player")!.spatial3d!.animation?.fade).toBe(0.4);
        const again = [...host.querySelectorAll("label")].find(label => label.textContent?.includes("Crossfade seconds"))?.nextElementSibling as HTMLInputElement;
        await act(async () => setInputValue(again, "0"));
        expect(dispatcher.getDocument().nodes.get("player")!.spatial3d!.animation?.fade).toBeUndefined();
        const clamped = [...host.querySelectorAll("label")].find(label => label.textContent?.includes("Crossfade seconds"))?.nextElementSibling as HTMLInputElement;
        await act(async () => setInputValue(clamped, "5"));
        expect(deserializeDocument(serializeDocument(dispatcher.getDocument())).nodes.get("player")!.spatial3d!.animation?.fade).toBe(1);
    });

    it("authors billboard composition and lit state", async () => {
        const spatial: Spatial3D = {
            transform: IDENTITY_TRANSFORM_3D,
            composition2d: { mode: "plane", pixelsPerUnit: 100, lit: true }
        };
        const changes: Spatial3D[] = [];
        await act(async () => root.render(<ThreeDInspector node={{ spatial3d: spatial } as Node}
            assets={[]} meshes={new Map()} onChange={next => changes.push(next)} />));

        const facing = host.querySelector<HTMLSelectElement>("[data-composition-2d-mode]")!;
        await act(async () => {
            facing.value = "billboard";
            facing.dispatchEvent(new Event("change", { bubbles: true }));
        });
        expect(changes[changes.length - 1]?.composition2d?.mode).toBe("billboard");

        const lit = host.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
        await act(async () => lit.click());
        expect(changes[changes.length - 1]?.composition2d?.lit).toBe(false);
    });
});
