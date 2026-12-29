/**
 * ADR-118 — point-in-solid and interior sample points on exact faces.
 *
 * The classify-and-select Boolean (ADR-118) cuts each operand's faces
 * where the other operand's faces cross them, then asks of every piece:
 * does it lie inside, outside, or on the other solid? It answers by
 * taking one point strictly inside the piece ({@link interiorSamplePoint})
 * and classifying that point against the other solid
 * ({@link classifyPointInSolid}). Both work on the faces' exact surfaces:
 * nothing here is tessellated.
 *
 * ## Point in solid: ray parity on the exact faces
 *
 * A ray from the point crosses a closed shell an odd number of times when
 * the point is inside. Each crossing is solved by
 * `intersectCurveFace` (ADR-108 K2), the same solver `raycastFaceExact`
 * asks: closed forms for planes, right cylinders and cones, the ruling
 * equation for rail pairs, subdivision plus Newton for the grid kinds and
 * lifted host patches, and the trimmed-face test against each loop in its
 * own form.
 *
 * Parity is only right when every crossing is clean. A ray is DEGENERATE,
 * and the next direction is tried, when for any face of the shell:
 *
 *  - a crossing is tangential (the solver's `tangent` flag, ADR-108 D4);
 *  - the ray lies in the face's surface for a stretch (an overlap);
 *  - a crossing lies within `tol` of the face's trimmed boundary (an edge
 *    or a vertex), tested in the face's own 2D domain by probing the
 *    trim region a world distance `tol` around the crossing, and in 3D
 *    against the face's vertices (a pole, where `(u, v)` is singular);
 *  - the solver could not certify its count (two resolutions disagreed).
 *
 * A face bounded by straight edges and flat within `tol` (a planar face,
 * or a flat ruled quad) is not asked of the solver: the ray is the segment
 * from the point to a stored far point, and whether it crosses the face is
 * decided by exact signs of `orient3d` on stored doubles
 * ({@link segmentCrossesPolygon}). Two such
 * faces at a shared edge read the same sign for that edge, so the ray is
 * counted on exactly one of them however close it passes, at any distance
 * from the origin; only a ray exactly through the edge is degenerate. The
 * band stays on two tests that are tolerant by nature: the point within
 * `tol` of the face's plane (a crossing at the point itself), and the
 * face's flatness (a face of four or more double corners is flat only
 * within a band).
 *
 * A curved face, and a flat face with a curved edge, keep the floating
 * crossings and the band tests above: the solver's crossings are iterated
 * to a tolerance and its trims sampled, so no exact sign exists to take.
 * The cull of a face by its box is widened by its own rounding, so it
 * never drops a face the ray meets.
 *
 * The directions are a fixed list ({@link CLASSIFY_DIRECTIONS}), the same
 * on every call, so a classification is deterministic. None is parallel to
 * a coordinate axis or a face diagonal of the unit cube, so axis-aligned
 * boxes do not make the first ray degenerate by construction; a ray that
 * is still unlucky goes on to the next.
 *
 * ## On
 *
 * A point within `tol` of a face (its surface, inside its trimmed region
 * or within `tol` of its boundary) is `'on'`. That test is a projection
 * onto each face's surface, not a ray, so it does not depend on the
 * direction list. `tol` is the classification's stated band. On a
 * straight-edged flat face the distance to the boundary is to each edge
 * in closed form and the foot's containment exact; elsewhere the boundary
 * is found by a ring of probes about the foot.
 *
 * ## Refusals
 *
 * `face-unresolved`: a face the solver cannot read (a `host-patch` whose
 * host is not in the mesh, a face with no boundary); the caller falls back
 * to the BSP engine (ADR-118 §Fallback). `no-clean-ray`: every direction
 * was degenerate.
 *
 * ## Interior sample point
 *
 * A point strictly inside a face's trimmed region, on its exact surface,
 * as far from its outer loop and its holes as a search finds: a grid over
 * the region's 2D box (the face's plane frame for a flat face, its
 * `(u, v)` domain otherwise), each candidate scored by its CLEARANCE, the
 * world distance to the nearest loop piece or domain edge, then the best
 * refined on finer grids around it. The distance is in closed form per
 * piece (a segment, an arc, a rational Bézier read as chords with their
 * sag taken off), not marched: a face whose loop is a bare containment
 * test (a `disc`) is the only one still scored by the old fan of
 * containment queries. In `(u, v)` the domain is scaled by the surface's
 * partials at the candidate, so the clearance is in world units on a
 * curved face too.
 * A loop piece read as a sampled function (a `patch-intersection` or
 * `surface-intersection` edge) is searched as chords through it, its sag
 * taken off the clearance, and the point found is checked against the
 * face's own region: each exact containment query samples such a piece.
 * The search reads the region through `preparedRegionContains`, which
 * reads each piece's bounds once and skips a piece the query's ray cannot
 * cross (the same answers; ADR-118 slice 5).
 *
 * The kernel only: nothing here imports tools, commands or the UI.
 *
 * @see ADR-118
 * @internal
 */
import { thinStripCandidates } from './ThinStripCandidates';
import { Vector3 } from '../math/linear';
import { boxGrid } from '../math/BoxGrid';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import {
    faceModel, intersectCurveFace, toFrame, type CurveSolveMemo, type FaceModel, type IntersectCurveFaceOptions,
} from '../math/CurveSurfaceIntersection';
import { cachedFaceModel, regionFaceModel, stillCachedFaceModel } from '../math/FaceModelCache';
import { boxDiag, projectToSurface, type Box3, type SurfaceEval } from '../math/CurveSurfaceSolve';
import {
    piecePoint, preparedRegionContains, regionContains, type Loop2, type P2, type Piece2, type Region,
} from '../math/FaceTrimRegion';
import { MAX_BOUNDARY_WALK_STEPS } from './FaceBounds';
import { surfaceBoxesHold } from '../math/RegionBounds';
import { TOLERANCES } from '../math/KernelTolerances';
import { FLOAT64_EPSILON, TINY } from '../math/tolerances/basis';
import {
    onPolygon, raySegment, segmentCrossesPolygon, straightPolygon, type StraightPolygon,
} from './ExactPolygonCrossing';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

