/**
 * @module ConvexDecomposition3D
 * @description Approximate convex decomposition of triangle surfaces for authored compound colliders.
 *
 * Separate islands before cutting a connected surface. Use recessed faces
 * (outline edges for flat meshes) as candidate planes. Clip crossing polygons
 * so an entire triangle cannot disappear or bridge the opening we just found.
 */
import type { Point3D as Point } from "./Blockout3D";
import { type ConvexMesh3D, convexMeshError, fitConvexMesh } from "./ConvexCollider3D";

export const DEFAULT_CONVEX_PARTS = 8;
export const MAX_CONVEX_PARTS = 16;
export const MAX_DECOMPOSITION_TRIANGLES = 65536;
const MAX_CORNERS = 6 * MAX_DECOMPOSITION_TRIANGLES;
const MAX_PLANES = 4;

export interface CompoundMesh3D {
    /** Every part uses the same local origin (the collider's center). */
    parts: readonly ConvexMesh3D[];
    maxParts?: number;
}

function partLimitError(n: number) {
    return Number.isInteger(n) && n >= 1 && n <= MAX_CONVEX_PARTS
        ? null : `Use a whole number from 1 to ${MAX_CONVEX_PARTS} for maximum hulls.`;
}

export function compoundMeshError(mesh: Partial<CompoundMesh3D>, limit: number): string | null {
    const { parts, maxParts = MAX_CONVEX_PARTS } = mesh;
    const error = partLimitError(maxParts);
    if (error) return error;
    if (!Array.isArray(parts) || !parts.length || parts.length > maxParts) return "Invalid convex part count.";
    for (const part of parts) {
        if (!part || typeof part !== "object" || Array.isArray(part) ||
            Object.keys(part).some(key => !["vertices", "faces", "simplified"].includes(key))) {
            return "Expected a convex mesh for each part.";
        }
        const reason = convexMeshError(part, limit);
        if (reason) return reason;
    }
    return null;
}

type Polygon = Point[];
type Surface = Polygon[];
type Plane = { normal: Point; offset: number };
type Piece = { surface: Surface; hull: ConvexMesh3D; extent: number; volume: number; corners: number };
type Visit = (take: (x: number, y: number, z: number) => void) => void;
const dot = (a: Point,b: Point) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
const sub = (a: Point,b: Point): Point => [a[0]-b[0],a[1]-b[1],a[2]-b[2]];
const cross = (a: Point,b: Point): Point => [
    a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]
];
const unit = (v: Point): Point => {
    const d = Math.hypot(...v);
    return [v[0]/d,v[1]/d,v[2]/d];
};
const midpoint = (a: Point,b: Point): Point => [(a[0]+b[0])/2,(a[1]+b[1])/2,(a[2]+b[2])/2];
const faceNormal = (a: Point,b: Point,c: Point) => cross(sub(b,a),sub(c,a));

function bounds(surface: Surface) {
    const low: [number,number,number] = [Infinity,Infinity,Infinity], high: [number,number,number] = [-Infinity,-Infinity,-Infinity];
    for (const polygon of surface) for (const point of polygon) for (let i = 0; i < 3; i++) {
        low[i] = Math.min(low[i],point[i]); high[i] = Math.max(high[i],point[i]);
    }
    const span = sub(high,low), extent = Math.max(...span);
    return { center: midpoint(low,high), axis: span.indexOf(extent), extent };
}

/** Weld by position across glTF material and UV seams. Degenerate triangles
 * have no area and must not join otherwise separate pieces. */
function islands(visit: Visit): Surface[] {
    const triangles: Surface = [], parent: number[] = [];
    const vertices = new Map<string, number>();
    function root(i: number): number {
        while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
        return i;
    }
    let triangle: Polygon = [], count = 0;
    visit((x,y,z) => {
        if (++count > 3 * MAX_DECOMPOSITION_TRIANGLES) {
            throw new Error("Convex decomposition supports up to 65,536 triangles. Use a simpler mesh or a single hull.");
        }
        triangle.push([x,y,z]);
        if (triangle.length !== 3) return;
        const [a,b,c] = triangle;
        triangle = [];
        if (!Math.hypot(...faceNormal(a,b,c))) return;
        const index = triangles.length;
        parent.push(index);
        triangles.push([a,b,c]);
        for (const p of triangles[index]) {
            const key = p.join("/"), previous = vertices.get(key);
            if (previous === undefined) vertices.set(key,index);
            else parent[root(index)] = root(previous);
        }
    });
    if (triangle.length) throw new Error("Incomplete mesh triangles.");
    if (!triangles.length) throw new Error("Convex decomposition needs at least one triangle with area.");
    const groups = new Map<number,Surface>();
    for (let i = 0; i < triangles.length; i++) {
        const id = root(i);
        if (!groups.has(id)) groups.set(id,[]);
        groups.get(id)!.push(triangles[i]);
    }
    return [...groups.values()];
}

