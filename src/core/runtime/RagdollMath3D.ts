/**
 * @module RagdollMath3D
 * @description World-space vectors and unit quaternions shared by the ragdoll contact and joint solvers.
 */
import type { V3 as V, Rotation as Q } from "./Ragdoll3D";

export const add = (a: V, b: V): V => [a[0]+b[0],a[1]+b[1],a[2]+b[2]];
export const sub = (a: V, b: V): V => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
export const scale = (a: V, k: number): V => [a[0]*k,a[1]*k,a[2]*k];
export const dot = (a: V, b: V) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export const cross = (a: V, b: V): V => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const length = (a: V) => Math.sqrt(dot(a,a));
export const column = (m: number[], i: number): V => [m[i],m[i+1],m[i+2]];
export function clamp(v: V, limit: number) {
    const n = length(v);
    return n > limit ? scale(v,limit/n) : v;
}

export const conjugate = ([x,y,z,w]: Q): Q => [-x,-y,-z,w];
export function product([x,y,z,w]: Q, [a,b,c,d]: Q): Q {
    const q: Q = [w*a+x*d+y*c-z*b,w*b+y*d+z*a-x*c,w*c+z*d+x*b-y*a,w*d-x*a-y*b-z*c];
    const n = Math.hypot(...q);
    return [q[0]/n,q[1]/n,q[2]/n,q[3]/n];
}
export function rotate(q: Q, v: V): V {
    const xyz: V = [q[0],q[1],q[2]];
    const u = scale(cross(xyz,v),2);
    return add(v,add(scale(u,q[3]),cross(xyz,u)));
}
export function turn(q: Q, axis: V): Q {
    const n = length(axis);
    if (n < 1e-12) return q;
    const [x,y,z] = scale(axis,Math.sin(n/2)/n);
    return product([x,y,z,Math.cos(n/2)],q);
}
export function difference(a: Q, b: Q, limit = 0): V {
    const [x,y,z,w] = product(a,conjugate(b)), s = Math.hypot(x,y,z);
    const angle = 2*Math.atan2(s,Math.abs(w));
    return angle <= limit || s < 1e-12 ? [0,0,0] : scale([x,y,z],(angle-limit)*(w<0?-1:1)/s);
}