// ─── Public types ────────────────────────────────────────────────────

/**
 * Where a point lies against a closed solid.
 * @internal
 */
export type SolidSide = 'in' | 'out' | 'on';

/**
 * Why a point could not be classified.
 * @internal
 */
export type SolidClassifyRefusal = 'face-unresolved' | 'no-clean-ray' | 'empty-shell';

/**
 * The outcome of {@link classifyPointInSolid}.
 * @internal
 */
export type SolidClassification =
    | {
        kind: 'classified';
        side: SolidSide;
        /** Rays cast before a clean one (0 when the box or the on-test decided). */
        rays: number;
        /** The clean ray's direction, or `null` when no ray was needed. */
        direction: Vector3 | null;
        /** Crossings counted along the clean ray. */
        crossings: number;
    }
    | { kind: 'refused'; reason: SolidClassifyRefusal; message: string };

/** @internal */
export interface ClassifyPointOptions {
    /**
     * The shell's faces. Defaults to every face of the mesh. The faces
     * must bound a closed solid; a host-patch's host is resolved from the
     * whole mesh either way.
     */
    faces?: readonly Face[];
    /** The on band in world units. Defaults to `TOLERANCES.solidClassifyRel` × the shell's diagonal. */
    tol?: number;
    /**
     * A size the default band's scale may not pass (ADR-083 D2, a ceiling):
     * a Boolean passes its smaller operand's, so a 1 mm feature is not
     * read `on` a 10 km slab 0.5 mm away.
     */
    scaleCap?: number;
    /** Directions to try, in order. Defaults to {@link CLASSIFY_DIRECTIONS}. */
    directions?: readonly Vector3[];
}

/**
 * An interior point of a face's trimmed region.
 * @internal
 */
export interface InteriorSample {
    /** On the face's exact surface. */
    point: Vector3;
    /** The point in the face's 2D domain (`space` says which). */
    at: [number, number];
    /** `'plane'`: the flat face's plane frame; `'uv'`: the surface's `(u, v)`. */
    space: 'plane' | 'uv';
    /** World distance from the point to the nearest boundary the search found. */
    clearance: number;
}

/**
 * The outcome of {@link interiorSamplePoint}.
 * @internal
 */
export type InteriorSampleResult =
    | ({ kind: 'sample' } & InteriorSample)
    | { kind: 'refused'; reason: 'face-unresolved' | 'no-interior'; message: string };

// ─── Directions ──────────────────────────────────────────────────────

/**
 * The fixed directions a classification tries, in order: sixteen points
 * of a spherical Fibonacci lattice, turned off every coordinate axis and
 * every face diagonal. Fixed, so a classification never depends on a
 * random draw.
 * @internal
 */
export const CLASSIFY_DIRECTIONS: readonly Vector3[] = (() => {
    const n = 16;
    const golden = Math.PI * (3 - Math.sqrt(5));
    const out: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const z = 1 - (2 * (i + 0.5)) / n;
        const r = Math.sqrt(1 - z * z);
        const th = 0.3141592653589793 + golden * i;
        out.push(new Vector3(r * libm.cos(th), r * libm.sin(th), z).normalize());
    }
    return out;
})();

// ─── Shared reading ──────────────────────────────────────────────────

interface ReadFace {
    face: Face;
    /** The model's bounds, read once. */
    bounds: Box3;
    /**
     * The face's model: the one read first, except a keyed face's in a
     * shell held for many points, read again once the cache's budget has
     * dropped it, so the budget bounds the subdivision tree the rays grow
     * on it (held for every point of a carve's piece classification, the
     * trees on ABC 00060833's patches filled 7 GB).
     */
    model: () => FaceModel;
    /**
     * The model for the on test, which reads the surface and the region
     * and never the subdivision tree: `model` while the cache holds it,
     * then one of the shell's own, kept. Read again through the cache, a
     * shell whose keys alone pass the budget (a threaded part's: ABC 0007
     * 00071608) dropped and rebuilt a face for nearly every point.
     */
    onModel: () => FaceModel;
    /** The face's vertices (outer and inner loops). */
    vertices: Vector3[];
    /**
     * The widest tube about the face's boundary: the largest trim
     * tolerance of its half-edges (an imported trimmed face's, ADR-041
     * 2026-10-20), `0` for any other face. The tests near the boundary
     * widen by it; it never grows.
     */
    edgeTol: number;
    /**
     * A flat face whose every edge is a straight line between stored
     * vertices: its loops' corners, crossed by a ray through exact sign
     * predicates ({@link segmentCrossesPolygon}). `null` for any other face.
     */
    polygon: (StraightPolygon & { flatness: number }) | null;
}

/** The face as a polygon, when it is one within the band `tol`. */
function polygonAt(rf: ReadFace, tol: number): StraightPolygon | null {
    return rf.polygon && rf.polygon.flatness <= tol ? rf.polygon : null;
}

/**
 * Relative rounding margin of the box tests: a slab test's rounding, in
 * world units, is a few units in the last place of the largest coordinate
 * it reads, and a box widened by this many of them never drops a face the
 * ray meets.
 */
const BOX_ROUNDING_REL = 64 * FLOAT64_EPSILON;