/** If there are more islands than parts, group nearby islands without
 * omitting any triangles. Split at the widest remaining gap between centers. */
function groupIslands(components: Surface[], maxParts: number): Surface[] {
    if (components.length <= maxParts) return components;
    const clusters = [components.map(surface => ({ surface, center: bounds(surface).center }))];
    while (clusters.length < maxParts) {
        let gap = -1, balance = 0, best = 0, axis = 0, index = 0;
        for (const [i, group] of clusters.entries()) {
            if (group.length < 2) continue;
            for (let k = 0; k < 3; k++) {
                const values = group.map(g => g.center[k]).sort((a,b) => a-b);
                for (let j = 1; j < values.length; j++) {
                    const d = values[j]-values[j-1], smaller = Math.min(j,values.length-j);
                    // Prefer a central cut for regularly spaced pieces.
                    if (d > gap || (d === gap && smaller > balance)) {
                        gap = d; balance = smaller; best = i; axis = k; index = j;
                    }
                }
            }
        }
        const group = clusters[best].sort((a,b) => a.center[axis]-b.center[axis]);
        clusters.push(group.splice(index));
    }
    return clusters.map(group => group.flatMap(g => g.surface));
}

function piece(surface: Surface, halfThickness: number, limit: number, padding = 0): Piece {
    const { extent, axis } = bounds(surface);
    const hull = fitConvexMesh(take => {
        for (const polygon of surface) for (const p of polygon) take(p[0],p[1],p[2]);
    }, axis, extent, padding, halfThickness, limit);
    // Signed tetrahedral volume, measured about a local vertex for precision.
    const vertices = hull.vertices.map(v => sub(v,hull.vertices[0]));
    let volume = 0;
    for (const face of hull.faces) for (let j = 2; j < face.length; j++) {
        volume += dot(vertices[face[0]],cross(vertices[face[j-1]],vertices[face[j]]))/6;
    }
    return { surface, hull, volume, extent, corners: surface.reduce((n,p) => n+p.length,0) };
}

/** Keep only a few distinct planes with large recessed surfaces. Testing
 * actual child volumes later rejects cuts that only add contact surfaces. */
function candidates({ surface, hull, extent }: Piece): Plane[] {
    const threshold = Math.max(extent * 1e-5, 1e-9);
    const planes = hull.faces.map(([a,b,c]) => {
        const p = hull.vertices[a], normal = unit(faceNormal(p,hull.vertices[b],hull.vertices[c]));
        return { normal, offset: dot(normal,p) };
    });
    const best: (Plane & {score:number})[] = [];
    // Sample witnesses to distinguish recessed patches from exterior faces
    // on a curved model whose enclosing hull used reduced directions.
    const samples: Point[] = [];
    if (hull.simplified && surface.length > 24) {
        for (let i = 0; i < 64; i++) samples.push(surface[Math.floor(i*surface.length/64)][i%3]);
    }
    function consider(direction: Point, point: Point, area: number, flatNormal?: Point) {
        let depth = Infinity;
        for (const plane of planes) {
            if (flatNormal && Math.abs(dot(plane.normal,flatNormal)) > .99) continue;
            depth = Math.min(depth,plane.offset-dot(plane.normal,point));
            if (depth < threshold) return;
        }
        const score = depth*area;
        if (!(score > 0) || (best.length === MAX_PLANES && score <= best[MAX_PLANES-1].score)) return;
        const normal = unit(direction), offset = dot(normal,point);
        if (samples.length && (!samples.some(p => dot(normal,p)-offset > threshold) ||
            !samples.some(p => dot(normal,p)-offset < -threshold))) return;
        const existing = best.findIndex(p => Math.abs(dot(normal,p.normal)) > .999999 &&
            Math.abs(dot(p.normal,point)-p.offset) < threshold);
        if (existing >= 0) {
            if (best[existing].score >= score) return;
            best.splice(existing,1);
        }
        best.push({normal,offset,score});
        best.sort((a,b) => b.score-a.score);
        if (best.length > MAX_PLANES) best.pop();
    }
    // A flat source has two artificial caps. Use its open perimeter, ignoring
    // both the caps and internal triangulation diagonals when finding notches.
    let area = 0, normal: Point = [0,0,0], base: Point = [0,0,0];
    for (const [a,b,c] of surface) {
        const n = faceNormal(a,b,c), size = Math.hypot(...n);
        if (size > area) { area = size; normal = unit(n); base = a; }
    }
    const offset = dot(normal,base);
    if (area && surface.every(polygon => polygon.every(v => Math.abs(dot(normal,v)-offset) < threshold))) {
        const edges = new Map<string,{a:Point;b:Point;count:number}>();
        for (const polygon of surface) for (let i = 0; i < polygon.length; i++) {
            const a = polygon[i], b = polygon[(i+1)%polygon.length], u = a.join("/"), v = b.join("/");
            const key = u < v ? u+" "+v : v+" "+u;
            const edge = edges.get(key);
            if (edge) edge.count++;
            else edges.set(key,{a,b,count:1});
        }
        for (const {a,b,count} of edges.values()) if (count === 1) {
            const delta = sub(b,a);
            consider(cross(normal,delta),midpoint(a,b),Math.hypot(...delta),normal);
        }
    } else {
        for (const polygon of surface) {
            const a = polygon[0];
            for (let i = 2; i < polygon.length; i++) {
                const b = polygon[i-1], c = polygon[i], n = faceNormal(a,b,c);
                consider(n,[(a[0]+b[0]+c[0])/3,(a[1]+b[1]+c[1])/3,(a[2]+b[2]+c[2])/3],Math.hypot(...n));
            }
        }
    }
    // For a curved recess, local tangent planes can only shave off thin
    // slivers. Bisect along the longest dimension to expose the opening.
    if (samples.length && best.length) {
        const { center, axis } = bounds(surface);
        const n: [number,number,number] = [0,0,0];
        n[axis] = 1;
        return [{ normal:n, offset:center[axis] }];
    }
    return best;
}

