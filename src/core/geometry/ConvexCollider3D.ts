/**
 * @module ConvexCollider3D
 * @description Construct bounded enclosing convex hulls from imported mesh positions.
 * Faces are stored as closed, outward polygon loops so contacts and wireframes need no source mesh.
 */
import type { Point3D as Point } from "./Blockout3D";

export interface ConvexMesh3D {
    /** Local offsets from the collider center. */
    vertices: readonly Point[];
    faces: readonly (readonly number[])[];
    /** A fixed set of supporting directions was used for a complex source. */
    simplified?: boolean;
}

// An intersection of 26 planes has at most 48 vertices and 72 edges.
// These limits also bound the edge-axis product for convex vs convex SAT.
const MAX_FACES = 26;
const MAX_VERTICES = 2 * MAX_FACES - 4;
const MAX_EXACT_POINTS = 16384;
const dot = (a: Point, b: Point) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
const sub = (a: Point, b: Point): Point => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
const cross = (a: Point, b: Point): Point => [
    a[1]*b[2] - a[2]*b[1], a[2]*b[0] - a[0]*b[2], a[0]*b[1] - a[1]*b[0]
];
const scale = (v: Point, k: number): Point => [k*v[0], k*v[1], k*v[2]];
const unit = (v: Point) => scale(v, 1 / Math.hypot(...v));
const mean = (vertices: readonly Point[]): Point => {
    let x = 0, y = 0, z = 0;
    for (const p of vertices) { x += p[0]; y += p[1]; z += p[2]; }
    return [x / vertices.length, y / vertices.length, z / vertices.length];
};
const normal = (a: Point, b: Point, c: Point) => unit(cross(sub(b, a), sub(c, a)));

/** The vertex average lies strictly inside any validated hull. A ball around
 * that point gives a conservative distance for the solver's substeps. */
export function convexInnerRadius(mesh: ConvexMesh3D): number {
    const origin = mean(mesh.vertices);
    let radius = Infinity;
    for (const [a,b,c] of mesh.faces) {
        const base = mesh.vertices[a];
        const n = normal(base, mesh.vertices[b], mesh.vertices[c]);
        radius = Math.min(radius, dot(n, sub(base, origin)));
    }
    return radius;
}

/** Validate the stored surface before the runtime constructs contact axes.
 * Require a single convex shell, with each edge shared in opposite directions. */
export function convexMeshError(mesh: Partial<ConvexMesh3D>, limit: number): string | null {
    const { vertices, faces, simplified } = mesh;
    if (!Array.isArray(vertices) || vertices.length < 4 || vertices.length > MAX_VERTICES ||
        !Array.isArray(faces) || faces.length < 4 || faces.length > MAX_FACES ||
        (simplified !== undefined && typeof simplified !== "boolean")) return "Invalid convex collider size or settings.";
    let extent = 0;
    const unique = new Set<string>();
    for (const v of vertices) {
        if (!Array.isArray(v) || v.length !== 3) return "Invalid convex collider vertex.";
        for (const n of v) {
            if (!Number.isFinite(n) || Math.abs(n) > limit) return "Convex collider coordinates exceed the scene limits.";
            extent = Math.max(extent, Math.abs(n));
        }
        unique.add(v.join("/"));
    }
    if (unique.size !== vertices.length) return "Convex collider vertices must be distinct.";
    const epsilon = Math.max(1e-10, extent * 1e-9);
    const edges = new Set<number>(), seen = new Set<number>(), center = mean(vertices);
    const key = (a: number, b: number) => a * MAX_VERTICES + b;
    let corners = 0;
    for (const face of faces) {
        if (!Array.isArray(face) || face.length < 3 || face.length > vertices.length ||
            (corners += face.length) > 2 * (vertices.length + faces.length - 2) ||
            new Set(face).size !== face.length) return "Invalid convex collider face.";
        for (const i of face) {
            if (!Number.isInteger(i) || i < 0 || i >= vertices.length) return "Invalid convex collider face index.";
            seen.add(i);
        }
        const base = vertices[face[0]], n = normal(base, vertices[face[1]], vertices[face[2]]);
        if (!(dot(n, sub(base, center)) > epsilon)) return "Convex collider must enclose volume with outward faces.";
        for (const v of vertices) {
            if (dot(n, sub(v, base)) > epsilon) return "Collider surface must be convex.";
        }
        for (let j = 0; j < face.length; j++) {
            const a = face[j], b = face[(j+1) % face.length], p = vertices[a];
            const edge = key(a,b);
            if (edges.has(edge) || Math.abs(dot(n, sub(p, base))) > epsilon) return "Invalid convex collider face loop.";
            edges.add(edge);
            // Every other corner must be strictly to the left of this directed edge.
            const inward = unit(cross(n, sub(vertices[b],p)));
            for (const i of face) {
                if (i !== a && i !== b && !(dot(inward, sub(vertices[i],p)) > epsilon))
                    return "Convex collider face must be a simple convex polygon.";
            }
        }
    }
    if (seen.size !== vertices.length || vertices.length - edges.size/2 + faces.length !== 2)
        return "Convex collider must be one closed surface.";
    for (const face of faces) for (let i = 0; i < face.length; i++) {
        if (!edges.has(key(face[(i+1) % face.length],face[i]))) return "Open convex collider edge.";
    }
    return null;
}