function emptyBox(): Box3 {
    return { lo: [Infinity, Infinity, Infinity], hi: [-Infinity, -Infinity, -Infinity] };
}

function growBox(b: Box3, c: Box3): void {
    for (let k = 0; k < 3; k++) {
        b.lo[k] = Math.min(b.lo[k], c.lo[k]);
        b.hi[k] = Math.max(b.hi[k], c.hi[k]);
    }
}

function inBox(b: Box3, p: Vector3, pad: number): boolean {
    return p.x >= b.lo[0] - pad && p.x <= b.hi[0] + pad
        && p.y >= b.lo[1] - pad && p.y <= b.hi[1] + pad
        && p.z >= b.lo[2] - pad && p.z <= b.hi[2] + pad;
}

/**
 * Does the ray `o + t·d` (`t ≥ 0`) meet the box padded by `pad`? (Slab
 * test.) A cull, never a decision: the pad is widened by the test's own
 * rounding ({@link BOX_ROUNDING_REL} of the largest coordinate read), so a
 * box the ray meets is never reported missed, however far from the origin.
 * @internal
 */
export function rayHitsBox(b: Box3, o: Vector3, d: Vector3, pad: number): boolean {
    let t0 = 0, t1 = Infinity;
    const os = [o.x, o.y, o.z], ds = [d.x, d.y, d.z];
    const reach = Math.max(
        Math.abs(o.x), Math.abs(o.y), Math.abs(o.z),
        Math.abs(b.lo[0]), Math.abs(b.lo[1]), Math.abs(b.lo[2]), Math.abs(b.hi[0]), Math.abs(b.hi[1]), Math.abs(b.hi[2]),
    );
    const wide = pad + BOX_ROUNDING_REL * reach;
    for (let k = 0; k < 3; k++) {
        const lo = b.lo[k] - wide, hi = b.hi[k] + wide;
        if (ds[k] === 0) {
            if (os[k] < lo || os[k] > hi) return false;
            continue;
        }
        let a = (lo - os[k]) / ds[k], c = (hi - os[k]) / ds[k];
        if (a > c) [a, c] = [c, a];
        t0 = Math.max(t0, a);
        t1 = Math.min(t1, c);
        if (t0 > t1) return false;
    }
    return true;
}

function readFace(face: Face, model: FaceModel, again: { model: () => FaceModel; onModel: () => FaceModel } | null = null): ReadFace {
    const vertices: Vector3[] = [];
    const loops: Vector3[][] = [];
    let edgeTol = 0;
    let straight = true;
    for (const start of [face.outerLoop, ...face.innerLoops]) {
        const loop: Vector3[] = [];
        let h = start;
        let closed = false;
        for (let i = 0; h && i < MAX_BOUNDARY_WALK_STEPS; i++) {
            vertices.push(h.vertex.position);
            loop.push(h.vertex.position);
            if (h.paramTrim) edgeTol = Math.max(edgeTol, h.paramTrim.tolerance);
            if (h.curve.type !== 'line' || h.paramTrim) straight = false;
            h = h.next;
            if (h === start) { closed = true; break; }
        }
        if (!closed || loop.length < 3) straight = false;
        loops.push(loop);
    }
    const polygon = straight && loops.length > 0 ? straightPolygon(loops) : null;
    return { face, bounds: model.bounds, ...(again ?? { model: () => model, onModel: () => model }), vertices, edgeTol, polygon };
}


function readModel(face: Face, opts: IntersectCurveFaceOptions, keepUncached = false, read?: { keyed: boolean }): FaceModel | string {
    try {
        return cachedFaceModel(face, opts, faceModel, keepUncached, read);
    } catch (e) {
        return e instanceof Error ? e.message : String(e);
    }
}

/**
 * Every face of a shell read once, with its bounds. Held for many points
 * (`keepUncached`), a keyed face's model is read again once the cache has
 * dropped it (see {@link ReadFace}). The message of the first face that
 * cannot be read, else the faces.
 */
function readShell(faces: readonly Face[], iopts: IntersectCurveFaceOptions, keepUncached: boolean): ReadFace[] | string {
    const read: ReadFace[] = [];
    for (const face of faces) {
        const how = { keyed: false };
        const model = readModel(face, iopts, keepUncached, how);
        if (typeof model === 'string') return `Face ${face.id}: ${model}`;
        let now = model, own: FaceModel | null = null;
        const read1 = (m: FaceModel | string): FaceModel => {
            if (typeof m === 'string') throw new Error(`Face ${face.id}: ${m}`);
            return m;
        };
        const again = keepUncached && how.keyed ? {
            model: () => (stillCachedFaceModel(face, now) ? now : (now = read1(readModel(face, iopts)))),
            onModel: () => own ?? (stillCachedFaceModel(face, now) ? now : (own = read1(regionFaceModel(face, iopts, faceModel)))),
        } : null;
        read.push(readFace(face, model, again));
    }
    return read;
}

/** The 2D domain point of a 3D point on the face's surface (`uv` when the solver gave it). */
function domainPoint(m: FaceModel, p: Vector3, uv: [number, number] | null): [number, number] {
    if (m.space === 'plane') return toFrame(m.plane!, p);
    if (uv) return uv;
    const pr = projectToSurface(m.surf!, p, undefined);
    return [pr.u, pr.v];
}

/**
 * The 2D steps that move a world distance of about 1 along the domain's
 * two directions at `w`, or `null` where the surface is singular there
 * (a pole: a rail that is a point).
 */
function unitSteps(m: FaceModel, w: [number, number]): [number, number] | null {
    if (m.space === 'plane') return [1, 1];
    const { su, sv } = m.surf!.partials(w[0], w[1]);
    const lu = su.length(), lv = sv.length();
    const floor = TOLERANCES.solidClassifyRel * m.surf!.scale;
    if (!(lu > floor) || !(lv > floor)) return null;
    return [1 / lu, 1 / lv];
}

