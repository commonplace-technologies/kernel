/**
 * ADR-108 K3.2 — where two faces meet (the lazy solver behind
 * `FaceIntersection.faceFaceCurves`).
 *
 * {@link faceFaceCurvesNow} is the one answer for a face against a face
 * (ADR-108 D1): every curve where the two surfaces meet, clipped to BOTH
 * trimmed faces (outer loop minus holes, each loop read in its own form by
 * `FaceTrimRegion.ts`); every isolated point where they only touch (D4);
 * and, where they lie on one surface over an area, the region inside both
 * (D3). Each face is read once, through K2's `faceModel`.
 *
 * ## Methods, by pair
 *
 * | Pair | Method | Curve |
 * |---|---|---|
 * | flat × anything (a `planar` face or an ADR-003 flat quad on one side) | K3.1's plane × face on the other face (already clipped to it), then clipped to the flat face | `plane-section`: a segment (plane × plane), an ellipse or circle (cylinder, cone), a rational conic (cone), a ruling, a per-ruling or marched section (every other kind) |
 * | flat × flat in one plane | the overlap region | — |
 * | rail pair × rail pair (`ruled`, `developable-bezier`, `trimmed-rail`, a `host-patch` on its host, a lifted patch whose offset is again a rail pair; rails carried by value) | ADR-106's trace, as built | `ruled-branch` (the chart a `surface-intersection` edge stores) |
 * | rail pairs whose rulings are parallel everywhere (two walls extruded one way) | ADR-106's parallel case extended to touches: the cross-sections' crossings and touches, Levenberg–Marquardt in the section plane | `ruling`, a touching one flagged tangent |
 * | rail pairs on one surface | the overlap region | — |
 * | anything else (a `tangent-developable`, `rational-bezier-bicubic-patch` or `nurbs-surface-bicubic` face, a lifted patch that is not a rail pair, rails not carried by value), and a rail pair ADR-106 meets nearly tangent | the march below | `marched` |
 *
 * ## The march (any two curved surfaces)
 *
 * Unknowns `x = (u, v, s, t)`, residual `F = S_A(u, v) − S_B(s, t)`.
 *
 * - **Seeds by subdivision.** Both surfaces' subdivision trees (conservative
 *   boxes: Bézier hulls, rail boxes, sampled bounds) are split until the
 *   leaf boxes are under `L`; every leaf pair whose boxes meet seeds a
 *   Levenberg–Marquardt solve of `min |F|²` (minimum-norm steps). A seed
 *   that converges into both domains is a point on both surfaces.
 * - **Tangency.** A step is kept only when it lowers `|F|`, so on a touch
 *   the solve converges onto the contact (the gap halves each step) and
 *   the normals come out parallel (within `CURVE_SURFACE_TANGENT_SIN`):
 *   that seed is a contact (D4), and is checked for a coincident
 *   neighborhood (D3). On a crossing the solve lands on the curve, where
 *   the normals are not parallel, and the seed is traced.
 * - **Tracing.** From each seed, both ways: predictor along
 *   `T = N_A × N_B`, corrector Newton on both surfaces in the plane through
 *   the predicted point square to `T` (four equations, four unknowns), the
 *   step halved when Newton fails, the tangent turns by more than 0.2 rad,
 *   or the point jumps. A branch ends where it leaves a domain (the end is
 *   solved with that parameter held at its bound), where the surfaces turn
 *   tangent (flagged), or where it comes back to its start (a loop).
 * - **Where the faces meet over a small box.** Where the two surfaces'
 *   boxes meet over less than an eighth of the scale, the levels' first
 *   leaf is larger than the meeting: the march is seeded again with `L`
 *   sized to the meeting, and only the crossings found that way are added.
 * - **Two resolutions.** `L` runs `scale/8, /16, /32, /64`; a level whose
 *   seeds all lie on branches already traced (and add no contact) settles
 *   the topology, as ADR-106's two agreeing traces do (D2). Otherwise the
 *   result is returned with `certified: false`.
 * - **The evaluator.** Between two nodes, the parameters and the point are
 *   interpolated and Newton returns to both surfaces in the plane square to
 *   the chord: deterministic, on both surfaces to rounding.
 *
 * ## The clip (both faces)
 *
 * A curve is cut where it crosses either face's boundary: along the curve,
 * each straight loop piece is the sign of `(b − a) × (q − a)`, each arc
 * piece `|q − c|² − r²`, each domain edge its coordinate (two agreeing
 * sample resolutions, bisected to rounding; a closed band's pieces at
 * their period shifts); Bézier and evaluator pieces and decal discs by the
 * inside test sampled and bisected. A straight record is cut in closed
 * form (`regionLineCrossings`); where it runs along a straight edge of the
 * flat face, it is on the face from one end of that edge to the other
 * (`regionLineClip`: which side of the edge it falls on is rounding).
 * Pieces are classified by their midpoints
 * and re-sampled as a guard. A closed curve cut into pieces runs its last
 * piece on into its first. A piece within `tol` of a point is not a curve
 * and is left out: where a curve passes through a corner of a face, the
 * two cuts at the corner differ by rounding.
 *
 * ## Overlaps
 *
 * When the faces lie on one surface (K3.1's coplanar answer; ADR-106's
 * `coincident-surfaces`, kept only when the overlap has a boundary
 * stretch longer than a touch: ADR-106 also reports two walls sharing a
 * tangent ruling that way; a march contact whose neighborhood lies on
 * the other surface), the overlap is the first face's region points whose
 * surface point lies on the other face; its boundary is each face's
 * boundary (loop pieces, and the domain edges of a curved face with no
 * outer loop) clipped to the other face.
 *
 * A face on a curved surface reads an edge K2 cannot write in closed form
 * (a section arc of a `trimmed-rail` face, say) by projection at every
 * inside test. Such a piece whose samples lie on the straight segment
 * between its ends is that segment in `(u, v)` and is read as one here;
 * any other is memoized.
 *
 * ## Tolerance, cost and the refusal (ADR-108 D9)
 *
 * `tol` defaults to `TOLERANCES.railSurfaceIncidenceRel` times the larger
 * face's extent. The result counts the surface evaluations it made
 * (`evaluations`) and, on the rail-pair path, ADR-106's residual
 * evaluations (`ruledResiduals`). One refusal: `surface-unresolved`, a
 * face K2 cannot read. Topology the march could not settle is returned
 * with `certified: false`, never refused.
 *
 * Limits, by design: the march is resolution-limited as ADR-106's trace
 * is (a loop smaller than `scale/64`, or two branches closer than a
 * quarter of a leaf, can be missed; a level that finds one more refines);
 * a curve along which two non-flat surfaces TOUCH (not cross) is returned
 * as contact points, uncertified; a stretch of boundary shared by both
 * faces appears in an overlap once from each face.
 * @internal
 */
import { Vector3 } from './linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { TOLERANCES } from './KernelTolerances';
import { memo } from './paramMemo';
import { CURVE_SURFACE_TANGENT_SIN, boxDiag, projectFromCoarseSeed, projectToSurface, type SurfaceEval } from './CurveSurfaceSolve';
import { faceModel, splitStretch, toFrame, type FaceModel, type PlaneModel } from './CurveSurfaceIntersection';
import { cachedFaceModel } from './FaceModelCache';
import { piecePoint, regionContains, regionLineClip, regionLineCrossings, type P2 } from './FaceTrimRegion';
import { pointLike, segDistance, segDistance2 } from './CurveExtent';
import { intersectPlaneFaceModel } from './PlaneFaceIntersection';
import { circleCornerEnds } from './SphereTorusSection';
import { coaxialParallels, offSection, offSurfaceTracks, oneSphereOrTorus, revolutionCoords } from './CoaxialRevolution';
import { equalCylinderPlanes } from './EqualCylinders';
import { evInto, lmDirectionInto, lmNormals, lmScratchGive, lmScratchTake, newtonStep, type LmEv, type LmScratch } from './FaceFaceRoots';
import { surfacePartialsInto, surfacePointInto } from './SurfaceEvalInto';
import { keepsClearOf } from './OverlapCurveReach';
import { trackCuts, trigTrackOf, type Track } from './TrackCuts';
import { countedFaceModel, withEvaluationCounter, type EvaluationCounter } from './CountedFaceModel';
import { offSharedEdge } from './SharedEdgeRun';
import { FINE_CROSSING_SIN, boxCenter, finerSeedSize, seedLeaves } from './MarchSeeds';
import { absorbAlong, keptBoundaryNear, wholeAlong } from './BoundaryAlong';
import { prepareRuledPair, traceRuledIntersection, type RuledIntersectionBranch, type RuledPair } from './RuledRuledIntersection';
import { evaluateRuledIntersectionSpan } from './RuledIntersectionSpan';
import { railDerivative, railPairPoint, type RailPairValue } from './RailPairSurface';
import { railPoint } from './RailPairScale';
import { parallelSectionsCoincide } from './ParallelSectionsCoincide';
import {
    registerFaceIntersectionSolver,
    type FaceFaceBoundaryPiece, type FaceFaceContact, type FaceFaceCurve, type FaceFaceForm,
    type FaceFaceIntersection, type FaceFaceMethod, type FaceFaceOverlap, type FaceIntersectionSolver,
    type FaceFaceCurvesOptions,
} from './FaceIntersection';
import { FLOAT64_EPSILON, PARAM_RESOLUTION, TINY, UNIT_ZERO } from './tolerances/basis'; import * as libm from './fdlibm';

