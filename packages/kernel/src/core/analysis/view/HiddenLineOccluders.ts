/**
 * The occluders of hidden-line removal (`HiddenLine.ts`): every face of
 * the kept geometry, triangulated once per mesh, clipped to the part the
 * drawing keeps behind its cut, and indexed by a uniform grid over their
 * footprints in the camera's `(u, v)`.
 */

import type { Face, HalfEdge, HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { hasRails } from '../../half-edge/FaceSurface';
import { isEffectivelyPlanar } from '../../half-edge/RuledSurface';

import { halfEdgeToMeshGL, type MeshGLGridReport } from '../../half-edge/MeshGLConverter';
import { cutPlaneDepth, rangeRuns, type CutConvention } from './CutConventions';
import type { ProjectableMeshItem } from './ProjectedEntities';
import { GRID_CELL_FLOOR } from '../../math/tolerances/scene';
import { isGridKind } from '../../half-edge/GridCarrier';

/**
 * How a face occludes: `exact` when its triangles ARE the
 * face (a straight-edged planar face, or a holed grid-kind face, which
 * has no trim contract); `rail` for a curved rail-pair face, `param`
 * for a grid kind (Bézier patch, NURBS, tangent-developable),
 * `planar-curved` for a planar face with a curved boundary. Those are
 * known exactly, so their triangles only nominate: a grown test picks
 * the candidates, and the true face decides.
 * @internal
 */
export type FaceKind = 'exact' | 'rail' | 'param' | 'planar-curved';

/**
 * @internal
 */
export function faceKind(mesh: HalfEdgeMesh, face: Face): FaceKind {
    if (hasRails(face.surface) && !isEffectivelyPlanar(mesh, face)) return 'rail';
    if (isGridKind(face.surface.kind)) return face.innerLoops.length === 0 ? 'param' : 'exact';
    const planar = face.surface.kind === 'planar' || isEffectivelyPlanar(mesh, face);
    if (planar && faceLoops(mesh, face).some((loop) => loop.some((he) => he.curve.type !== 'line'))) return 'planar-curved';
    return 'exact';
}

/**
 * A face's outer loop, then its inner loops.
 * @internal
 */
export function faceLoops(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    return [mesh.getFaceEdges(face, 'outer'), ...face.innerLoops.map((_, i) => mesh.getFaceEdges(face, i))];
}

/**
 * One mesh's triangulation: mesh-space positions, triangles, boundary
 * flags, and each triangle's face (index into `faces`).
 * @internal
 */
export interface MeshTriangles {
    positions: ArrayLike<number>;
    tris: number[];
    flags: boolean[];
    faces: Face[];
    kinds: FaceKind[];
    triFace: number[];
}

/**
 * Triangulate a mesh once for all its instances: the composer's soup,
 * with each triangle edge flagged face boundary when no other triangle of
 * the same face shares it.
 * @internal
 */
export function meshTriangles(mesh: ProjectableMeshItem['mesh']): MeshTriangles | null {
    const faceIndex = new Map<string, number>();
    const faces: Face[] = [];
    for (const face of mesh.faces.values()) {
        faceIndex.set(face.id, faceIndex.size);
        faces.push(face);
    }
    const report: MeshGLGridReport = { gridFaceIds: new Set() };
    let soup;
    try {
        soup = halfEdgeToMeshGL(mesh, 0, undefined, faceIndex, report);
    } catch {
        return null; // a mesh the converter cannot read occludes nothing
    }
    const tv = soup.triVerts;
    const fid = soup.faceID;
    const edgeKey = (f: number, a: number, b: number) => `${f}:${Math.min(a, b)}:${Math.max(a, b)}`;
    const shared = new Map<string, number>();
    for (let t = 0; t < tv.length / 3; t++) {
        const f = fid ? fid[t] : -1;
        for (let k = 0; k < 3; k++) {
            const key = edgeKey(f, tv[3 * t + k], tv[3 * t + (k + 1) % 3]);
            shared.set(key, (shared.get(key) ?? 0) + 1);
        }
    }
    const flags: boolean[] = [];
    for (let t = 0; t < tv.length / 3; t++) {
        const f = fid ? fid[t] : -1;
        for (let k = 0; k < 3; k++) flags.push(shared.get(edgeKey(f, tv[3 * t + k], tv[3 * t + (k + 1) % 3])) === 1);
    }
    const kinds = faces.map((face) => {
        try {
            return faceKind(mesh, face);
        } catch {
            return 'exact' as const;
        }
    });
    const triFace = Array.from({ length: tv.length / 3 }, (_, t) => (fid ? fid[t] : -1));
    return { positions: report.positions ?? soup.vertProperties, tris: Array.from(tv), flags, faces, kinds, triFace };
}

/**
 * A point in the camera frame: plane coordinates and depth.
 * @internal
 */
export interface FramePoint { u: number; v: number; s: number }

/**
 * A clipped polygon vertex, with whether the edge leaving it is face boundary.
 * @internal
 */
export interface PolyVertex extends FramePoint { boundary: boolean }

/**
 * Flat occluder store: 9 coordinates (u, v, s × 3, counter-clockwise in
 * `(u, v)`) and a 3-bit boundary mask (bit k: edge k→k+1 is boundary).
 * @internal
 */
export class Occluders {
    coords: number[] = [];
    masks: number[] = [];
    /** The curved owner a triangle nominates for (index), or −1: the triangle decides. */
    owners: number[] = [];
    /** How far a nominating triangle is grown (its chord deviation bound). */
    grows: number[] = [];
    get count(): number { return this.masks.length; }

    /** Add a polygon (fan-triangulated; fan diagonals are internal). */
    addPolygon(poly: readonly PolyVertex[], areaEps: number, owner = -1, grow = 0): void {
        for (let i = 1; i + 1 < poly.length; i++) {
            const a = poly[0];
            const b = poly[i];
            const c = poly[i + 1];
            // Edge flags: a→b is the polygon's edge only for i = 1; b→c is
            // always a polygon edge; c→a only for the last triangle.
            const fab = i === 1 ? a.boundary : false;
            const fbc = b.boundary;
            const fca = i + 2 === poly.length ? c.boundary : false;
            this.addTriangle(a, b, c, fab, fbc, fca, areaEps, owner, grow);
        }
    }

    addTriangle(
        a: FramePoint, b: FramePoint, c: FramePoint,
        fab: boolean, fbc: boolean, fca: boolean,
        areaEps: number,
        owner = -1,
        grow = 0,
    ): void {
        const area = (b.u - a.u) * (c.v - a.v) - (c.u - a.u) * (b.v - a.v);
        // Edge-on to the camera: a zero-area footprint covers nothing
        // (a curved face's true surface still does, through its other
        // triangles, grown).
        if (Math.abs(area) <= areaEps) return;
        this.owners.push(owner);
        this.grows.push(grow);
        if (area > 0) {
            this.coords.push(a.u, a.v, a.s, b.u, b.v, b.s, c.u, c.v, c.s);
            this.masks.push((fab ? 1 : 0) | (fbc ? 2 : 0) | (fca ? 4 : 0));
        } else {
            // Reverse to counter-clockwise: a, c, b — edges a→c, c→b, b→a.
            this.coords.push(a.u, a.v, a.s, c.u, c.v, c.s, b.u, b.v, b.s);
            this.masks.push((fca ? 1 : 0) | (fbc ? 2 : 0) | (fab ? 4 : 0));
        }
    }
}

/**
 * A uniform grid over the occluders' footprints.
 * @internal
 */
export class FootprintGrid {
    private readonly cells: number[][];
    private readonly stamp: Int32Array;
    private query = 0;
    readonly minU: number;
    readonly minV: number;
    readonly cellU: number;
    readonly cellV: number;
    readonly nu: number;
    readonly nv: number;

    private readonly occ: Occluders;

    constructor(occ: Occluders) {
        this.occ = occ;
        const c = occ.coords;
        let minU = Infinity, minV = Infinity, maxU = -Infinity, maxV = -Infinity;
        for (let i = 0; i < c.length; i += 3) {
            minU = Math.min(minU, c[i]); maxU = Math.max(maxU, c[i]);
            minV = Math.min(minV, c[i + 1]); maxV = Math.max(maxV, c[i + 1]);
        }
        const n = Math.max(1, Math.min(256, Math.ceil(Math.sqrt(occ.count / 2))));
        this.nu = n;
        this.nv = n;
        this.minU = Number.isFinite(minU) ? minU : 0;
        this.minV = Number.isFinite(minV) ? minV : 0;
        this.cellU = Math.max((maxU - this.minU) / n, GRID_CELL_FLOOR);
        this.cellV = Math.max((maxV - this.minV) / n, GRID_CELL_FLOOR);
        this.cells = Array.from({ length: n * n }, () => []);
        this.stamp = new Int32Array(occ.count);
        for (let t = 0; t < occ.count; t++) {
            const o = t * 9;
            const u0 = Math.min(c[o], c[o + 3], c[o + 6]);
            const u1 = Math.max(c[o], c[o + 3], c[o + 6]);
            const v0 = Math.min(c[o + 1], c[o + 4], c[o + 7]);
            const v1 = Math.max(c[o + 1], c[o + 4], c[o + 7]);
            const g = occ.grows[t];
            this.forCells(u0 - g, v0 - g, u1 + g, v1 + g, (cell) => this.cells[cell].push(t));
        }
    }

    private forCells(u0: number, v0: number, u1: number, v1: number, fn: (cell: number) => void): void {
        const i0 = this.clampU(Math.floor((u0 - this.minU) / this.cellU));
        const i1 = this.clampU(Math.floor((u1 - this.minU) / this.cellU));
        const j0 = this.clampV(Math.floor((v0 - this.minV) / this.cellV));
        const j1 = this.clampV(Math.floor((v1 - this.minV) / this.cellV));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn(j * this.nu + i);
    }

    private clampU(i: number): number { return Math.max(0, Math.min(this.nu - 1, i)); }
    private clampV(j: number): number { return Math.max(0, Math.min(this.nv - 1, j)); }

    /** Every occluder whose footprint box may meet the box, once each. */
    candidates(u0: number, v0: number, u1: number, v1: number, out: number[]): void {
        out.length = 0;
        if (this.occ.count === 0) return;
        const q = ++this.query;
        this.forCells(u0, v0, u1, v1, (cell) => {
            for (const t of this.cells[cell]) {
                if (this.stamp[t] === q) continue;
                this.stamp[t] = q;
                out.push(t);
            }
        });
    }
}

/**
 * Clip a convex polygon to `f(P) ≥ 0` for an affine `f` of the frame
 * point (Sutherland–Hodgman). New edges along the clip line are internal.
 */
function clipPolygon(poly: PolyVertex[], f: (p: FramePoint) => number): PolyVertex[] {
    const out: PolyVertex[] = [];
    for (let i = 0; i < poly.length; i++) {
        const a = poly[i];
        const b = poly[(i + 1) % poly.length];
        const fa = f(a);
        const fb = f(b);
        // Inside: `a` keeps its edge (whole, or up to the crossing).
        if (fa >= 0) out.push({ ...a });
        if ((fa >= 0) !== (fb >= 0)) {
            const t = fa / (fa - fb);
            out.push({
                u: a.u + (b.u - a.u) * t,
                v: a.v + (b.v - a.v) * t,
                s: a.s + (b.s - a.s) * t,
                // Entering (fa < 0): the rest of a→b is the original edge.
                // Leaving: the next edge runs along the clip line.
                boundary: fa < 0 ? a.boundary : false,
            });
        }
    }
    return out;
}

/**
 * The constraints a cut keeps, per jog run: each an affine function of the
 * frame point that must be ≥ 0. Computed once per cut.
 * @internal
 */
export type Keep = ((p: FramePoint) => number)[];
/**
 * @internal
 */
export function keepConstraints(cut: CutConvention): Keep[] {
    return rangeRuns(cut).map((run) => {
        const keep: Keep = [];
        const top = cutPlaneDepth(run.cut);
        if (Number.isFinite(top)) keep.push((p) => top - p.s);
        if (run.cut.kind === 'range' && run.cut.far !== null) {
            const floor = run.cut.cutAt - run.cut.far;
            keep.push((p) => p.s - floor);
        }
        if (Number.isFinite(run.from)) keep.push((p) => p.u - run.from);
        if (Number.isFinite(run.to)) keep.push((p) => run.to - p.u);
        return keep;
    });
}

/**
 * The part of a triangle a camera's drawing keeps, per run — the
 * triangle itself when it is wholly inside a run (the common case, no
 * clipping).
 * @internal
 */
export function keptPieces(tri: PolyVertex[], runs: readonly Keep[]): PolyVertex[][] {
    const pieces: PolyVertex[][] = [];
    for (const keep of runs) {
        if (keep.every((f) => tri.every((p) => f(p) >= 0))) {
            pieces.push(tri);
            continue;
        }
        let poly = tri;
        for (const f of keep) {
            poly = clipPolygon(poly, f);
            if (poly.length < 3) break;
        }
        if (poly.length >= 3) pieces.push(poly);
    }
    return pieces;
}