/** The eight probe directions of a neighborhood test. */
const RING: readonly [number, number][] = [
    [1, 0], [Math.SQRT1_2, Math.SQRT1_2], [0, 1], [-Math.SQRT1_2, Math.SQRT1_2],
    [-1, 0], [-Math.SQRT1_2, -Math.SQRT1_2], [0, -1], [Math.SQRT1_2, -Math.SQRT1_2],
];

/**
 * Is the domain point `w` within a world distance `r` of the face's trim
 * boundary? `true` when the region's containment differs anywhere on the
 * ring of radius `r` (and at half that) from its value at `w`, or the
 * surface is singular at `w`.
 */
function nearTrimBoundary(m: FaceModel, w: [number, number], r: number): boolean {
    const st = unitSteps(m, w);
    if (!st) return true;
    const here = regionContains(m.region, w[0], w[1]);
    for (const f of [1, 0.5]) {
        for (const [cx, cy] of RING) {
            if (regionContains(m.region, w[0] + cx * st[0] * r * f, w[1] + cy * st[1] * r * f) !== here) return true;
        }
    }
    return false;
}

/** One point's feet on the surfaces its on test projected it onto. */
type Feet = Map<SurfaceEval, { u: number; v: number; dist: number }>;

/** Is `p` within `r` of one of the face's vertices? */
function nearVertex(rf: ReadFace, p: Vector3, r: number): boolean {
    const r2 = r * r;
    return rf.vertices.some((v) => v.distanceToSquared(p) <= r2);
}

/**
 * Is `p` on the face: within `tol` of its surface and inside its trim, or
 * within `tol` of its boundary (`tol` plus the face's `edgeTol` there)?
 */
function onFace(rf: ReadFace, p: Vector3, tol: number, feet?: Feet): boolean {
    const tube = tol + rf.edgeTol;
    if (!inBox(rf.bounds, p, tube)) return false;
    if (nearVertex(rf, p, tube)) return true;
    const poly = polygonAt(rf, tol);
    if (poly) return onPolygon(poly, p, tol);
    const m = rf.onModel();
    let w: [number, number], d: number;
    if (m.space === 'plane') {
        const pl = m.plane!;
        d = Math.abs(pl.n.dot(p) - pl.d);
        if (d > tube) return false;
        w = toFrame(pl, p);
    } else {
        // The pieces an imprint cut from one patch carry its whole surface: `p` projected once (`feet`).
        const key = m.gridSurf ?? m.surf!;
        if (m.gridSurf && !surfaceBoxesHold(m.gridSurf, p, tube)) return false;
        let pr = feet?.get(key);
        if (!pr) { pr = projectToSurface(m.surf!, p, undefined); feet?.set(key, pr); }
        d = pr.dist;
        if (!(d <= tube)) return false;
        w = [pr.u, pr.v];
    }
    return (d <= tol && regionContains(m.region, w[0], w[1])) || nearTrimBoundary(m, w, tube);
}

/** One ray against the shell: the crossing count, or `null` when the ray is degenerate. */
function castRay(
    read: readonly ReadFace[], origin: Vector3, dir: Vector3, tol: number, faces: ReadonlyMap<string, Face>,
    seg: { far: Vector3; off: Vector3 },
): number | null {
    let count = 0;
    // The pieces an imprint cut from one patch carry the whole patch: its surface is solved once per ray.
    const memo: CurveSolveMemo = new Map();
    for (const rf of read) {
        if (!rayHitsBox(rf.bounds, origin, dir, tol)) continue;
        const poly = polygonAt(rf, tol);
        if (poly) {
            // Exact: the line's side of each edge is an `orient3d` sign, the
            // same for both faces at a shared edge (ExactPolygonCrossing.ts).
            const c = segmentCrossesPolygon(origin, seg.far, seg.off, poly, tol);
            if (c === 'degenerate') return null;
            if (c === 'cross') count++;
            continue;
        }
        const m = rf.model();
        const res = intersectCurveFace({ type: 'ray', origin, direction: dir }, rf.face, { faces }, m, memo);
        if (res.kind === 'refused') return null;
        if (!res.certified) return null;
        if (res.overlaps.length > 0) return null;
        for (const p of res.points) {
            const w = domainPoint(m, p.point, m.space === 'uv' ? [p.u, p.v] : null);
            const tube = tol + rf.edgeTol;
            const near = nearVertex(rf, p.point, tube) || nearTrimBoundary(m, w, tube);
            // A meeting with the surface's continuation, well away from the
            // face's trim, cannot change the parity, tangential or not.
            if (!p.inside && !near) continue;
            // A grazing touch, a crossing at the point itself, or one on
            // an edge or a vertex: the parity is not to be trusted.
            if (near || p.tangent || p.t <= tol) return null;
            count++;
        }
    }
    return count;
}

function facesOf(mesh: HalfEdgeMesh, opts: { faces?: readonly Face[] }): readonly Face[] {
    return opts.faces ?? [...mesh.faces.values()];
}

// ─── Point in solid ──────────────────────────────────────────────────

/**
 * Where `point` lies against the closed solid bounded by `opts.faces` (by
 * default every face of `mesh`): `'in'`, `'out'`, or `'on'` within `tol`.
 * See the module doc for the ray-parity test, its degenerate rays and its
 * refusals. Never throws.
 * @internal
 */
export function classifyPointInSolid(
    mesh: HalfEdgeMesh,
    point: Vector3,
    opts: ClassifyPointOptions = {},
): SolidClassification {
    return shellClassifier(mesh, opts)(point);
}