/** Clip the polygons themselves. A coplanar face belongs on just one
 * side of a recess, so try both assignments independent of source winding. */
function cut(surface: Surface, plane: Plane, epsilon: number, available: number) {
    const left: Surface = [], right: Surface = [], on: Surface = [];
    let corners = 0;
    for (const polygon of surface) {
        const distances = polygon.map(p => dot(p,plane.normal)-plane.offset);
        const negative = distances.some(d => d < -epsilon), positive = distances.some(d => d > epsilon);
        if (negative && positive) {
            const low: Polygon = [], high: Polygon = [];
            for (let i = 0; i < polygon.length; i++) {
                const j = (i+1)%polygon.length;
                const a = polygon[i], b = polygon[j], x = distances[i], y = distances[j];
                if (x <= epsilon) low.push(a);
                if (x >= -epsilon) high.push(a);
                if ((x < -epsilon && y > epsilon) || (y < -epsilon && x > epsilon)) {
                    // Use the same evaluation order on the opposite edge of
                    // the adjacent triangle so the new seam welds exactly.
                    const start = x < 0 ? a : b, end = x < 0 ? b : a;
                    const t = (x < 0 ? x : y) / (x < 0 ? x-y : y-x);
                    const coordinate = (k: number) => start[k]+(end[k]-start[k])*t;
                    const p: Point = [coordinate(0),coordinate(1),coordinate(2)];
                    low.push(p); high.push(p);
                }
            }
            left.push(low); right.push(high);
            corners += low.length + high.length;
        } else {
            (negative ? left : positive ? right : on).push(polygon);
            corners += polygon.length;
        }
        if (corners > available) return [];
    }
    if (!left.length || !right.length) return [];
    return on.length ? [[left.concat(on),right],[left,right.concat(on)]] : [[left,right]];
}

export function decomposeMesh(visit: Visit, maxParts: number, padding: number, halfThickness: number,
                              limit: number): CompoundMesh3D {
    const error = partLimitError(maxParts);
    if (error) throw new Error(error);
    const pieces = groupIslands(islands(visit),maxParts).map(surface => piece(surface,halfThickness,limit));
    const finished = new Set<Piece>();
    const neutral: {source:Piece; left:Piece; right:Piece}[] = [];
    let corners = pieces.reduce((sum,p) => sum+p.corners,0);
    while (pieces.length < maxParts) {
        // Prefer large unprocessed regions. Keep the last known enclosing
        // fit if the next cut would overflow the geometry or work budget.
        const source = pieces.filter(p => !finished.has(p)).sort((a,b) => b.volume-a.volume)[0];
        if (!source) break;
        finished.add(source);
        let split: Piece[] | undefined;
        let best = source.volume * 1.000001;
        for (const plane of candidates(source)) {
            const options = cut(source.surface,plane,source.extent*1e-7,MAX_CORNERS-corners+source.corners);
            for (const pair of options) {
                let children;
                try { children = pair.map(surface => piece(surface,halfThickness,limit)); }
                catch { continue; } // Thin fragments can be too small for a valid hull.
                const total = children[0].volume+children[1].volume;
                if (total < best) { best = total; split = children; }
            }
        }
        if (split) {
            // Through-holes sometimes need several cuts before the first
            // reduction. Remember temporary cuts to discard any useless ones.
            if (best >= source.volume * .999999) neutral.push({ source,left:split[0],right:split[1] });
            finished.delete(source);
            pieces.splice(pieces.indexOf(source),1,...split);
            corners += split[0].corners + split[1].corners - source.corners;
        }
    }
    for (const { source,left,right } of neutral.reverse()) {
        const index = pieces.indexOf(left);
        if (index !== -1 && pieces[index+1] === right) pieces.splice(index,2,source);
    }
    const parts = pieces.map(p => padding ? piece(p.surface,halfThickness,limit,padding).hull : p.hull);
    return { maxParts, parts };
}