// ─── Constants ───────────────────────────────────────────────────────

const INCIDENCE_REL = TOLERANCES.railSurfaceIncidenceRel;
const PARAM_EPS = TOLERANCES.railSurfaceParam;
const TANGENT_SIN = CURVE_SURFACE_TANGENT_SIN;
const DAMPING = TOLERANCES.curveSurfaceDamping;
const MERGE_REL = TOLERANCES.curveSurfaceTangentMergeRel;
/** Seed leaf sizes, as fractions `1/R` of the pair's scale. */
const SEED_LEVELS = [8, 16, 32, 64];
/** The largest trace step, as a fraction of the scale. */
const STEP_FRACTION = 1 / 24;
/** A trace step may turn the tangent by at most this (radians). */
const MAX_TURN = 0.2, MAX_TURN_COS = libm.cos(MAX_TURN);
/** Steps per traced half-branch. */
const STEP_BUDGET = 20000;
/** Samples of a piece for the tangent flag and the clip guard. */
const CHECK_SAMPLES = 8;
/** How near an end of a track's parameter (a unit-order value from arithmetic) a cut is that end. */
const END_CUT = UNIT_ZERO;
const EPS4 = 4 * FLOAT64_EPSILON;

function mod(x: number, p: number): number {
    return x - p * Math.floor(x / p);
}

// ─── Faces ───────────────────────────────────────────────────────────

/** One face: its model, and its 2D domain (`q`) as the trim reads it. */
interface Side {
    m: FaceModel;
    /** The cached model `m` was read from (before evaluation counting): the key of what a face keeps across pairs. */
    base: FaceModel;
    kind: Face['surface']['kind'];
    plane: PlaneModel | null;
    surf: SurfaceEval | null;
    scale: number;
    /** Domain coordinates of a point (on the surface): the plane frame, or the projection's `(u, v)`. */
    coords(P: Vector3, hint?: P2): { q: P2; dist: number };
    /** The surface point at domain coordinates `q`. */
    at(q: P2): Vector3;
    /** The `(u, v)` K2 reports for a point of the face. */
    report(P: Vector3, q: P2): [number, number];
    inside(q: P2): boolean;
    /** Unit normal at `q`. */
    normal(q: P2): Vector3;
    wrapU(u: number): number;
}

function makeSide(m: FaceModel, kind: Face['surface']['kind'], base: FaceModel = m): Side {
    const inside = (q: P2) => regionContains(m.region, q[0], q[1]);
    if (m.plane) {
        const f = m.plane;
        return {
            m, base, kind, plane: f, surf: m.surf, scale: boxDiag(m.bounds), inside,
            coords: (P) => ({ q: toFrame(f, P), dist: Math.abs(f.n.dot(P) - f.d) }),
            at: (q) => f.origin.clone().addScaledVector(f.e1, q[0]).addScaledVector(f.e2, q[1]),
            report: (P, q) => (m.uvOfPlanePoint && m.surf ? m.uvOfPlanePoint(P) : [q[0], q[1]]),
            normal: () => f.n.clone(),
            wrapU: (u) => u,
        };
    }
    const s = m.surf!;
    const wrapU = (u: number) => (s.closedU ? s.u0 + mod(u - s.u0, s.u1 - s.u0) : u);
    return {
        m, base, kind, plane: null, surf: s, scale: s.scale, inside, wrapU,
        coords: (P, hint) => {
            // Unhinted: seeded at the coarse grid's nearest node.
            const r = hint ? projectToSurface(s, P, { u: hint[0], v: hint[1] }) : projectFromCoarseSeed(s, P);
            return { q: [wrapU(r.u), r.v], dist: r.dist };
        },
        at: (q) => s.point(wrapU(q[0]), q[1]),
        report: (_P, q) => [wrapU(q[0]), q[1]],
        normal: (q) => {
            const { su, sv } = s.partials(wrapU(q[0]), q[1]);
            return su.cross(sv).normalize();
        },
    };
}

// ─── The clip ────────────────────────────────────────────────────────

/** {@link keptBoundaryNear} for a face, kept per face model (`base`), whose region and map to world it reads. */
function nearBoundary(X: Side, tol: number): (P: Vector3) => boolean {
    return keptBoundaryNear(X.base, X.m.region, X.at, tol);
}

/**
 * The stretches of `[0, 1]` inside every track's region. On a closed
 * curve a stretch may run past 1 (on into the start).
 */
function clipTracks(
    tracks: readonly Track[], closed: boolean, extraInside?: (s: number) => boolean,
): Array<{ a: number; b: number }> {
    // Memoized: the stretch split reads it at dyadic parameters, and each finer resolution's bisections retrace the coarser one's (the halves of `[(i − 1)/n, i/n]` are the brackets at `2n`), as does the second split below; each read is a containment query in every track's region.
    const inside = memo((s: number) => {
        // The extra test first: it is the cheaper (an overlap's distance to the other surface, read with the track's own point), and a point it rejects needs no containment query of a region whose pieces are intersection curves.
        if (extraInside && !extraInside(s)) return false;
        for (const t of tracks) {
            const q = t.q(s);
            if (!regionContains(t.region, q[0], q[1]) && !t.along?.(s)) return false;
        }
        return true;
    });
    // A curve along its faces' boundaries all the way (a wall standing on the face's own edge) is on them whole:
    // what the stretch split and `absorbAlong` below come to, without the split's containment reads.
    if (!extraInside && tracks.every((t) => t.near && wholeAlong(t.near, t.along))) return [{ a: 0, b: 1 }];
    const cuts: number[] = [];
    let sampled = !!extraInside;
    for (const t of tracks) {
        const r = trackCuts(t, 0, 1);
        // A cut a rounding step from an end is that end: the sliver piece it leaves has no inside
        // its samples agree on (ABC 00070328: a cut at 1 − 1e-16, so the short piece before it was lost).
        cuts.push(...r.cuts.filter((c) => c > END_CUT && c < 1 - END_CUT));
        sampled ||= r.sampled;
    }
    if (sampled) for (const p of splitStretch(0, 1, null, inside).slice(1)) cuts.push(p.s0);
    let pieces = splitStretch(0, 1, cuts, inside);
    const consistent = pieces.every((pc) => {
        for (let i = 1; i < CHECK_SAMPLES; i++) if (inside(pc.s0 + ((pc.s1 - pc.s0) * i) / CHECK_SAMPLES) !== pc.inside) return false;
        return true;
    });
    if (!consistent) pieces = splitStretch(0, 1, null, inside);
    if (tracks.some((t) => t.near)) {
        // A stretch along a face's boundary is on it: one piece, not slivers cut at rounding.
        pieces = absorbAlong(pieces, (s) => tracks.every((t) => {
            const q = t.q(s);
            return regionContains(t.region, q[0], q[1]) || !!t.along?.(s) || !!t.near?.(s);
        }) && (extraInside ? extraInside(s) : true));
    }
    const ins = pieces.filter((p) => p.inside).map((p) => ({ a: p.s0, b: p.s1 }));
    if (closed && ins.length > 1 && ins[0].a === 0 && ins[ins.length - 1].b === 1) {
        const first = ins.shift()!;
        ins[ins.length - 1].b = 1 + first.b;
    }
    return ins;
}

// ─── Curves ──────────────────────────────────────────────────────────

/** A curve before the clip: the point and both faces' domain coordinates along `s ∈ [0, 1]`. */
interface Source {
    point: (s: number) => Vector3;
    qA: (s: number) => P2;
    qB: (s: number) => P2;
    closed: boolean;
    certified: boolean;
    form(a: number, b: number): FaceFaceForm;
    /** Known tangent along its whole length (a touching ruling). */
    tangent?: boolean;
}

/** Do the surfaces touch somewhere along `[a, b]`? */
function touchesAlong(A: Side, B: Side, src: Source, sOf: (x: number) => number): boolean {
    for (let i = 0; i <= CHECK_SAMPLES; i++) {
        const s = sOf(i / CHECK_SAMPLES);
        if (A.normal(src.qA(s)).cross(B.normal(src.qB(s))).length() <= TANGENT_SIN) return true;
    }
    return false;
}

/** A source's tracks on both faces, each reading a stretch along its face's boundary as on it. */
function boundaryTracks(A: Side, B: Side, src: Source, tol: number): Track[] {
    const nA = nearBoundary(A, tol), nB = nearBoundary(B, tol);
    return [
        { region: A.m.region, q: memo(src.qA), near: (s) => nA(src.point(s)) },
        { region: B.m.region, q: memo(src.qB), near: (s) => nB(src.point(s)) },
    ];
}

/** Clip a source to the given tracks and emit the pieces as curves; a piece within `tol` of a point is left out. */
function emit(
    A: Side, B: Side, src: Source, tracks: readonly Track[], tol: number,
    ends?: (a: number, b: number) => { a: number; b: number },
): FaceFaceCurve[] {
    const out: FaceFaceCurve[] = [];
    for (const piece of clipTracks(tracks, src.closed)) {
        const { a, b } = ends && !(src.closed && piece.a === 0 && piece.b === 1) ? ends(piece.a, piece.b) : piece;
        const sOf = (x: number) => { const s = a + x * (b - a); return s > 1 ? s - 1 : s; };
        const point = (x: number) => src.point(sOf(x));
        if (pointLike(point, tol)) continue;
        out.push({
            form: src.form(a, b),
            point,
            uvA: (x) => A.report(point(x), src.qA(sOf(x))),
            uvB: (x) => B.report(point(x), src.qB(sOf(x))),
            tangent: src.tangent ?? touchesAlong(A, B, src, sOf),
            closed: src.closed && a === 0 && b === 1,
            certified: src.certified,
        });
    }
    return out;
}