/**
 * {@link classifyPointInSolid} for many points against one shell that
 * stands still while the classifier is held: each face is read once, and
 * a face too large to key (`FaceModelCache`'s `keepUncached`: a flat face
 * bounded by hundreds of `patch-intersection` edges) keeps its loop
 * pieces' points and crossings across the points, which it would
 * otherwise re-solve for each ray of each point (ABC 00069438's carve
 * classified its pieces against such a face for most of an hour). The
 * same answers as {@link classifyPointInSolid}, point by point. Never
 * throws.
 * @internal
 */
export function shellClassifier(
    mesh: HalfEdgeMesh,
    opts: ClassifyPointOptions = {},
    keepUncached = false,
): (point: Vector3) => SolidClassification {
    const faces = facesOf(mesh, opts);
    if (faces.length === 0) return () => ({ kind: 'refused', reason: 'empty-shell', message: /* internal */ 'The shell has no faces.' });
    const read = readShell(faces, { faces: mesh.faces }, keepUncached);
    if (typeof read === 'string') return () => ({ kind: 'refused', reason: 'face-unresolved', message: read });
    const box = emptyBox();
    for (const rf of read) growBox(box, rf.bounds);
    const tol = opts.tol ?? TOLERANCES.solidClassifyRel * Math.max(Math.min(boxDiag(box), opts.scaleCap ?? Infinity), TINY);
    const dirs = opts.directions ?? CLASSIFY_DIRECTIONS;

    return (point) => {
        if (!inBox(box, point, tol)) return { kind: 'classified', side: 'out', rays: 0, direction: null, crossings: 0 };
        try {
            const feet: Feet = new Map();
            if (read.some((rf) => onFace(rf, point, tol, feet))) {
                return { kind: 'classified', side: 'on', rays: 0, direction: null, crossings: 0 };
            }
            for (let i = 0; i < dirs.length; i++) {
                const dir = dirs[i].clone().normalize();
                const n = castRay(read, point, dir, tol, mesh.faces, raySegment(point, dir, box));
                if (n === null) continue;
                return { kind: 'classified', side: n % 2 === 1 ? 'in' : 'out', rays: i + 1, direction: dir, crossings: n };
            }
        } catch (e) {
            return { kind: 'refused', reason: 'face-unresolved', message: e instanceof Error ? e.message : String(e) };
        }
        return { kind: 'refused', reason: 'no-clean-ray', message: /* internal */ `Every one of the ${dirs.length} directions grazed the shell.` };
    };
}

/**
 * The on test of {@link classifyPointInSolid} on its own, read once for
 * many points: is a point within `tol` of the shell's boundary (a face's
 * surface, inside its trim or within `tol` of it)? ADR-118's imprint of
 * two solids asks it of every edge of one operand against the other.
 * A message when a face cannot be read. Never throws.
 * @internal
 */
export function shellBoundaryTest(
    mesh: HalfEdgeMesh,
    opts: { faces?: readonly Face[]; tol?: number } = {},
    keepUncached = false,
): { tol: number; on: (p: Vector3, slack?: number, feet?: Map<object, unknown>) => boolean } | string {
    const faces = facesOf(mesh, opts);
    const read = readShell(faces, { faces: mesh.faces }, keepUncached);
    if (typeof read === 'string') return read;
    const box = emptyBox();
    for (const rf of read) growBox(box, rf.bounds);
    const tol = opts.tol ?? TOLERANCES.solidClassifyRel * Math.max(boxDiag(box), TINY);
    // Only the faces whose box (padded as `onFace` pads it) holds the point:
    // the others answer `false` there before anything else.
    const near = boxGrid(read.map((rf) => rf.bounds), (i) => tol + read[i].edgeTol);
    return {
        tol,
        on: (p, slack = 0, held) => {
            const t = tol + slack;
            if (!inBox(box, p, t)) return false;
            try {
                // `held`: the caller's feet of `p`, kept across tests of one point at several tolerances.
                const feet = (held ?? new Map()) as Feet;
                // The slack (an edge's own tolerance, ADR-126) is lent to
                // flat faces only: a curved wall's tube is its own.
                return near(p).some((i) => onFace(read[i], p, read[i].face.surface.kind === 'planar' ? t : tol, feet));
            } catch {
                return false;
            }
        },
    };
}

// ─── Interior sample point ───────────────────────────────────────────

/** Grid resolution of the coarse search, and of each refinement. */
const SAMPLE_GRID = 16;
/** How many times finer than {@link SAMPLE_GRID} the grid may go, doubling, while none of its points is inside the face. */
const SAMPLE_GRID_FINER_MAX = 8;
const REFINE_GRID = 6;
const REFINE_ROUNDS = 4;
/** Probe directions of a clearance estimate. */
const CLEARANCE_FAN = 16;
/** Marching steps (to the search radius) and bisections of each probe. */
const CLEARANCE_STEPS = 24;
const CLEARANCE_BISECT = 24;

/** The 2D box the search covers. */
function searchBox(m: FaceModel): { x0: number; x1: number; y0: number; y1: number } | null {
    const outer = m.region.outer;
    if (outer && outer.kind === 'path') return loopBox(outer);
    return m.region.domain;
}

function loopBox(loop: Extract<Loop2, { kind: 'path' }>): { x0: number; x1: number; y0: number; y1: number } {
    let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
    for (const p of loop.pieces) {
        const n = p.kind === 'seg' ? 1 : 16;
        for (let i = 0; i <= n; i++) {
            const q: P2 = piecePoint(p, i / n);
            x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]);
            y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
        }
    }
    return { x0, x1, y0, y1 };
}