type Visit = (take: (x: number, y: number, z: number) => void) => void;
type Plane = { n: Point; h: number };
type Triangle = Plane & { ids: number[] };

/** Grow a tetrahedron toward the farthest point outside a face. Replacing
 * all visible triangles at once leaves a horizon of paired boundary edges.
 * Only the final supporting planes are needed, so coplanar triangles merge. */
function hullNormals(points: Point[], seed: number[], epsilon: number): Point[] | null {
    const interior = mean(seed.map(i => points[i]));
    const triangle = (a: number, b: number, c: number): Triangle => {
        const n = normal(points[a], points[b], points[c]);
        const inward = dot(n, sub(interior, points[a])) > 0;
        const out = inward ? scale(n, -1) : n;
        return { n: out, h: dot(out, points[a]), ids: inward ? [a,c,b] : [a,b,c] };
    };
    const [a,b,c,d] = seed;
    let faces = [triangle(a,b,c), triangle(a,b,d), triangle(a,c,d), triangle(b,c,d)];
    const fixed = new Set<Triangle>();
    for (let size = 4; size <= MAX_VERTICES; size++) {
        let eye = -1;
        for (const f of faces) {
            if (fixed.has(f)) continue;
            if (!Number.isFinite(f.h)) return null;
            let best = epsilon;
            for (let i = 0; i < points.length; i++) {
                const distance = dot(f.n, points[i]) - f.h;
                if (distance > best) { best = distance; eye = i; }
            }
            if (eye !== -1) break;
            fixed.add(f);
        }
        if (eye < 0) {
            const result: Point[] = [];
            for (const { n } of faces) {
                if (!result.some(p => Math.hypot(...sub(p,n)) < 1e-8)) result.push(n);
            }
            return result.length <= MAX_FACES ? result : null;
        }
        const horizon = new Map<string, [number,number]>();
        faces = faces.filter(({ ids, n, h }) => {
            if (dot(n, points[eye]) - h <= epsilon) return true;
            for (let i = 0; i < 3; i++) {
                const u = ids[i], v = ids[(i+1)%3];
                if (!horizon.delete(v + "/" + u)) horizon.set(u + "/" + v, [u,v]);
            }
            return false;
        });
        if (horizon.size < 3 || horizon.size + faces.length > 2 * MAX_VERTICES - 4) return null;
        for (const [u,v] of horizon.values()) faces.push(triangle(u,v,eye));
    }
    return null;
}

/** Intersect the supporting half-spaces. Moving each plane out by padding
 * includes a margin along every face, including slanted faces. */
function intersect(planes: Plane[], epsilon: number): ConvexMesh3D {
    const vertices: Point[] = [];
    for (let i = 0; i < planes.length; i++) for (let j = i+1; j < planes.length; j++) {
        const a = planes[i], b = planes[j], ab = cross(a.n, b.n);
        for (let k = j+1; k < planes.length; k++) {
            const c = planes[k], det = dot(ab, c.n);
            if (Math.abs(det) < 1e-10) continue;
            const bc = cross(b.n, c.n), ca = cross(c.n, a.n);
            const solve = (axis: number) => {
                const p = (a.h * bc[axis] + b.h * ca[axis] + c.h * ab[axis]) / det;
                return p === 0 ? 0 : p; // Match the JSON representation of negative zero.
            };
            const p: Point = [solve(0),solve(1),solve(2)];
            if (planes.some(f => dot(f.n,p) - f.h > epsilon)) continue;
            if (!vertices.some(v => Math.hypot(...sub(p,v)) <= epsilon)) vertices.push(p);
        }
    }
    const faces: number[][] = [];
    for (const { n,h } of planes) {
        const ids = vertices.map((_,i) => i).filter(i => Math.abs(dot(n,vertices[i]) - h) <= epsilon);
        if (ids.length < 3) continue;
        const center = mean(ids.map(i => vertices[i]));
        const u = sub(vertices[ids[0]],center), v = cross(n,u);
        const angle = (i: number) => {
            const p = sub(vertices[i],center);
            return Math.atan2(dot(v,p), dot(u,p));
        };
        faces.push(ids.sort((a,b) => angle(a)-angle(b)));
    }
    return { vertices, faces };
}

/** For dense or curved meshes sample face, edge and corner directions of a
 * cube. For a flat source sample in its own plane and preserve both caps. */
