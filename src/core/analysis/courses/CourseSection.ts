/**
 * Course fitting, slice 1 (plan 113 §2.1): a course's
 * section edge.
 *
 * A skin region (imported freeform faces) is cut by a section plane; the
 * records of each face (`intersectPlaneFace`) are read into polylines of
 * skin points, each point carrying its face and `(u, v)`, and the
 * polylines of neighboring faces are joined end to end. Each joined
 * section is then fitted with a chain of cubic Béziers that lie in the
 * section plane: a Hermite cubic between two section points, with the
 * section's own tangents there (the plane's normal crossed with the
 * skin's), split until every sample of every piece is within `tol` of the
 * skin, measured by projecting it onto the skin.
 *
 * The fitted chain is EXACT as the course's edge: it is the rail the
 * course's pieces are built on. Its distance from the skin is part of the
 * course's measured deviation.
 *
 * Pure geometry on the mesh's faces: nothing is added to the mesh.
 * @internal
 */
import { Vector3 } from '../../math/linear';
import type { BezierCurve } from '../../half-edge/EdgeCurve';
import type { Face, HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { frontNormalNear } from '../../half-edge/RadialAngles';
import { faceModel } from '../../math/CurveSurfaceIntersection';
import type { SurfaceEval } from '../../math/CurveSurfaceSolve';
import { cachedFaceModel } from '../../math/FaceModelCache';
import { intersectPlaneFace } from '../../math/PlaneFaceIntersection';
import { projectToSurface } from '../../math/SurfaceProjection';
import { refineProjection } from '../../math/SurfaceProjectionRefine';
import { pointOnBezier } from '../../math/BezierMath';
import {
    PARAM_BORDER_REL,
    SECTION_FIT_SAMPLES,
    SECTION_JOIN_REL,
    SECTION_MAX_PIECES,
    SECTION_RECORD_SAMPLES,
} from '../../math/tolerances/courses';
import type { WritableRecord } from '../../math/Writable';

// ─── The skin ───────────────────────────────────────────────────────

/**
 * One face of a skin region, read once.
 * @internal
 */
export interface SkinFace {
    face: Face;
    surf: SurfaceEval;
    /** `+1` when `S_u × S_v` is the face's front, `−1` when it is the back. */
    sign: 1 | -1;
}

/**
 * A skin region: its faces and a length scale (the largest face's).
 * @internal
 */
export interface Skin {
    faces: SkinFace[];
    scale: number;
}

/**
 * A point of the skin, with the face it lies on and its `(u, v)` there.
 * @internal
 */
export interface SkinPoint {
    p: Vector3;
    face: SkinFace;
    u: number;
    v: number;
}

/**
 * Read `faces` as a skin: each must have a surface reading (`faceModel`'s
 * `surf`). A flat face is read too (its ruled or planar evaluator), so a
 * region may hold flat stretches. A string says why a face cannot be read.
 * @internal
 */
export function readSkin(mesh: HalfEdgeMesh, faces: readonly Face[]): Skin | string {
    const out: SkinFace[] = [];
    let scale = 0;
    for (const face of faces) {
        const m = cachedFaceModel(face, { faces: mesh.faces }, faceModel);
        if (typeof m === 'string') return `A face of the skin cannot be read: ${m}`;
        if (!m.surf) return 'A face of the skin is flat with no surface reading; select curved faces.';
        const surf = m.surf;
        const um = (surf.u0 + surf.u1) / 2, vm = (surf.v0 + surf.v1) / 2;
        const { su, sv } = surf.partials(um, vm);
        const n = su.clone().cross(sv);
        const front = frontNormalNear(mesh, face, surf.point(um, vm));
        const sign: 1 | -1 = front && n.dot(front) < 0 ? -1 : 1;
        out.push({ face, surf, sign });
        scale = Math.max(scale, surf.scale);
    }
    if (out.length === 0) return 'No faces selected.';
    return { faces: out, scale };
}

/**
 * The skin's unit front normal at a point of it.
 * @internal
 */
export function skinNormal(sp: SkinPoint): Vector3 {
    const { su, sv } = sp.face.surf.partials(sp.u, sp.v);
    return su.cross(sv).normalize().multiplyScalar(sp.face.sign);
}

/**
 * The nearest point of the skin to `p`, searched from `seed` (its face
 * first, then the others when the seed's projection lands off it by more
 * than the join band). Distance is to the face's whole surface; a point
 * beyond a trimmed face's trim reads the surface's continuation.
 * @internal
 */
export function projectToSkin(skin: Skin, p: Vector3, seed: SkinPoint): SkinPoint & { dist: number } {
    const r = projectToSurface(seed.face.surf, p, { u: seed.u, v: seed.v });
    let best = { p: seed.face.surf.point(r.u, r.v), face: seed.face, u: r.u, v: r.v, dist: r.dist };
    if (r.dist <= SECTION_JOIN_REL * skin.scale || skin.faces.length === 1) return best;
    for (const f of skin.faces) {
        if (f === seed.face) continue;
        const q = projectToSurface(f.surf, p);
        if (q.dist < best.dist) best = { p: f.surf.point(q.u, q.v), face: f, u: q.u, v: q.v, dist: q.dist };
    }
    return best;
}

/**
 * {@link projectToSkin} from a near seed (a neighboring sample's
 * projection): Gauss–Newton on the seed's face alone, falling back to the
 * full search when it lands on that face's domain border with the skin
 * continuing onto another face.
 * @internal
 */
export function projectToSkinNear(skin: Skin, p: Vector3, seed: SkinPoint): SkinPoint & { dist: number } {
    const s = seed.face.surf;
    const r = refineProjection(s, p, seed.u, seed.v);
    const eu = PARAM_BORDER_REL * (s.u1 - s.u0), ev = PARAM_BORDER_REL * (s.v1 - s.v0);
    const onBorder = (!s.closedU && (r.u <= s.u0 + eu || r.u >= s.u1 - eu)) || r.v <= s.v0 + ev || r.v >= s.v1 - ev;
    if (onBorder && skin.faces.length > 1) return projectToSkin(skin, p, seed);
    return { p: s.point(r.u, r.v), face: seed.face, u: r.u, v: r.v, dist: r.dist };
}

// ─── The section, as polylines ──────────────────────────────────────

/**
 * A plane: a point on it and its unit normal.
 * @internal
 */
export interface SectionPlane {
    point: Vector3;
    normal: Vector3;
}

/**
 * One joined section of the skin, in order.
 * @internal
 */
export interface SectionPolyline {
    points: SkinPoint[];
    closed: boolean;
}

/**
 * Where `plane` cuts the skin: one polyline per connected section, the
 * records of neighboring faces joined where their ends meet. Empty when
 * the plane misses the skin; a string when a face refuses the section.
 * @internal
 */
export function sectionPolylines(mesh: HalfEdgeMesh, skin: Skin, plane: SectionPlane): SectionPolyline[] | string {
    const runs: SkinPoint[][] = [];
    for (const sf of skin.faces) {
        const res = intersectPlaneFace({ point: plane.point, normal: plane.normal }, sf.face, { faces: mesh.faces });
        if (res.kind === 'refused') return `The section plane cannot be read on a face of the skin: ${res.message}`;
        for (const rec of res.curves) {
            const run: SkinPoint[] = [];
            for (let i = 0; i <= SECTION_RECORD_SAMPLES; i++) {
                const s = i / SECTION_RECORD_SAMPLES;
                const [u, v] = rec.uv(s);
                run.push({ p: rec.point(s), face: sf, u, v });
            }
            if (rec.closed) run[run.length - 1] = run[0];
            runs.push(run);
        }
    }
    return joinRuns(runs, SECTION_JOIN_REL * skin.scale);
}

/** Join runs whose ends meet (within `tol`) into polylines. */
function joinRuns(runs: SkinPoint[][], tol: number): SectionPolyline[] {
    const open = runs.filter((r) => r.length >= 2);
    const out: SectionPolyline[] = [];
    const meets = (a: SkinPoint, b: SkinPoint) => a.p.distanceTo(b.p) <= tol;
    while (open.length > 0) {
        let chain = open.pop()!;
        if (meets(chain[0], chain[chain.length - 1])) {
            out.push({ points: chain, closed: true });
            continue;
        }
        for (let grew = true; grew; ) {
            grew = false;
            for (let i = 0; i < open.length; i++) {
                const r = open[i];
                const head = chain[0], tail = chain[chain.length - 1];
                let joined: SkinPoint[] | null = null;
                if (meets(tail, r[0])) joined = chain.concat(r.slice(1));
                else if (meets(tail, r[r.length - 1])) joined = chain.concat([...r].reverse().slice(1));
                else if (meets(head, r[r.length - 1])) joined = r.concat(chain.slice(1));
                else if (meets(head, r[0])) joined = [...r].reverse().concat(chain.slice(1));
                if (joined) {
                    chain = joined;
                    open.splice(i, 1);
                    grew = true;
                    break;
                }
            }
        }
        const closed = chain.length > 2 && meets(chain[0], chain[chain.length - 1]);
        if (closed) chain[chain.length - 1] = chain[0];
        out.push({ points: chain, closed });
    }
    return out;
}

// ─── The fit ────────────────────────────────────────────────────────

/**
 * A course's edge: cubic Béziers in order, each piece's end the next
 * one's start exactly, and the skin point at each junction (`nodes[i]` is
 * where piece `i` starts; `nodes.length === pieces.length + 1`).
 * @internal
 */
export interface CourseEdge {
    pieces: BezierCurve[];
    nodes: SkinPoint[];
    closed: boolean;
    /** Largest measured distance from a sample of the edge to the skin. */
    worst: number;
}

/** The section's unit tangent at a skin point: the plane's normal × the skin's, along `toward`. */
function sectionTangent(sp: SkinPoint, planeNormal: Vector3, toward: Vector3): Vector3 {
    const t = planeNormal.clone().cross(skinNormal(sp));
    const len = t.length();
    if (!(len > 0)) return toward.clone().normalize();
    t.divideScalar(len);
    return t.dot(toward) < 0 ? t.negate() : t;
}

/**
 * Fit `poly` with cubic Béziers in the section plane, each within `tol` of
 * the skin. A string when a stretch will not fit (the section turns
 * faster than its samples, or the plane touches the skin there).
 * @internal
 */
export function fitSectionEdge(skin: Skin, poly: SectionPolyline, plane: SectionPlane, tol: number): CourseEdge | string {
    const pts = poly.points;
    if (pts.length < 2) return 'The section is a point.';
    const n = plane.normal.clone().normalize();
    // Cumulative length along the polyline, for each Hermite piece's tangent length.
    const arc: number[] = [0];
    for (let i = 1; i < pts.length; i++) arc.push(arc[i - 1] + pts[i].p.distanceTo(pts[i - 1].p));
    const along = (i: number) => {
        const a = pts[Math.max(0, i - 1)].p, b = pts[Math.min(pts.length - 1, i + 1)].p;
        return b.clone().sub(a);
    };
    const tangents = pts.map((sp, i) => sectionTangent(sp, n, along(i)));

    const pieces: WritableRecord<BezierCurve>[] = [];
    const nodes: SkinPoint[] = [pts[0]];
    let worst = 0;
    const stack: Array<[number, number]> = [[0, pts.length - 1]];
    // Depth-first, left half first, so pieces come out in order.
    while (stack.length > 0) {
        const [i, j] = stack.pop()!;
        const L = (arc[j] - arc[i]) / 3;
        const P0 = pts[i].p.clone(), P3 = pts[j].p.clone();
        const c: WritableRecord<BezierCurve> = {
            type: 'bezier-cubic',
            controls: [P0, P0.clone().addScaledVector(tangents[i], L), P3.clone().addScaledVector(tangents[j], -L), P3],
        };
        const err = pieceError(skin, c, pts, i, j);
        if (err > tol) {
            if (j - i < 2) return `The section turns too fast to fit within ${tol.toPrecision(3)} near (${fmt(pts[i].p)}).`;
            const m = (i + j) >> 1;
            stack.push([m, j], [i, m]);
            continue;
        }
        if (pieces.length >= SECTION_MAX_PIECES) return 'The section needs too many pieces to fit; the skin may be folded here.';
        pieces.push(c);
        nodes.push(pts[j]);
        worst = Math.max(worst, err);
    }
    if (poly.closed) pieces[pieces.length - 1].controls[3] = pieces[0].controls[0].clone();
    return { pieces, nodes, closed: poly.closed, worst };
}

/** Largest distance to the skin over the piece's interior samples, seeded from the polyline. */
function pieceError(skin: Skin, c: BezierCurve, pts: readonly SkinPoint[], i: number, j: number): number {
    let worst = 0;
    for (let k = 1; k <= SECTION_FIT_SAMPLES; k++) {
        const t = k / (SECTION_FIT_SAMPLES + 1);
        const q = pointOnBezier(c, t);
        const seed = pts[Math.round(i + t * (j - i))];
        worst = Math.max(worst, projectToSkin(skin, q, seed).dist);
    }
    return worst;
}

function fmt(p: Vector3): string {
    return [p.x, p.y, p.z].map((x) => x.toFixed(3)).join(', ');
}