/**
 * The world distance from the inside point `w` to the nearest change of
 * containment along a fan of directions, up to `reach` (stops early once
 * it is below `floor`, the best clearance found so far).
 */
function clearanceAt(
    m: FaceModel, contains: (x: number, y: number) => boolean, w: [number, number], reach: number, floor: number,
): number {
    const st = unitSteps(m, w);
    if (!st) return 0;
    let best = reach;
    for (let k = 0; k < CLEARANCE_FAN; k++) {
        const th = (2 * Math.PI * (k + 0.5)) / CLEARANCE_FAN;
        const dx = libm.cos(th) * st[0], dy = libm.sin(th) * st[1];
        const inside = (s: number) => contains(w[0] + dx * s, w[1] + dy * s);
        let lo = 0, hi = -1;
        for (let i = 1; i <= CLEARANCE_STEPS; i++) {
            const s = (best * i) / CLEARANCE_STEPS;
            if (!inside(s)) { hi = s; break; }
            lo = s;
        }
        if (hi < 0) continue;
        for (let i = 0; i < CLEARANCE_BISECT; i++) {
            const mid = (lo + hi) / 2;
            if (inside(mid)) lo = mid; else hi = mid;
        }
        best = Math.min(best, lo);
        if (best <= floor) return best;
    }
    return best;
}

/**
 * The trim boundary as {@link boundaryClearance} reads it: every loop
 * piece as a segment or an arc of the domain (a `bez` piece as chords
 * through it, each with its own sag), and the domain's edges. `null`
 * when a loop is a `disc` (a containment test with no pieces to
 * measure): the search marches instead ({@link clearanceAt}).
 */
interface BoundaryDistance {
    /**
     * Segments, five numbers each: `ax, ay, bx, by, sag`, the sag being
     * how far the chord's piece strays from it (in the domain's units;
     * `0` for a straight piece).
     */
    segs: Float64Array;
    arcs: Array<Extract<Piece2, { kind: 'arc' }>>;
    domain: Region['domain'];
    period: number | null;
}

/** Chords per `bez` piece before halving. */
const BEZ_CHORDS = 16;

/**
 * The trim boundary of `region` as the interior-sample search measures
 * distances to it (exported for its tests).
 * @internal
 */
export function trimBoundary(region: Region): { clearance: (x: number, y: number) => number } | null {
    const b = boundaryOf(region);
    if (!b) return null;
    const m = { space: 'plane' } as FaceModel;
    return { clearance: (x, y) => boundaryClearance(m, b, [x, y], Infinity, -Infinity) };
}

function boundaryOf(region: Region, bezChords = BEZ_CHORDS): BoundaryDistance | null {
    const segs: number[] = [];
    const arcs: Array<Extract<Piece2, { kind: 'arc' }>> = [];
    for (const l of [region.outer, ...region.holes]) {
        if (!l) continue;
        if (l.kind === 'disc') return null;
        for (const p of l.pieces) {
            if (p.kind === 'seg') { segs.push(p.a[0], p.a[1], p.b[0], p.b[1], 0); continue; }
            if (p.kind === 'arc') { arcs.push(p); continue; }
            // A curved piece read by evaluation: chords, halved while a
            // chord's middle strays from the piece by more than a quarter
            // of its length (the search region's rule for `fn` pieces),
            // each with its own sag. One still straying after `JUMP_DEPTH`
            // halvings spans a jump of the piece itself (NIST FTC 06 rd: a
            // trimmed patch's side at a pole): its chord stands for the
            // jump with no sag, as in the search region, since the point
            // found is checked against the face's own region anyway. A
            // sag read once for the whole boundary let one such jump push
            // every candidate's clearance below zero.
            const chord = (s0: number, s1: number, a: P2, b: P2, depth: number): void => {
                const m = piecePoint(p, 0.5 * (s0 + s1));
                const dev = hypot2(m[0] - 0.5 * (a[0] + b[0]), m[1] - 0.5 * (a[1] + b[1]));
                if (!(dev <= 0.25 * hypot2(b[0] - a[0], b[1] - a[1]))) {
                    if (depth < JUMP_DEPTH) {
                        chord(s0, 0.5 * (s0 + s1), a, m, depth + 1);
                        chord(0.5 * (s0 + s1), s1, m, b, depth + 1);
                        return;
                    }
                    segs.push(a[0], a[1], b[0], b[1], 0);
                    return;
                }
                segs.push(a[0], a[1], b[0], b[1], dev);
            };
            let prev: P2 = p.a;
            for (let i = 1; i <= bezChords; i++) {
                const q: P2 = i === bezChords ? p.b : piecePoint(p, i / bezChords);
                chord((i - 1) / bezChords, i / bezChords, prev, q, 0);
                prev = q;
            }
        }
    }
    return { segs: Float64Array.from(segs), arcs, domain: region.domain, period: region.period };
}

/** Distance in the domain from `(x, y)` to an arc piece. */
function arcDistance(p: Extract<Piece2, { kind: 'arc' }>, x: number, y: number): number {
    const dx = x - p.c[0], dy = y - p.c[1];
    const rho = hypot2(dx, dy);
    const sweep = Math.abs(p.sweep);
    if (sweep >= 2 * Math.PI) return Math.abs(rho - p.r);
    if (rho > 0) {
        let rel = (libm.atan2(dy, dx) - p.a0) * Math.sign(p.sweep);
        rel -= 2 * Math.PI * Math.floor(rel / (2 * Math.PI));
        if (rel <= sweep) return Math.abs(rho - p.r);
    }
    return Math.min(hypot2(x - p.a[0], y - p.a[1]), hypot2(x - p.b[0], y - p.b[1]));
}