// ─── Overlaps ────────────────────────────────────────────────────────

/** A face's boundary curves in its domain: loop pieces, and a curved face's domain edges when it has no outer loop. */
function boundaryCurves(X: Side): { curves: Array<{ q: (s: number) => P2; straight: boolean }>; discs: number } {
    const r = X.m.region;
    const curves: Array<{ q: (s: number) => P2; straight: boolean }> = [];
    let discs = 0;
    for (const loop of [...(r.outer ? [r.outer] : []), ...r.holes]) {
        if (loop.kind === 'disc') { discs++; continue; }
        for (const p of loop.pieces) curves.push({ q: (s) => piecePoint(p, s), straight: p.kind === 'seg' && !!X.plane });
    }
    const d = r.domain;
    if (d && !r.outer) {
        curves.push({ q: (s) => [d.x0 + s * (d.x1 - d.x0), d.y0], straight: false });
        curves.push({ q: (s) => [d.x0 + s * (d.x1 - d.x0), d.y1], straight: false });
        if (r.period === null) {
            curves.push({ q: (s) => [d.x0, d.y0 + s * (d.y1 - d.y0)], straight: false });
            curves.push({ q: (s) => [d.x1, d.y0 + s * (d.y1 - d.y0)], straight: false });
        }
    }
    return { curves, discs };
}

/**
 * One curve's pieces kept inside `Y`, made apart from the clip's scope: closures of one scope share
 * a context, so pieces made there kept the clip's memos (every sample) alive, for a whole outline at
 * once (2 GB on ABC 00060833's 2,917-edge pushed face, 2026-11-17). Own memos of the same functions.
 */
function overlapPieces(X: Side, Y: Side, q: (s: number) => P2, kept: ReadonlyArray<{ a: number; b: number }>, of: 'A' | 'B'): FaceFaceBoundaryPiece[] {
    const P = memo((s: number) => X.at(q(s))), yc = memo((s: number) => Y.coords(P(s)));
    return kept.map(({ a, b }) => {
        const point = (x: number) => P(a + x * (b - a));
        const uvX = (x: number) => X.report(point(x), q(a + x * (b - a)));
        const uvY = (x: number) => Y.report(point(x), yc(a + x * (b - a)).q);
        return of === 'A' ? { of, point, uvA: uvX, uvB: uvY } : { of, point, uvA: uvY, uvB: uvX };
    });
}

/** The region inside both faces, when they lie on one surface; `null` when it is empty. */
function buildOverlap(A: Side, B: Side, tol: number): FaceFaceOverlap | null {
    const existsOnly = overlapExistsOnly;
    const band = 2 * tol;
    const merge = MERGE_REL * Math.max(A.scale, B.scale);
    const inSide = (Y: Side, P: Vector3) => { const c = Y.coords(P); return c.dist <= band && Y.inside(c.q); };
    const boundary: FaceFaceBoundaryPiece[] = [];
    let discs = 0;
    sides: for (const [X, Y, of] of [[A, B, 'A'], [B, A, 'B']] as const) {
        const bc = boundaryCurves(X);
        discs += bc.discs;
        for (const c of bc.curves) {
            const P = memo((s: number) => X.at(c.q(s)));
            if (!Y.plane && keepsClearOf(P, Y.m.bounds, band)) continue;
            const yc = memo((s: number) => Y.coords(P(s)));
            const track: Track = { region: Y.m.region, q: (s) => yc(s).q };
            if (!Y.plane) {
                // Off the other surface at both ends by more than the band plus twice the chord: off it
                // all the way between (the distance to a surface changes no faster than the point moves).
                track.mayBeInside = (lo, hi) => Math.min(yc(lo).dist, yc(hi).dist) <= band + 2 * P(lo).distanceTo(P(hi));
            }
            if (c.straight && Y.plane) {
                const p0 = yc(0).q, p1 = yc(1).q;
                track.exact = regionLineCrossings(Y.m.region, p0, [p1[0] - p0[0], p1[1] - p0[1]], 0, 1);
            }
            const onY = Y.plane ? undefined : (s: number) => yc(s).dist <= band;
            const kept = clipTracks([track], false, onY).filter(({ a, b }) => {
                // A stretch no longer than a touch's own uncertainty is a touch (a ruling two surfaces share tangentially), not an overlap.
                const ends = [P(a), P((a + b) / 2), P(b)];
                return Math.max(ends[0].distanceTo(ends[1]), ends[1].distanceTo(ends[2]), ends[0].distanceTo(ends[2])) > merge;
            });
            boundary.push(...overlapPieces(X, Y, c.q, kept, of));
            if (existsOnly && boundary.length > 0) break sides;
        }
    }
    const contains = (x: number, y: number) => A.inside([x, y]) && inSide(B, A.at([x, y]));
    if (boundary.length === 0) {
        // No boundary inside the other face: empty, unless a loop we could not follow hides it.
        if (discs === 0 || !sampledNonEmpty(A, contains)) return null;
    }
    const f = A.plane;
    return {
        space: A.m.space,
        frame: f ? { origin: f.origin.clone(), e1: f.e1.clone(), e2: f.e2.clone(), normal: f.n.clone() } : null,
        contains, boundary, unparametrizedLoops: discs,
    };
}

/** Does a grid over the first face's domain hit the overlap? */
function sampledNonEmpty(A: Side, contains: (x: number, y: number) => boolean): boolean {
    let x0: number, x1: number, y0: number, y1: number;
    const d = A.m.region.domain;
    if (d) ({ x0, x1, y0, y1 } = d);
    else {
        x0 = Infinity; x1 = -Infinity; y0 = Infinity; y1 = -Infinity;
        const b = A.m.bounds;
        for (let i = 0; i < 8; i++) {
            const q = A.coords(new Vector3(i & 1 ? b.hi[0] : b.lo[0], i & 2 ? b.hi[1] : b.lo[1], i & 4 ? b.hi[2] : b.lo[2])).q;
            x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]);
        }
    }
    const n = 16;
    for (let i = 0; i <= n; i++) {
        for (let j = 0; j <= n; j++) if (contains(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * j) / n)) return true;
    }
    return false;
}

// ─── Flat × anything: K3.1, then the flat face's clip ────────────────

interface Answer {
    curves: FaceFaceCurve[];
    contacts: FaceFaceContact[];
    overlap: FaceFaceOverlap | null;
    method: FaceFaceMethod;
    certified: boolean;
}

/** `flat` is the flat side; `A`, `B` the faces in the caller's order. */
function solveFlat(A: Side, B: Side, flatIsA: boolean, tol: number): Answer {
    const flat = flatIsA ? A : B, other = flatIsA ? B : A;
    const f = flat.plane!;
    const res = intersectPlaneFaceModel({ point: f.origin, normal: f.n }, other.m, other.kind, tol, flat.m.bounds);
    const base = { method: 'plane-section' as const };
    if (res.kind !== 'intersection') return { ...base, curves: [], contacts: [], overlap: null, certified: true };
    if (res.coplanar) return { ...base, curves: [], contacts: [], overlap: buildOverlap(A, B, tol), certified: res.certified };
    const curves: FaceFaceCurve[] = [];
    for (const rec of res.curves) {
        const point = memo((s: number) => rec.point(s));
        const qFlat = memo((s: number) => toFrame(f, point(s)));
        const qOther = other.plane ? memo((s: number) => toFrame(other.plane!, point(s))) : (s: number) => rec.uv(s);
        const near = nearBoundary(flat, tol);
        const track: Track = { region: flat.m.region, q: qFlat, near: (s) => near(point(s)) };
        if (rec.kind === 'circle' || rec.kind === 'ellipse') track.trig = trigTrackOf(f, rec);
        if (rec.kind === 'segment' || rec.kind === 'ruling') {
            const p0 = qFlat(0), p1 = qFlat(1);
            // Along an edge of the flat face, the segment is on it (see `regionLineClip`).
            const clip = regionLineClip(flat.m.region, p0, [p1[0] - p0[0], p1[1] - p0[1]], 0, 1, tol);
            track.exact = clip.cuts;
            if (clip.along.length > 0) track.along = clip.inside;
        }
        const src: Source = {
            point,
            qA: flatIsA ? qFlat : qOther,
            qB: flatIsA ? qOther : qFlat,
            closed: rec.closed,
            certified: res.certified,
            form: (a, b) => ({ kind: 'plane-section', record: rec, s0: a, s1: b }),
            tangent: other.surf ? undefined : rec.tangent,
        };
        // A piece within the tangent merge length of a point, lying along the flat face's boundary all the way, is where the section only grazes that boundary (tangent to an edge at a corner, known to `√tol`): a touch, not a curve.
        const merge = TOLERANCES.curveSurfaceTangentMergeRel * Math.max(flat.m.surf?.scale ?? 0, boxDiag(flat.m.bounds));
        curves.push(...emit(A, B, src, [track], tol, rec.kind === 'circle' ? circleCornerEnds(flat.m.region, f, rec, merge, tol) : undefined).filter((c) => !(pointLike(c.point, merge)
            && Array.from({ length: CHECK_SAMPLES + 1 }, (_, i) => c.point(i / CHECK_SAMPLES)).every(near))));
    }
    const contacts: FaceFaceContact[] = [];
    for (const k of res.contacts) {
        const qf = toFrame(f, k.point);
        if (!flat.inside(qf)) continue;
        const uvF = flat.report(k.point, qf), uvO: [number, number] = [k.u, k.v];
        contacts.push({ point: k.point.clone(), uvA: flatIsA ? uvF : uvO, uvB: flatIsA ? uvO : uvF, tangent: true });
    }
    return { ...base, curves, contacts, overlap: null, certified: res.certified };
}