function enclosingNormals(axis: Point, n: Point, flat: boolean): Point[] {
    const directions: Point[] = [];
    if (flat) {
        directions.push(n, scale(n,-1));
        const v = cross(n,axis);
        for (let i = 0; i < MAX_FACES-2; i++) {
            const t = Math.PI * 2 * i / (MAX_FACES-2);
            const component = (j: number) => axis[j]*Math.cos(t) + v[j]*Math.sin(t);
            directions.push([component(0), component(1), component(2)]);
        }
    } else {
        for (const x of [-1,0,1]) for (const y of [-1,0,1]) for (const z of [-1,0,1]) {
            if (x || y || z) directions.push(unit([x,y,z]));
        }
    }
    return directions;
}

/** Input positions are centered on the mesh bounds. Large sources are
 * streamed repeatedly with bounded memory, never truncated to a subset. */
export function fitConvexMesh(visit: Visit, longestAxis: number, extent: number, padding: number,
                              halfThickness: number, limit: number): ConvexMesh3D {
    const epsilon = Math.max(1e-10, extent * 1e-9);
    const points: Point[] = [];
    const distinct = new Set<string>();
    let complex = false;
    let a: Point = [Infinity,Infinity,Infinity], b: Point = [-Infinity,-Infinity,-Infinity];
    visit((x,y,z) => {
        const v = longestAxis === 0 ? x : longestAxis === 1 ? y : z;
        if (v < a[longestAxis]) a = [x,y,z];
        if (v > b[longestAxis]) b = [x,y,z];
        if (complex) return;
        const key = [x,y,z].join("/");
        if (distinct.has(key)) return;
        if (points.length === MAX_EXACT_POINTS) { complex = true; return; }
        distinct.add(key);
        points.push([x,y,z]);
    });
    const each: Visit = complex ? visit : take => { for (const [x,y,z] of points) take(x,y,z); };
    const axis = unit(sub(b,a));
    let far = 0, c = a;
    each((x,y,z) => {
        const dx = x-a[0], dy = y-a[1], dz = z-a[2];
        const length2 = (axis[1]*dz-axis[2]*dy)**2 + (axis[2]*dx-axis[0]*dz)**2 + (axis[0]*dy-axis[1]*dx)**2;
        if (length2 > far) { far = length2; c = [x,y,z]; }
    });
    if (far <= epsilon*epsilon) throw new Error("Convex collision requires at least three non-collinear vertices.");
    const n = normal(a,b,c);
    let depth = 0, d = a;
    each((x,y,z) => {
        const distance = Math.abs((x-a[0])*n[0] + (y-a[1])*n[1] + (z-a[2])*n[2]);
        if (distance > depth) { depth = distance; d = [x,y,z]; }
    });
    // Float32 glTF positions introduce small offsets on a tilted sheet.
    // Keep its thickness along the plane normal even with this quantization.
    const flat = depth <= Math.max(epsilon, Math.min(halfThickness * .1, extent * 1e-6));
    const fit = (directions: Point[]) => {
        const planes = directions.map(n => ({ n, h: -Infinity }));
        each((x,y,z) => {
            for (let i = 0; i < planes.length; i++) {
                const plane = planes[i], v = plane.n;
                plane.h = Math.max(plane.h, v[0]*x + v[1]*y + v[2]*z);
            }
        });
        for (const plane of planes) plane.h += padding + (flat ? halfThickness * Math.abs(dot(n,plane.n)) : 0);
        return intersect(planes, epsilon);
    };
    if (!complex) {
        const index = (p: Point) => points.findIndex(q => q[0] === p[0] && q[1] === p[1] && q[2] === p[2]);
        const seed = [index(a), index(b), index(c), index(d)];
        // Give planar models a closed prism in the actual surface direction.
        const surface = flat ? points.map(p => sub(p, scale(n, dot(n,sub(p,a))))) : points;
        const cloud = flat ? surface.concat(surface.map(p => sub(p, scale(n, 2*halfThickness)))) : points;
        if (flat) seed[3] = points.length + seed[0];
        const directions = hullNormals(cloud, seed, epsilon);
        if (directions && padding > 0) {
            // Offsetting two nearly parallel faces at a sharp tip can put
            // their intersection far beyond the mesh. Limit the miter by
            // also intersecting the padded coordinate bounds.
            for (const axis of [[1,0,0],[0,1,0],[0,0,1]] as const) for (const sign of [-1,1]) {
                const direction = scale(axis,sign);
                if (!directions.some(v => Math.hypot(...sub(direction,v)) < 1e-8)) directions.push(direction);
            }
        }
        if (directions && directions.length <= MAX_FACES) {
            const mesh = fit(directions);
            if (!convexMeshError(mesh,limit)) return mesh;
        }
    }
    // Recompute supports over *every* indexed position. Even the reduced
    // shape encloses the source, including outliers in a repeated instance.
    const mesh = fit(enclosingNormals(axis,n,flat));
    const error = convexMeshError(mesh,limit);
    if (error) throw new Error(error + " Check the model scale or try a box.");
    return { ...mesh, simplified: true };
}