/**
 * The world distance from the inside point `w` to the trim boundary, up
 * to `reach`: the least distance to any loop piece or domain edge (and to
 * their copies a period over, on a closed band), measured in the surface's
 * metric at `w` as {@link clearanceAt} measures its steps (on a curved
 * face a segment's distance in the scaled domain; an arc's, which a scale
 * that differs along the two directions turns into an ellipse, by the
 * smaller scale, so never more than the scaled distance). The chords'
 * sag is taken off, unless `sag` is false (the clearance the chords
 * would leave were they the pieces). Stops early once it is below
 * `floor`. Closed form per piece: no containment queries.
 */
function boundaryClearance(
    m: FaceModel, b: BoundaryDistance, w: [number, number], reach: number, floor: number, sag = true,
): number {
    const st = unitSteps(m, w);
    if (!st) return 0;
    const sx = 1 / st[0], sy = 1 / st[1];
    const sMin = Math.min(sx, sy);
    let best = reach;
    const d = b.domain;
    if (d) {
        best = Math.min(best, (w[1] - d.y0) * sy, (d.y1 - w[1]) * sy);
        if (b.period === null) best = Math.min(best, (w[0] - d.x0) * sx, (d.x1 - w[0]) * sx);
    }
    const sMax = Math.max(sx, sy);
    const segs = b.segs;
    const shifts = b.period === null ? [0] : [0, -b.period, b.period];
    for (const shift of shifts) {
        const x = w[0] + shift, y = w[1];
        for (let i = 0; i < segs.length; i += 5) {
            const ux = (segs[i + 2] - segs[i]) * sx, uy = (segs[i + 3] - segs[i + 1]) * sy;
            const px = (x - segs[i]) * sx, py = (y - segs[i + 1]) * sy;
            const uu = ux * ux + uy * uy;
            const t = uu > 0 ? Math.min(1, Math.max(0, (px * ux + py * uy) / uu)) : 0;
            const dist = hypot2(px - t * ux, py - t * uy) - (sag ? segs[i + 4] * sMax : 0);
            if (dist < best) {
                best = dist;
                if (best <= floor) return best;
            }
        }
        for (const a of b.arcs) {
            const dist = arcDistance(a, x, y) * sMin;
            if (dist < best) {
                best = dist;
                if (best <= floor) return best;
            }
        }
    }
    return best;
}

/** Chords per sampled (`fn`) loop piece in the search's stand-in region. */
const SEARCH_CHORDS = 48;
/**
 * Times the chords are multiplied, and how often, where their sag alone
 * leaves the face no clearance: a sliver narrower than the chords' sag
 * (a push's cutter wall beside a notch's, the wall's strip between them
 * 7.5e-3 across under chords sagging 4.7e-3). The boundary's chords through
 * `bez` pieces ({@link BEZ_CHORDS}) are multiplied with them: ABC 0007
 * 00070148's fillet patch, a strip some 9e-4 across in its domain, is
 * left no clearance by its Bézier sides' 16 chords a piece, and is
 * found a point 5e-6 clear of them at 64.
 */
const SEARCH_CHORDS_FINER = 8;
const SEARCH_CHORDS_ROUNDS = 2;
/** Halvings of a chord that strays from its piece before it is read as a jump. */
const JUMP_DEPTH = 16;

/**
 * The region the search runs on: the face's own, with each sampled loop
 * piece (a `patch-intersection` or `surface-intersection` edge, whose
 * every containment query samples and bisects it) replaced by a chain of
 * chords through its points. Reading such a piece costs a chart
 * evaluation per sample, and the search asks hundreds of thousands of
 * containment queries; the chords are read in closed form. `sag` is the
 * largest gap seen between a piece and its chords (at the chords'
 * middles), in the domain's units: the clearance found is cut by it, and
 * the point found is checked against the face's own region.
 */
function searchRegion(region: Region, chords: number): { region: Region; sag: number } {
    let sag = 0;
    const loop = (l: Loop2): Loop2 => {
        if (l.kind !== 'path' || !l.pieces.some((p) => p.kind === 'fn')) return l;
        const pieces: Piece2[] = [];
        for (const p of l.pieces) {
            if (p.kind !== 'fn') { pieces.push(p); continue; }
            // A chord whose middle strays from the curve by more than a
            // quarter of its length is halved; one still straying after
            // `JUMP_DEPTH` halvings spans a jump of the piece itself (a
            // pole, where its `(u, v)` is not defined), which the piece's
            // own reading crosses the same way, so it adds no sag.
            const chord = (s0: number, s1: number, a: P2, b: P2, depth: number): void => {
                const m = p.at(0.5 * (s0 + s1));
                const dev = hypot2(m[0] - 0.5 * (a[0] + b[0]), m[1] - 0.5 * (a[1] + b[1]));
                if (dev > 0.25 * hypot2(b[0] - a[0], b[1] - a[1])) {
                    if (depth < JUMP_DEPTH) {
                        chord(s0, 0.5 * (s0 + s1), a, m, depth + 1);
                        chord(0.5 * (s0 + s1), s1, m, b, depth + 1);
                        return;
                    }
                } else sag = Math.max(sag, dev);
                pieces.push({ kind: 'seg', a, b });
            };
            let prev: P2 = p.a;
            for (let i = 1; i <= chords; i++) {
                const q: P2 = i === chords ? p.b : p.at(i / chords);
                chord((i - 1) / chords, i / chords, prev, q, 0);
                prev = q;
            }
        }
        return { kind: 'path', pieces };
    };
    const outer = region.outer ? loop(region.outer) : null;
    const holes = region.holes.map(loop);
    return { region: { ...region, outer, holes }, sag };
}