// ─── Rail pair × rail pair: ADR-106 ─────────────────────────────────

/** ADR-106's branch as a source: `s` uniform across the chart's spans. */
function branchSource(pair: RuledPair, br: RuledIntersectionBranch, A: Side, B: Side): Source {
    const K = br.nodes.length - 1;
    const at = memo((s: number) => {
        if (K < 1) return br.nodes[0];
        const x = Math.min(1, Math.max(0, s)) * K;
        const k = Math.min(K - 1, Math.floor(x));
        const lam = x - k;
        return evaluateRuledIntersectionSpan(pair, br, k, lam) ?? (lam < 0.5 ? br.nodes[k] : br.nodes[k + 1]);
    });
    return {
        point: (s) => at(s).point.clone(),
        qA: (s) => { const n = at(s); return [A.wrapU(n.u), n.v]; },
        qB: (s) => { const n = at(s); return [B.wrapU(n.s), n.t]; },
        closed: br.closed,
        certified: true,
        form: (a, b) => (br.kind === 'ruling'
            ? { kind: 'ruling', start: at(a).point.clone(), end: at(b).point.clone() }
            : { kind: 'ruled-branch', branch: br, s0: a, s1: b }),
    };
}

/**
 * Two rail pairs whose rulings are parallel everywhere: the
 * cross-sections' crossings and touches (ADR-106 refuses a touch), each a
 * shared ruling over the overlap of the two rulings' extents.
 */
