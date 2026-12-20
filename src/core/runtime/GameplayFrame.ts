/** @module GameplayFrame @description Render projections shared by editor Play and standalone games. */
import type { ReadonlyDocument } from "../document/Document";
import { applyParallax } from "../document/Depth";
import { applyAnimations, applyMotionFades } from "./AnimationPlayback";
import { applyPose } from "./Parts";
import { applyCells, applyFacing, applySpawns, applyTileAnimations, applyWorld, type WorldState } from "./World";
import { applyWorld3D, type World3DState } from "./World3D";

/** Apply the camera offset last so it never affects physics, walk distance or the follow target. */
export function gameplayFrame2D(doc: ReadonlyDocument, world: WorldState,
    viewport: { x: number; y: number; zoom: number }): ReadonlyDocument {
    const positioned = applyWorld(applySpawns(doc, world), world);
    const posed = applyPose(applyFacing(positioned, world), world);
    const tiled = applyTileAnimations(applyCells(posed, world), world.time);
    return applyParallax(applyAnimations(tiled, world.animations), viewport);
}

/** Materialize spawned objects before sampling their animation tracks. */
export function gameplayFrame3D(doc: ReadonlyDocument, world: World3DState): ReadonlyDocument {
    const animated = applyAnimations(applyWorld3D(doc, world), world.animations);
    return applyMotionFades(animated, world.motionFades, world.time);
}