/** A 2D domain point on the face's surface. */
function surfacePoint(m: FaceModel, w: [number, number]): Vector3 {
    if (m.space === 'plane') {
        const f = m.plane!;
        return f.origin.clone().addScaledVector(f.e1, w[0]).addScaledVector(f.e2, w[1]);
    }
    return m.surf!.point(w[0], w[1]);
}

/**
 * A point strictly inside `face`'s trimmed region, on its exact surface,
 * as far from its boundary and its holes as the search finds (see the
 * module doc). `faces` resolves a `host-patch`'s host. Refuses
 * `face-unresolved` when the face cannot be read, `no-interior` when no
 * candidate is further than `minClearance` (default
 * `TOLERANCES.solidClassifyRel` × the face's extent) from the boundary.
 * Never throws.
 * @internal
 */
export function interiorSamplePoint(
    face: Face,
    opts: { faces?: ReadonlyMap<string, Face>; minClearance?: number } = {},
): InteriorSampleResult {
    const m = readModel(face, { faces: opts.faces });
    if (typeof m === 'string') return { kind: 'refused', reason: 'face-unresolved', message: m };
    const box = searchBox(m);
    if (!box || !(box.x1 > box.x0) || !(box.y1 > box.y0)) {
        return { kind: 'refused', reason: 'face-unresolved', message: /* internal */ 'The face region has no extent.' };
    }
    const extent = boxDiag(m.bounds);
    const minClearance = opts.minClearance ?? TOLERANCES.solidClassifyRel * extent;
    try {
        // Over the chords, then finer chords where their sag alone left no clearance.
        const attempt = (search: { region: Region; sag: number }, bezChords: number): { w: [number, number]; c: number; raw: number } | null => {
            // Read once: every candidate's clearance asks hundreds of
            // containment queries of the one region (ADR-118 slice 5).
            const contains = preparedRegionContains(search.region);
            // The boundary's distance in closed form where every loop has
            // pieces to measure; marching along a fan of containment queries
            // only where a loop is a bare containment test.
            const bound = boundaryOf(search.region, bezChords);
            let best: { w: [number, number]; c: number } | null = null;
            const tryAt = (w: [number, number]) => {
                if (!contains(w[0], w[1])) return;
                const floor = best ? best.c : 0;
                const c = bound
                    ? boundaryClearance(m, bound, w, extent, floor)
                    : clearanceAt(m, contains, w, extent, floor);
                if (!best || c > best.c) best = { w, c };
            };
            // A grid over the box; a finer one where none of its points fell
            // inside a face narrower than its cells (ABC 00063514: an X of
            // four arms 1e-3 across in a box 4.6e-2 wide, at 16 cells a side).
            let grid = SAMPLE_GRID;
            for (let n = SAMPLE_GRID; !best && n <= SAMPLE_GRID * SAMPLE_GRID_FINER_MAX; n *= 2) {
                grid = n;
                for (let i = 0; i < n; i++) {
                    for (let j = 0; j < n; j++) {
                        tryAt([
                            box.x0 + ((box.x1 - box.x0) * (i + 0.5)) / n,
                            box.y0 + ((box.y1 - box.y0) * (j + 0.5)) / n,
                        ]);
                    }
                }
            }
            // A strip narrower than the finest grid's cells: between points of its loops (`ThinStripCandidates.ts`).
            if (!best || !((best as { c: number }).c > minClearance)) for (const w of thinStripCandidates(search.region)) tryAt([w[0], w[1]]);
            // Refine around the best: a finer grid over the cell it sits in.
            let hx = (box.x1 - box.x0) / grid, hy = (box.y1 - box.y0) / grid;
            for (let r = 0; r < REFINE_ROUNDS && best; r++) {
                const c0 = (best as { w: [number, number] }).w;
                for (let i = 0; i <= REFINE_GRID; i++) {
                    for (let j = 0; j <= REFINE_GRID; j++) {
                        tryAt([c0[0] + hx * (i / REFINE_GRID - 0.5), c0[1] + hy * (j / REFINE_GRID - 0.5)]);
                    }
                }
                hx /= REFINE_GRID / 2;
                hy /= REFINE_GRID / 2;
            }
            // `raw`: the clearance with no chord's sag taken off, at the
            // point found: above the floor, finer chords may find it.
            const b0 = best as { w: [number, number]; c: number } | null;
            let found = b0 ? { ...b0, raw: bound ? boundaryClearance(m, bound, b0.w, extent, -Infinity, false) : b0.c } : null;
            if (found && search.region !== m.region) {
                // The chords stand in for the curves: the clearance is cut by
                // their sag (in world units through the partials), and the
                // point must be inside the face's own region.
                const st = unitSteps(m, found.w);
                const worldSag = st ? search.sag / Math.min(st[0], st[1]) : Infinity;
                found = regionContains(m.region, found.w[0], found.w[1]) ? { ...found, c: found.c - worldSag } : null;
            }
            return found;
        };
        let chords = SEARCH_CHORDS, bezChords = BEZ_CHORDS;
        let found = attempt(searchRegion(m.region, chords), bezChords);
        for (let r = 0; r < SEARCH_CHORDS_ROUNDS && found && !(found.c > minClearance) && found.raw > minClearance; r++) {
            chords *= SEARCH_CHORDS_FINER;
            bezChords *= SEARCH_CHORDS_FINER;
            found = attempt(searchRegion(m.region, chords), bezChords);
        }
        if (!found || !(found.c > minClearance)) {
            return { kind: 'refused', reason: 'no-interior', message: /* internal */ 'No point of the face is clear of its boundary.' };
        }
        return { kind: 'sample', point: surfacePoint(m, found.w), at: found.w, space: m.space, clearance: found.c };
    } catch (e) {
        return { kind: 'refused', reason: 'face-unresolved', message: e instanceof Error ? e.message : String(e) };
    }
}