function parallelRulings(s1: RailPairValue, s2: RailPairValue, A: Side, B: Side, tol: number): Source[] {
    const d = railPoint(s1.railB, 0.5).sub(railPoint(s1.railA, 0.5)).normalize();
    const e1 = Math.abs(d.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
    e1.addScaledVector(d, -e1.dot(d)).normalize();
    const e2 = new Vector3().crossVectors(d, e1);
    const sec = (s: RailPairValue, x: number): P2 => { const p = railPoint(s.railA, x); return [p.dot(e1), p.dot(e2)]; };
    const rate = (s: RailPairValue, x: number): P2 => { const r = railDerivative(s.railA, x); return [r.dot(e1), r.dot(e2)]; };
    const m = 256;
    const p1: P2[] = [], p2: P2[] = [];
    for (let i = 0; i <= m; i++) { p1.push(sec(s1, i / m)); p2.push(sec(s2, i / m)); }
    // The distance between two segments of the section, in the section's
    // plane: `segDistance` at `z = 0`, the same bits without the vectors.
    const dist2 = (a0: P2, a1: P2, b0: P2, b1: P2) =>
        Math.min(segDistance2(a0, b0, b1), segDistance2(a1, b0, b1), segDistance2(b0, a0, a1), segDistance2(b1, a0, a1));
    // Segment lengths, read once (not per pair).
    const len1 = new Float64Array(m), len2 = new Float64Array(m);
    for (let i = 0; i < m; i++) {
        len1[i] = Math.hypot(p1[i + 1][0] - p1[i][0], p1[i + 1][1] - p1[i][1]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
        len2[i] = Math.hypot(p2[i + 1][0] - p2[i][0], p2[i + 1][1] - p2[i][1]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
    }
    const roots: Array<{ u: number; s: number; tangent: boolean }> = [];
    const F = (u: number, s: number): P2 => { const a = sec(s1, u), b = sec(s2, s); return [a[0] - b[0], a[1] - b[1]]; };
    for (let i = 0; i < m; i++) {
        const la = len1[i];
        const ax0 = Math.min(p1[i][0], p1[i + 1][0]), ax1 = Math.max(p1[i][0], p1[i + 1][0]);
        const ay0 = Math.min(p1[i][1], p1[i + 1][1]), ay1 = Math.max(p1[i][1], p1[i + 1][1]);
        for (let j = 0; j < m; j++) {
            const lb = len2[j];
            // The gap between the segments' boxes along an axis is no more
            // than their distance: a pair whose boxes lie more than twice
            // the bound apart is skipped as the distance test below would
            // skip it (the factor two keeps rounding out of the call).
            const b0 = p2[j], b1 = p2[j + 1];
            const gx = Math.max(Math.min(b0[0], b1[0]) - ax1, ax0 - Math.max(b0[0], b1[0]));
            const gy = Math.max(Math.min(b0[1], b1[1]) - ay1, ay0 - Math.max(b0[1], b1[1]));
            if (gx > 2 * (la + lb) || gy > 2 * (la + lb)) continue;
            if (dist2(p1[i], p1[i + 1], b0, b1) > la + lb) continue;
            let u = (i + 0.5) / m, s = (j + 0.5) / m;
            // Levenberg–Marquardt on |F|², a step kept only when it lowers |F| (a
            // touch converges linearly, halving the gap each step).
            let fu = F(u, s), fv = Math.hypot(fu[0], fu[1]), mu = -1; // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
            for (let it = 0; it < 120 && fv > EPS4 * A.scale; it++) {
                const ra = rate(s1, u), rb = rate(s2, s);
                const g0 = ra[0] * fu[0] + ra[1] * fu[1], g1 = -(rb[0] * fu[0] + rb[1] * fu[1]);
                const h00 = ra[0] * ra[0] + ra[1] * ra[1], h11 = rb[0] * rb[0] + rb[1] * rb[1];
                const h01 = -(ra[0] * rb[0] + ra[1] * rb[1]);
                if (mu < 0) mu = DAMPING * (h00 + h11);
                let moved = false;
                for (let k = 0; k < 12 && !moved; k++) {
                    const det = (h00 + mu) * (h11 + mu) - h01 * h01;
                    const du = ((h11 + mu) * g0 - h01 * g1) / det, ds = ((h00 + mu) * g1 - h01 * g0) / det;
                    const nu = u - du, ns = s - ds;
                    const nf = Number.isFinite(nu) && Number.isFinite(ns) ? F(nu, ns) : [Infinity, Infinity] as P2;
                    const nv = Math.hypot(nf[0], nf[1]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
                    if (nv < fv) { u = nu; s = ns; fu = nf; fv = nv; mu /= 4; moved = true; } else mu *= 4;
                }
                if (!moved) break;
            }
            const f = F(u, s);
            if (!(Math.hypot(f[0], f[1]) <= tol) || u < -PARAM_EPS || u > 1 + PARAM_EPS || s < -PARAM_EPS || s > 1 + PARAM_EPS) continue; // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
            u = Math.min(1, Math.max(0, u)); s = Math.min(1, Math.max(0, s));
            // A closed band's seam is one ruling.
            if (A.surf?.closedU && u >= 1 - Math.sqrt(PARAM_EPS)) u = 0;
            if (B.surf?.closedU && s >= 1 - Math.sqrt(PARAM_EPS)) s = 0;
            if (roots.some((r) => Math.abs(r.u - u) <= Math.sqrt(PARAM_EPS) && Math.abs(r.s - s) <= Math.sqrt(PARAM_EPS))) continue;
            const ra = rate(s1, u), rb = rate(s2, s);
            const sp = Math.hypot(ra[0], ra[1]) * Math.hypot(rb[0], rb[1]); // eslint-disable-line no-restricted-syntax -- file at its size entry; hypot2/hypot3 once it is split
            roots.push({ u, s, tangent: !(Math.abs(ra[0] * rb[1] - ra[1] * rb[0]) > TANGENT_SIN * sp) });
        }
    }
    return roots.flatMap(({ u, s, tangent }) => rulingSource(s1, s2, A, B, u, s, d, tangent, tol) ?? []);
}

/** Ruling `u` of `s1` and `s` of `s2`, on one line along `d`, as a curve over the overlap of their extents; `null` where it is no longer than `tol`. */
function rulingSource(s1: RailPairValue, s2: RailPairValue, A: Side, B: Side, u: number, s: number, d: Vector3, tangent: boolean, tol: number): Source | null {
    const a1 = railPoint(s1.railA, u).dot(d), b1 = railPoint(s1.railB, u).dot(d);
    const a2 = railPoint(s2.railA, s).dot(d), b2 = railPoint(s2.railB, s).dot(d);
    const lo = Math.max(Math.min(a1, b1), Math.min(a2, b2)), hi = Math.min(Math.max(a1, b1), Math.max(a2, b2));
    if (!(hi - lo > tol)) return null;
    const vOf = (x: number) => (lo + x * (hi - lo) - a1) / (b1 - a1), tOf = (x: number) => (lo + x * (hi - lo) - a2) / (b2 - a2);
    const point = (x: number) => railPairPoint(s1, u, vOf(x));
    return { point, qA: (x) => [A.wrapU(u), vOf(x)], qB: (x) => [B.wrapU(s), tOf(x)], closed: false, certified: true, tangent, form: (x0, x1) => ({ kind: 'ruling', start: point(x0), end: point(x1) }) };
}

/** The end rulings of the two faces that lie on one line (two twisted boxes sharing an edge's line: fuzz hunt fb9ff3ce53), each a curve; the ruled trace sees no crossing there, the march pieces of it. */
function sharedEndRulings(s1: RailPairValue, s2: RailPairValue, A: Side, B: Side, tol: number): Source[] {
    return [0, 1].flatMap((u) => { const p0 = railPoint(s1.railA, u), d = railPoint(s1.railB, u).sub(p0).normalize(); return [0, 1].flatMap((s) => (!(A.surf?.closedU && u === 1) && !(B.surf?.closedU && s === 1) && [railPoint(s2.railA, s), railPoint(s2.railB, s)].every((q) => q.sub(p0).cross(d).length() <= tol) ? rulingSource(s1, s2, A, B, u, s, d, false, tol) ?? [] : [])); });
}

/**
 * The curves on known planes, each plane's section of one face clipped to
 * both: two equal right circular cylinders whose axes cross
 * (`EqualCylinders.ts`; the ellipses touch only where they cross, so no
 * piece is a tangent run), and the parallels of two coaxial surfaces of
 * revolution (`CoaxialRevolution.ts`), cut from the face `cutA` names.
 */
function solveSections(
    A: Side, B: Side, planes: Array<{ point: Vector3; normal: Vector3; tangent?: boolean; radius?: number }> | null, tol: number, cutA = true,
): Answer | null {
    if (!planes) return null;
    const C = cutA ? A : B, O = cutA ? B : A;
    const curves: FaceFaceCurve[] = [];
    let certified = true;
    for (const pl of planes) {
        const res = intersectPlaneFaceModel({ point: pl.point, normal: pl.normal }, C.m, C.kind, tol);
        if (res.kind !== 'intersection') continue;
        if (res.coplanar) return null;
        certified &&= res.certified;
        for (const rec of res.curves) {
            if (rec.kind !== 'ellipse' && rec.kind !== 'circle') return null;
            if (offSection(pl, rec.point(0.5), (P) => O.coords(P).dist, tol)) continue; // a torus's other parallel at that height is on `C` only
            const point = memo((s: number) => rec.point(s));
            let hint: P2 | undefined;
            const qC = (s: number): P2 => { const q = rec.uv(s); return [C.wrapU(q[0]), q[1]]; };
            const onO = memo((s: number) => { const c = O.coords(point(s), hint); hint = c.q; return c; }), exact = pl.radius === undefined ? null : revolutionCoords(O.m, tol);
            const qO = exact ? memo((s: number): P2 => exact(point(s))) : (s: number): P2 => onO(s).q;
            const src: Source = {
                point, qA: cutA ? qC : qO, qB: cutA ? qO : qC, closed: rec.closed, certified: res.certified,
                form: (a, b) => ({ kind: 'plane-section', record: rec, s0: a, s1: b }),
                tangent: pl.tangent ?? false,
            };
            curves.push(...emit(A, B, src, offSurfaceTracks(boundaryTracks(A, B, src, tol), exact ? -1 : cutA ? 1 : 0, (s) => !(onO(s).dist <= tol)), tol));
        }
    }
    return { curves, contacts: [], overlap: null, method: 'plane-section', certified };
}

function solveRails(A: Side, B: Side, tol: number, stats: { residuals: number }, cx: MarchCtx): Answer | null {
    const s1 = A.m.railValue, s2 = B.m.railValue;
    if (!s1 || !s2 || !A.m.rails || !B.m.rails) return null;
    const crossing = solveSections(A, B, equalCylinderPlanes(s1, s2, tol), tol);
    if (crossing) return crossing;
    const tr = traceRuledIntersection(s1, s2, stats);
    const tracks = (src: Source): Track[] => boundaryTracks(A, B, src, tol);
    const pair = prepareRuledPair(s1, s2);
    // One surface by ADR-106's probe, or parallel sections within the band (`ParallelSectionsCoincide.ts`): a shared tangent ruling passes either, so the overlap must have area.
    if ((tr.kind === 'refused' && tr.reason === 'coincident-surfaces') || (pair.parallel && parallelSectionsCoincide(s1, s2, tol))) {
        const overlap = buildOverlap(A, B, tol);
        if (overlap) return { curves: [], contacts: [], overlap, method: 'ruled-trace', certified: true };
    }
    if (pair.parallel) {
        // ADR-106's parallel case, with the touches it does not see (or refuses).
        const curves = parallelRulings(s1, s2, A, B, tol).flatMap((src) => emit(A, B, src, tracks(src), tol));
        return { curves, contacts: [], overlap: null, method: 'ruled-parallel', certified: true };
    }
    if (tr.kind === 'refused') return null;
    // Rulings nearly parallel where they cross meet over a sliver of the trace's grid, narrower than a cell:
    // no branch found is no answer, and the march solves the pair (ABC 00068452: a cylinder and a swept cutter
    // wall, 3° apart). The pair's largest angle does not bound the angle at the crossing (two sails whose
    // rulings tilt under 1° where they meet, far apart elsewhere), so any trace with no branch defers.
    const shared = sharedEndRulings(s1, s2, A, B, tol);
    if (tr.branches.length === 0 && shared.length === 0) return null;
    const curves: FaceFaceCurve[] = shared.flatMap((src) => emit(A, B, src, tracks(src), tol));
    for (const br of tr.branches) {
        if (br.nodes.length < 2) continue;
        const src = branchSource(pair, br, A, B);
        curves.push(...emit(A, B, src, tracks(src), tol));
    }
    // ADR-106 sees crossings only; touches come from the seed search.
    const contacts = contactScan(cx, curves);
    return { curves, contacts: contacts.contacts, overlap: null, method: 'ruled-trace', certified: contacts.certified };
}

// ─── The march ───────────────────────────────────────────────────────

interface X4 { u: number; v: number; s: number; t: number }
interface Node4 extends X4 { P: Vector3 }

type Ev = LmEv;

interface MarchCtx {
    A: Side;
    B: Side;
    SA: SurfaceEval;
    SB: SurfaceEval;
    tol: number;
    scale: number;
}

const coord = (x: X4, i: number): number => (i === 0 ? x.u : i === 1 ? x.v : i === 2 ? x.s : x.t);
function withCoord(x: X4, i: number, val: number): X4 {
    const y = { u: x.u, v: x.v, s: x.s, t: x.t };
    if (i === 0) y.u = val; else if (i === 1) y.v = val; else if (i === 2) y.s = val; else y.t = val;
    return y;
}

/** Both surfaces read at `x`, into `out` when given (the same values, no new vectors). */
function evAt(cx: MarchCtx, x: X4, out: Ev = evInto()): Ev {
    const ua = cx.A.wrapU(x.u), sb = cx.B.wrapU(x.s);
    surfacePartialsInto(cx.SA, ua, x.v, out.su, out.sv); surfacePartialsInto(cx.SB, sb, x.t, out.ss, out.st);
    surfacePointInto(cx.SA, ua, x.v, out.PA); surfacePointInto(cx.SB, sb, x.t, out.PB);
    return out;
}

/** Bounds of coordinate `i`, or `null` when it wraps. */
function bounds(cx: MarchCtx, i: number): [number, number] | null {
    const S = i < 2 ? cx.SA : cx.SB;
    if (i % 2 === 0) return S.closedU ? null : [S.u0, S.u1];
    return [S.v0, S.v1];
}

function width(cx: MarchCtx, i: number): number {
    const S = i < 2 ? cx.SA : cx.SB;
    return i % 2 === 0 ? S.u1 - S.u0 : S.v1 - S.v0;
}

function inDomains(cx: MarchCtx, x: X4, slack: number): boolean {
    // `bounds` read in place: no pair per coordinate per Newton step.
    for (let i = 0; i < 4; i++) {
        const S = i < 2 ? cx.SA : cx.SB;
        const even = i % 2 === 0;
        if (even && S.closedU) continue;
        const lo = even ? S.u0 : S.v0, hi = even ? S.u1 : S.v1;
        const w = slack * width(cx, i), c = coord(x, i);
        if (c < lo - w || c > hi + w) return false;
    }
    return true;
}

function clampDomains(cx: MarchCtx, x: X4): X4 {
    let y = x;
    for (let i = 0; i < 4; i++) {
        const b = bounds(cx, i);
        if (b) y = withCoord(y, i, Math.min(b[1], Math.max(b[0], coord(y, i))));
    }
    return y;
}

function sinAt(e: Ev): number {
    const na = e.su.clone().cross(e.sv), nb = e.ss.clone().cross(e.st);
    const l = na.length() * nb.length();
    return l > 0 ? na.cross(nb).length() / l : 0;
}

/** Newton on both surfaces: `F = 0` plus `T·(S_A − P0) = 0`, or with coordinate `fix` held. */
function newton(
    cx: MarchCtx, x0: X4, constraint: { T: Vector3; P0: Vector3 } | { fix: number },
): { x: X4; P: Vector3; res: number } | null {
    let x = x0;
    for (let it = 0; it < 40; it++) {
        const e = evAt(cx, x);
        const { step, idx } = newtonStep(e, constraint);
        if (!step) return null;
        let done = true;
        for (let k = 0; k < idx.length; k++) {
            const i = idx[k];
            x = withCoord(x, i, coord(x, i) - step[k]);
            if (Math.abs(step[k]) > EPS4 * (width(cx, i) + Math.abs(coord(x, i)))) done = false;
        }
        if (!(Number.isFinite(x.u) && Number.isFinite(x.v) && Number.isFinite(x.s) && Number.isFinite(x.t))) return null;
        if (!inDomains(cx, x, 1)) return null; // Run off its domains: a rational rail read far out divides by zero (t ≈ −1e25, ABC push fuse).
        if (done) break;
    }
    // Only the points: the partials of a wall read through its rails are the most of a read (finite differences of the rails' solves).
    const PA = cx.SA.point(cx.A.wrapU(x.u), x.v), PB = cx.SB.point(cx.B.wrapU(x.s), x.t);
    return { x, P: PA, res: PA.distanceTo(PB) };
}

/** Levenberg–Marquardt on `min |F|²`, minimum-norm steps, clamped to the domains. Stalled on the clamp (the curve
 *  crosses the face only near its domain's edge; ABC 00074564: a cutter's wall clipping a fillet's corner): again with
 *  each coordinate held at the bound it is pushed against, onto that edge; kept only as a crossing on ONE domain edge
 *  (two is a corner both faces share, as on a sphere's seam; none, a pole's fold). */
function seedSolve(cx: MarchCtx, x0: X4): { x: X4; res: number } {
    const free = lmSolve(cx, clampDomains(cx, x0), false);
    if (free.res <= cx.tol) return free;
    const held = lmSolve(cx, free.x, true), onEdges = [0, 1, 2, 3].filter((i) => bounds(cx, i)?.includes(coord(held.x, i))).length;
    return held.res <= cx.tol && onEdges === 1 && sinAt(evAt(cx, held.x)) > TANGENT_SIN ? held : free;
}

function lmSolve(cx: MarchCtx, x0: X4, holdAtBounds: boolean): { x: X4; res: number } {
    // Levenberg–Marquardt in scratch taken for this solve (a solve nested in a read takes its own): no allocation a step.
    const sc = lmScratchTake();
    try { return lmSolveIn(cx, x0, holdAtBounds, sc); } finally { lmScratchGive(sc); }
}
function lmSolveIn(cx: MarchCtx, x0: X4, holdAtBounds: boolean, { evs, J, JJ, y, dx }: LmScratch): { x: X4; res: number } {
    let x = x0, e = evAt(cx, x, evs[0]), f = e.PA.distanceTo(e.PB), mu = -1;
    const stop = EPS4 * cx.scale, held = [false, false, false, false];
    for (let it = 0; it < 80 && f > stop; it++) {
        const f0 = e.PA.x - e.PB.x, f1 = e.PA.y - e.PB.y, f2 = e.PA.z - e.PB.z;
        lmNormals(e.su, e.sv, e.ss, e.st, held, J, JJ);
        if (mu < 0) mu = DAMPING * (JJ[0] + JJ[4] + JJ[8]);
        let moved = false;
        for (let k = 0; k < 12; k++) {
            if (!lmDirectionInto(J, JJ, mu, f0, f1, f2, y, dx)) { mu *= 4; continue; }
            const raw = { u: x.u - dx[0], v: x.v - dx[1], s: x.s - dx[2], t: x.t - dx[3] };
            let push = false;
            if (holdAtBounds) for (let i = 0; i < 4; i++) if (!held[i] && atBoundPushedOut(cx, x, raw, i)) held[i] = push = true;
            if (push) { moved = true; break; }
            const xn = clampDomains(cx, raw), en = evAt(cx, xn, e === evs[0] ? evs[1] : evs[0]), fn = en.PA.distanceTo(en.PB);
            if (fn < f) { x = xn; e = en; f = fn; mu /= 4; moved = true; break; }
            mu *= 4;
        }
        if (!moved || held.every(Boolean)) break;
    }
    return { x, res: f };
}

/** Is coordinate `i` of `x` on a bound of its domain, with `next` past it? */
function atBoundPushedOut(cx: MarchCtx, x: X4, next: X4, i: number): boolean {
    const b = bounds(cx, i), c = coord(x, i), n = coord(next, i);
    return !!b && ((c <= b[0] && n < b[0]) || (c >= b[1] && n > b[1]));
}

/** The unit tangent of the shared curve, or `null` where the surfaces are tangent. */
function tangentOf(e: Ev): Vector3 | null {
    const na = e.su.clone().cross(e.sv), nb = e.ss.clone().cross(e.st);
    const T = na.clone().cross(nb);
    const l = na.length() * nb.length();
    if (!(l > 0) || !(T.length() > TANGENT_SIN * l)) return null;
    return T.normalize();
}

/** Parameter steps that move both surfaces by `D` (least squares on each). */
function paramStep(e: Ev, D: Vector3): number[] {
    const two = (a: Vector3, b: Vector3): [number, number] => {
        const a11 = a.dot(a), a12 = a.dot(b), a22 = b.dot(b), b1 = a.dot(D), b2 = b.dot(D);
        const det = a11 * a22 - a12 * a12;
        if (!(Math.abs(det) > 0)) return [0, 0];
        return [(b1 * a22 - b2 * a12) / det, (a11 * b2 - a12 * b1) / det];
    };
    return [...two(e.su, e.sv), ...two(e.ss, e.st)];
}

type EndKind = 'boundary' | 'tangent' | 'closed' | 'stalled';
interface Walk { nodes: Node4[]; end: EndKind }

function node(x: X4, P: Vector3): Node4 { return { u: x.u, v: x.v, s: x.s, t: x.t, P }; }

/** Where the step from `x` to `x1` leaves a domain: that coordinate held at its bound. */
function boundaryEnd(cx: MarchCtx, x: X4, x1: X4, nearer = false): Node4 | 'nearer' | null {
    let best: { i: number; lam: number; bound: number } | null = null;
    for (let i = 0; i < 4; i++) {
        const b = bounds(cx, i);
        if (!b) continue;
        const c0 = coord(x, i), c1 = coord(x1, i);
        for (const bound of b) {
            if ((bound === b[0] && c1 < bound) || (bound === b[1] && c1 > bound)) {
                const lam = c1 !== c0 ? (bound - c0) / (c1 - c0) : 0;
                if (!best || lam < best.lam) best = { i, lam, bound };
            }
        }
    }
    if (!best) return null;
    // Solved from the step's crossing and from points before it: where the curve dips past the bound and back, the crossing can fall to the dip's far root; the first ahead along the step, if another point, is the curve's; and where the crossing's own solve fails (a curve along the bound), an earlier start's root ends the walk (fuzz hunt fb9ff3ce53).
    const p0 = evAt(cx, x).PA, d1 = evAt(cx, x1).PA.sub(p0), ahead = (q: { P: Vector3 }) => q.P.clone().sub(p0).dot(d1), at = (l: number) => ({ u: x.u + l * (x1.u - x.u), v: x.v + l * (x1.v - x.v), s: x.s + l * (x1.s - x.s), t: x.t + l * (x1.t - x.t) });
    const roots = [1, 0.75, 0.5, 0.25].map((f) => newton(cx, withCoord(at(best.lam * f), best.i, best.bound), { fix: best.i })).map((q) => (q && q.res <= cx.tol && inDomains(cx, q.x, PARAM_EPS) ? q : null));
    const first = roots.find((q) => !!q), r = first && roots.filter((q): q is NonNullable<typeof q> => !!q && ahead(q) >= 0 && q.P.distanceTo(first.P) > Math.sqrt(cx.tol * cx.scale)).reduce((m, q) => (ahead(q) < ahead(m) ? q : m), first);
    if (!r) return null;
    // A long last span must run along the curve, or Newton-Raphson reached another root on the bound (across a cylinder's seam, 64 degrees off the curve: fuzz hunt fb9ff3ce53), while the walk can still step nearer (a root far past the step, as between nearly tangent lofts, is left as it was).
    const d = r.P.clone().sub(p0), turned = (y: X4) => { const T = tangentOf(evAt(cx, y)); return !!T && Math.abs(T.dot(d)) < MAX_TURN_COS * d.length(); };
    if (nearer && d.length() > STEP_FRACTION * cx.scale / 8 && d.length() <= 2 * p0.distanceTo(evAt(cx, x1).PA) && (turned(x) || turned(r.x))) return 'nearer';
    const y = clampDomains(cx, r.x);
    return node(y, evAt(cx, y).PA);
}

function walk(cx: MarchCtx, seed: Node4, dir: 1 | -1): Walk {
    const nodes: Node4[] = [seed];
    let x: X4 = seed;
    let e = evAt(cx, x);
    const T0 = tangentOf(e);
    if (!T0) return { nodes, end: 'tangent' };
    let T = T0.multiplyScalar(dir);
    const Tstart = T.clone();
    const hMax = STEP_FRACTION * cx.scale, hMin = 64 * cx.tol;
    let h = hMax, hCap = hMax;
    for (let step = 0; step < STEP_BUDGET; step++) {
        const P = nodes[nodes.length - 1].P;
        if (nodes.length >= 4) {
            const back = seed.P.clone().sub(P);
            if (back.length() <= 1.5 * h && back.dot(T) > 0 && T.dot(Tstart) > 0) {
                // The start again, its wrapping parameters carried on from the last node.
                const last = nodes[nodes.length - 1];
                const carry = (i: number, a: number, b: number) => {
                    if (bounds(cx, i)) return a;
                    const w = width(cx, i);
                    return a + w * Math.round((b - a) / w);
                };
                nodes.push({
                    u: carry(0, seed.u, last.u), v: seed.v, s: carry(2, seed.s, last.s), t: seed.t, P: seed.P.clone(),
                });
                return { nodes, end: 'closed' };
            }
        }
        const dp = paramStep(e, T.clone().multiplyScalar(h));
        const x1: X4 = { u: x.u + dp[0], v: x.v + dp[1], s: x.s + dp[2], t: x.t + dp[3] };
        const r = newton(cx, x1, { T, P0: P.clone().addScaledVector(T, h) });
        let ok = !!r && r.res <= cx.tol;
        let e1: Ev | null = null, T1: Vector3 | null = null;
        if (ok && r) {
            e1 = evAt(cx, r.x);
            T1 = tangentOf(e1);
            if (T1 && T1.dot(T) < 0) T1.negate();
            const dist = r.P.distanceTo(P);
            ok = dist <= 2 * h && dist >= h / 4 && (!T1 || (T1.dot(T) >= MAX_TURN_COS && r.P.clone().sub(P).angleTo(T) <= Math.max(T1.angleTo(T), MAX_TURN / 4))); // the chord leans off the tangent by half its turn on a smooth step, far more onto a branch beside (fuzz hunt fb9ff3ce53)
        }
        if (!ok || !r || !e1) {
            h /= 2;
            const b = h < hMin && !inDomains(cx, x1, 0) ? boundaryEnd(cx, x, x1) : null; // stalled past a bound (an evaluator held at its edge has no root there): end on it
            if (b && b !== 'nearer') { nodes.push(b); return { nodes, end: 'boundary' }; }
            if (h < hMin) return { nodes, end: 'stalled' };
            continue;
        }
        if (!inDomains(cx, r.x, 0)) {
            const b0 = boundaryEnd(cx, x, r.x, h / 2 >= hMin), b = b0 && b0 !== 'nearer' && h / 2 >= hMin && b0.P.distanceTo(P) < hMin ? 'nearer' : b0; // an end where the walk stands: the step passed a stretch inside and out again (fuzz hunt fb9ff3ce53)
            if (b && b !== 'nearer') { nodes.push(b); return { nodes, end: 'boundary' }; }
            h /= 2; if (b === 'nearer') hCap = h; // held: the walk steps nearer the bound
            if (h < hMin) return { nodes, end: 'stalled' };
            continue;
        }
        nodes.push(node(r.x, r.P));
        if (!T1) { // Tangent short of a rim both faces hold (lofts on one base circle are tangent where their other curve meets it; fuzz hunt fb9ff3ce53): stepped on to that bound, within a longest step, a point both surfaces hold there ends it.
            let k = Infinity;
            for (let i = 0; i < 4; i++) { const b = bounds(cx, i), c0 = coord(x, i), c1 = coord(r.x, i); if (b && c1 !== c0) for (const q of b.map((bd) => (bd - c1) / (c1 - c0))) if (q > 0) k = Math.min(k, q); }
            const y = k * r.P.distanceTo(P) <= hMax ? clampDomains(cx, { u: r.x.u + k * (r.x.u - x.u), v: r.x.v + k * (r.x.v - x.v), s: r.x.s + k * (r.x.s - x.s), t: r.x.t + k * (r.x.t - x.t) }) : null, ey = y && evAt(cx, y);
            const onBoth = (y: X4) => [[0, 1], [2, 3]].every((is) => is.some((i) => bounds(cx, i)?.includes(coord(y, i)))); // a rim both faces hold
            const ends = !!y && !!ey && ey.PA.distanceTo(ey.PB) <= cx.tol && onBoth(y);
            if (ends) nodes.push(node(y, ey.PA.clone()));
            return { nodes, end: ends ? 'boundary' : 'tangent' };
        }
        x = r.x; e = e1; T = T1;
        h = Math.min(hCap, h * 1.6);
    }
    return { nodes, end: 'stalled' };
}

interface Branch { nodes: Node4[]; closed: boolean; ends: [EndKind, EndKind] | null }

function traceBranch(cx: MarchCtx, seed: Node4): Branch {
    const fwd = walk(cx, seed, 1);
    if (fwd.end === 'closed') return { nodes: fwd.nodes, closed: true, ends: null };
    const bwd = walk(cx, seed, -1);
    return { nodes: [...bwd.nodes.slice(1).reverse(), ...fwd.nodes], closed: false, ends: [bwd.end, fwd.end] };
}

function distanceToBranches(p: Vector3, branches: readonly Branch[]): number {
    let d = Infinity;
    for (const b of branches) {
        const n = b.nodes;
        if (n.length === 1) d = Math.min(d, p.distanceTo(n[0].P));
        for (let i = 0; i + 1 < n.length; i++) d = Math.min(d, segDistance(p, n[i].P, n[i + 1].P));
    }
    return d;
}

/** The marched branch as a source: `s` by chord length, Newton back onto both surfaces between nodes. */
function marchedSource(cx: MarchCtx, b: Branch, certified: boolean): Source {
    const n = b.nodes;
    const cum = [0];
    for (let i = 1; i < n.length; i++) cum.push(cum[i - 1] + n[i].P.distanceTo(n[i - 1].P));
    const total = cum[cum.length - 1] || 1;
    const at = memo((s: number): Node4 => {
        const x = Math.min(1, Math.max(0, s)) * total;
        let i = 1;
        while (i < cum.length - 1 && cum[i] < x) i++;
        const seg = cum[i] - cum[i - 1];
        const lam = seg > 0 ? (x - cum[i - 1]) / seg : 0;
        if (lam <= 0 || !(seg > cx.tol)) return lam < 0.5 ? n[i - 1] : n[i]; // a span within tol: its chord's direction is rounding (ABC 00068453)
        if (lam >= 1) return n[i];
        const a = n[i - 1], c = n[i];
        const xi = { u: a.u + lam * (c.u - a.u), v: a.v + lam * (c.v - a.v), s: a.s + lam * (c.s - a.s), t: a.t + lam * (c.t - a.t) };
        const T = c.P.clone().sub(a.P).normalize();
        const r = newton(cx, xi, { T, P0: a.P.clone().lerp(c.P, lam) });
        return r && r.res <= cx.tol ? node(r.x, r.P) : (lam < 0.5 ? a : c);
    });
    const nodes = n.map((p): [number, number, number, number] => [p.u, p.v, p.s, p.t]);
    return {
        point: (s) => at(s).P.clone(),
        qA: (s) => { const p = at(s); return [cx.A.wrapU(p.u), p.v]; },
        qB: (s) => { const p = at(s); return [cx.B.wrapU(p.s), p.t]; },
        closed: b.closed,
        certified,
        tangent: b.ends ? b.ends.includes('tangent') || undefined : undefined,
        form: (a, c) => ({ kind: 'marched', nodes, s0: a, s1: c }),
    };
}

interface SeedResult {
    branches: Branch[];
    contacts: Node4[];
    coincident: boolean;
    certified: boolean;
}

/**
 * The seeded march. `traceBranches = false` only looks for touches (the
 * rail-pair path, whose crossings ADR-106 has traced), treating the
 * given curves as known. `fine` seeds at that size instead of the pair's
 * scale and keeps only crossings: branches that close or end on a
 * boundary at both ends (`solveMarch`).
 */
function seededMarch(cx: MarchCtx, traceBranches: boolean, known: readonly Vector3[][] = [], fine?: number): SeedResult {
    const branches: Branch[] = [];
    const knownBranches: Branch[] = known.map((pts) => ({ nodes: pts.map((P) => ({ u: 0, v: 0, s: 0, t: 0, P })), closed: false, ends: null }));
    const contacts: Node4[] = [];
    const dropped: Branch[] = []; // traced from a fine seed and no crossing: not traced again from the next seed on it
    const merge = MERGE_REL * cx.scale;
    let certified = false;
    for (let level = 0; level < SEED_LEVELS.length; level++) {
        const L = (fine ?? cx.scale) / SEED_LEVELS[level];
        let added = false;
        const { leaves, exhausted } = seedLeaves(cx.SA, cx.SB, cx.tol, L);
        for (const [a, b] of leaves) {
            const center = boxCenter(a.box).add(boxCenter(b.box)).multiplyScalar(0.5);
            const all = [...branches, ...knownBranches];
            if (distanceToBranches(center, all) <= L / 2) continue;
            if (contacts.some((c) => c.P.distanceTo(center) <= L / 2)) continue;
            const sd = seedSolve(cx, { u: (a.u0 + a.u1) / 2, v: (a.v0 + a.v1) / 2, s: (b.u0 + b.u1) / 2, t: (b.v0 + b.v1) / 2 });
            if (!(sd.res <= cx.tol) || !inDomains(cx, sd.x, PARAM_EPS)) continue;
            const e = evAt(cx, sd.x);
            const sin = sinAt(e);
            const x = sd.x;
            // On a touch the solve converges onto the contact, halving the gap
            // each step, so its normals come out parallel; on a crossing it
            // converges onto the curve, where they are not.
            const contact = sin <= TANGENT_SIN;
            const P = evAt(cx, x).PA;
            if (contact && fine) { if (coincidentAt(cx, x)) return { branches, contacts, coincident: true, certified: true }; continue; }
            if (contact) {
                if (distanceToBranches(P, all) <= L / 4) continue;
                if (contacts.some((c) => c.P.distanceTo(P) <= merge)) continue;
                if (coincidentAt(cx, x)) return { branches, contacts, coincident: true, certified: true };
                contacts.push(node(x, P));
                added = true;
                continue;
            }
            if (!traceBranches) continue;
            if (distanceToBranches(P, all) <= L / 4 || distanceToBranches(P, dropped) <= L / 4) continue;
            const br = traceBranch(cx, node(x, P));
            const far = br.nodes.length >= 2 && br.nodes[0].P.distanceTo(br.nodes[br.nodes.length - 1].P) > L;
            const crossing = br.closed || (far && br.ends?.every((k) => k === 'boundary'));
            if (fine && !(crossing && br.nodes.every((n) => sinAt(evAt(cx, n)) >= FINE_CROSSING_SIN))) { dropped.push(br); continue; }
            if (br.nodes.length < 2) {
                if (!contacts.some((c) => c.P.distanceTo(P) <= merge)) { contacts.push(node(x, P)); added = true; }
                continue;
            }
            branches.push(br);
            added = true;
        }
        if (level > 0 && !added && !exhausted) { certified = true; break; }
    }
    // A contact on a branch traced after it is part of that branch.
    const kept = contacts.filter((c) => distanceToBranches(c.P, branches) > MERGE_REL * cx.scale);
    const stalled = branches.some((b) => b.ends?.includes('stalled'));
    return { branches, contacts: kept, coincident: false, certified: certified && !stalled };
}

/**
 * Does a neighborhood of `x` lie on both surfaces? Points a 64th of A's domain away, projected onto B; one
 * falling off B's domain says nothing (a wall narrower than that step on a patch it lies on: ABC 00069438).
 * With fewer than two said, the same from B onto A.
 */
function coincidentAt(cx: MarchCtx, x: X4): boolean {
    const probe = (S: SurfaceEval, T: SurfaceEval, wrapS: (u: number) => number, at: [number, number], seed: [number, number]): number => {
        const du = (S.u1 - S.u0) / 64, dv = (S.v1 - S.v0) / 64;
        const eu = PARAM_RESOLUTION * (T.u1 - T.u0), ev = PARAM_RESOLUTION * (T.v1 - T.v0);
        const inT = (u: number, v: number) => (T.closedU || (u > T.u0 + eu && u < T.u1 - eu)) && v > T.v0 + ev && v < T.v1 - ev;
        let checked = 0;
        for (const [a, b] of [[du, 0], [-du, 0], [0, dv], [0, -dv]]) {
            const u = at[0] + a, v = at[1] + b;
            if ((!S.closedU && (u < S.u0 || u > S.u1)) || v < S.v0 || v > S.v1) continue;
            const q = projectToSurface(T, S.point(wrapS(u), v), { u: seed[0], v: seed[1] });
            if (!inT(q.u, q.v)) continue;
            if (q.dist > cx.tol) return -1;
            checked++;
        }
        return checked;
    };
    const fromA = probe(cx.SA, cx.SB, cx.A.wrapU, [x.u, x.v], [x.s, x.t]);
    if (fromA === -1) return false;
    if (fromA >= 2) return true;
    return probe(cx.SB, cx.SA, cx.B.wrapU, [x.s, x.t], [x.u, x.v]) >= 2;
}

function contactRecords(cx: MarchCtx, nodes: readonly Node4[]): FaceFaceContact[] {
    const out: FaceFaceContact[] = [];
    for (const k of nodes) {
        const qa: P2 = [cx.A.wrapU(k.u), k.v], qb: P2 = [cx.B.wrapU(k.s), k.t];
        if (!cx.A.inside(qa) || !cx.B.inside(qb)) continue;
        out.push({ point: k.P.clone(), uvA: cx.A.report(k.P, qa), uvB: cx.B.report(k.P, qb), tangent: true });
    }
    return out;
}

/** Touches between two rail pairs whose crossings ADR-106 has traced. */
function contactScan(cx: MarchCtx, curves: readonly FaceFaceCurve[]): { contacts: FaceFaceContact[]; certified: boolean } {
    const known = curves.map((c) => Array.from({ length: 33 }, (_, i) => c.point(i / 32)));
    const r = seededMarch(cx, false, known);
    return { contacts: contactRecords(cx, r.contacts), certified: r.certified };
}

function solveMarch(cx: MarchCtx): Answer {
    const oneSurface = (): Answer => ({ curves: [], contacts: [], overlap: buildOverlap(cx.A, cx.B, cx.tol), method: 'march', certified: true });
    const r = seededMarch(cx, true);
    if (r.coincident) return oneSurface();
    const curves: FaceFaceCurve[] = [];
    const emitAll = (branches: readonly Branch[]) => {
        for (const b of branches) {
            const src = marchedSource(cx, offSharedEdge({ S: cx.SA, wrapU: cx.A.wrapU }, { S: cx.SB, wrapU: cx.B.wrapU }, b, cx.tol), r.certified);
            curves.push(...emit(cx.A, cx.B, src, boundaryTracks(cx.A, cx.B, src, cx.tol), cx.tol));
        }
    };
    emitAll(r.branches);
    // Where the surfaces meet over a box much smaller than the pair's scale, the levels can step over a crossing
    // that size (ABC 00079111: a push cutter's rounded floor dips below a 15 cm rod in loops 2 mm long, one found),
    // or over a face lying on the other (ABC 00062180: a wall band 1.5e-5 wide on a cutter wall). Seeded again at the
    // meeting's size: crossings, and one surface, but no touch (near one the seeds trace hairpins: ABC 00067529).
    const finer = finerSeedSize(cx.SA, cx.SB, cx.tol, cx.scale, r.branches.length > 0);
    if (finer !== null && r.contacts.length === 0 && !curves.some((c) => c.tangent)) {
        const fine = seededMarch(cx, true, r.branches.map((b) => b.nodes.map((n) => n.P)), finer);
        if (fine.coincident) return oneSurface();
        emitAll(fine.branches);
    }
    return { curves, contacts: contactRecords(cx, r.contacts), overlap: null, method: 'march', certified: r.certified };
}

// ─── The entry point ─────────────────────────────────────────────────

/**
 * Where face `f` (A) meets face `g` (B), ADR-108 K3.2. See the module doc
 * for the methods, the clip, the overlap and the tolerance.
 * @internal
 */
export function faceFaceCurvesNow(f: Face, g: Face, opts: FaceFaceCurvesOptions = {}): FaceFaceIntersection {
    const was = overlapExistsOnly;
    overlapExistsOnly = opts.overlap === 'exists';
    try { return faceFaceCurvesRead(f, g, opts); } finally { overlapExistsOnly = was; }
}

/**
 * While set (`opts.overlap: 'exists'`), an overlap's boundary is read only
 * until its first piece: a caller asking only whether two faces overlap.
 */
let overlapExistsOnly = false;

function faceFaceCurvesRead(f: Face, g: Face, opts: FaceFaceCurvesOptions): FaceFaceIntersection {
    const counter: EvaluationCounter = { n: 0 };
    return withEvaluationCounter(counter, () => faceFaceCurvesCounted(f, g, opts, counter));
}

function faceFaceCurvesCounted(f: Face, g: Face, opts: FaceFaceCurvesOptions, counter: EvaluationCounter): FaceFaceIntersection {
    const stats = { residuals: 0 };
    const ma = cachedFaceModel(f, { faces: opts.faces }, faceModel, true);
    if (typeof ma === 'string') return { kind: 'refused', reason: 'surface-unresolved', message: ma, face: 'A' };
    const mb = cachedFaceModel(g, { faces: opts.faces }, faceModel, true);
    if (typeof mb === 'string') return { kind: 'refused', reason: 'surface-unresolved', message: mb, face: 'B' };
    const A = makeSide(countedFaceModel(ma), f.surface.kind, ma);
    const B = makeSide(countedFaceModel(mb), g.surface.kind, mb);
    const scale = Math.max(A.scale, B.scale, TINY);
    const tol = opts.tol ?? INCIDENCE_REL * scale;
    let out: Answer;
    if (A.plane) out = solveFlat(A, B, true, tol);
    else if (B.plane) out = solveFlat(A, B, false, tol);
    else if (oneSphereOrTorus(A.m, B.m, tol)) out = { curves: [], contacts: [], overlap: buildOverlap(A, B, tol), method: 'march', certified: true }; // one surface: the overlap
    else {
        const cx: MarchCtx = { A, B, SA: A.surf!, SB: B.surf!, tol, scale };
        out = solveSections(A, B, coaxialParallels(A.m, B.m, tol), tol, !!A.m.grid) ?? solveRails(A, B, tol, stats, cx) ?? solveMarch(cx);
    }
    return {
        kind: 'intersection', ...out,
        unreadableLoops: ma.unreadable + mb.unreadable,
        evaluations: counter.n,
        ruledResiduals: stats.residuals,
    };
}

/**
 * The solver the eager seam registers.
 * @internal
 */
export const FACE_INTERSECTION_SOLVER: FaceIntersectionSolver = {
    intersect: (f, g, opts) => faceFaceCurvesNow(f, g, opts),
};

registerFaceIntersectionSolver(FACE_INTERSECTION_SOLVER);
