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
import { boxDiag, projectFromCoarseSeed, projectToSurface, type SurfaceEval } from './CurveSurfaceSolve';
import { faceModel, toFrame, type FaceModel, type PlaneModel } from './CurveSurfaceIntersection';
import { changesBesideCuts, splitStretch } from './StretchSplit';
import { cachedFaceModel } from './FaceModelCache';
import { piecePoint, regionContains, regionLineClip, regionLineCrossings, type P2 } from './FaceTrimRegion';
import { pointLike, segDistance2 } from './CurveExtent';
import { intersectPlaneFaceModel } from './PlaneFaceIntersection';
import { circleCornerEnds } from './SphereTorusSection';
import { TANGENT_SIN, PARAM_EPS, betweenNodes, coord, evAt, inDomains, node, seedSolve, sinAt, traceBranch, type Branch, type MarchPair, type Node4 } from './FaceMarch';
import { endOnRim, straysFromRim, settleRimEnds, tangentReach } from './FaceMarchRim';
import { coaxialParallels, offSection, offSurfaceTracks, oneSphereOrTorus, revolutionCoords } from './CoaxialRevolution';
import { equalCylinderPlanes } from './EqualCylinders';
import { keepsClearOf } from './OverlapCurveReach';
import { trackCuts, trigTrackOf, type Track } from './TrackCuts';
import { countedFaceModel, withEvaluationCounter, type EvaluationCounter } from './CountedFaceModel';
import { offSharedEdge } from './SharedEdgeRun';
import { FINE_CROSSING_SIN, boxCenter, coincidentAt, distanceToBranches, finerSeeding, seedLeaves, type FineSeeding } from './MarchSeeds';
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
import { FLOAT64_EPSILON, TINY, UNIT_ZERO } from './tolerances/basis';

// ─── Constants ───────────────────────────────────────────────────────

const INCIDENCE_REL = TOLERANCES.railSurfaceIncidenceRel;
const MERGE_REL = TOLERANCES.curveSurfaceTangentMergeRel;
/** Seed leaf sizes, as fractions `1/R` of the pair's scale. */
const SEED_LEVELS = [8, 16, 32, 64];
/** Samples of a piece for the tangent flag and the clip guard. */
const CHECK_SAMPLES = 8;
/** How near an end of a track's parameter (a unit-order value from arithmetic) a cut is that end. */
const END_CUT = UNIT_ZERO;

const DAMPING = TOLERANCES.curveSurfaceDamping;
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

/** The pair's outlines as the march reads them (`MarchPair`). */
function outlinesOf(A: Side, B: Side, tol: number, scale: number): Pick<MarchCtx, 'onOutline' | 'nearOutline'> {
    const within = (band: number) => [nearBoundary(A, band), nearBoundary(B, band)] as const;
    return { onOutline: within(tol), nearOutline: within(tangentReach({ tol, scale })) };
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
    if (sampled) cuts.push(...changesBesideCuts(cuts, inside), ...splitStretch(0, 1, null, inside).slice(1).map((p) => p.s0));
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

/** A march of two faces' surfaces. */
interface MarchCtx extends MarchPair { A: Side; B: Side }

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
        return betweenNodes(cx, a, c, lam) ?? (lam < 0.5 ? a : c);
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
function seededMarch(cx: MarchCtx, traceBranches: boolean, known: readonly Vector3[][] = [], fine: FineSeeding | null = null): SeedResult {
    const branches: Branch[] = [];
    const knownBranches: Branch[] = known.map((pts) => ({ nodes: pts.map((P) => ({ u: 0, v: 0, s: 0, t: 0, P })), closed: false, ends: null }));
    const contacts: Node4[] = [];
    const dropped: Branch[] = []; // traced and no crossing: not traced again from the next seed on it
    const merge = MERGE_REL * cx.scale;
    let certified = false;
    for (let level = 0; level < SEED_LEVELS.length; level++) {
        const L = (fine?.size ?? cx.scale) / SEED_LEVELS[level];
        let added = false;
        const { leaves, exhausted } = seedLeaves(cx.SA, cx.SB, cx.tol, L, fine?.sections);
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
            const start = node(x, P), traced = traceBranch(cx, start), br = settleRimEnds(cx, traced);
            const far = br.nodes.length >= 2 && br.nodes[0].P.distanceTo(br.nodes[br.nodes.length - 1].P) > L;
            const crossing = br.closed || (far && br.ends?.every((k) => k === 'boundary'));
            if (fine && !(crossing && br.nodes.every((n) => sinAt(evAt(cx, n)) >= FINE_CROSSING_SIN))) { dropped.push(br); continue; }
            if (straysFromRim(cx, start, traced)) { dropped.push({ nodes: [start], closed: false, ends: null }); continue; }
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
    // The levels can step over a small crossing, or a face lying on the other: seeded again at the size `finerSeeding`
    // gives. Crossings, and one surface, but no touch (near one the seeds trace hairpins: ABC 00067529).
    const finer = finerSeeding(cx.SA, cx.SB, cx.tol, cx.scale, r.branches.length > 0);
    if (finer !== null && r.contacts.length === 0 && !curves.some((c) => c.tangent)) {
        const fine = seededMarch(cx, true, r.branches.map((b) => b.nodes.map((n) => n.P)), finer);
        if (fine.coincident) return oneSurface();
        emitAll(fine.branches);
    }
    return { curves, contacts: contactRecords(cx, r.contacts), overlap: null, method: 'march', certified: r.certified };
}

/** The straight link between two points a hair apart, on both surfaces to the caller's band. */
function linkSource(cx: MarchCtx, a: Node4, b: Node4): Source {
    const mix = (i: number, s: number) => coord(a, i) + s * (coord(b, i) - coord(a, i)), point = (s: number) => a.P.clone().lerp(b.P, s);
    return {
        point, qA: (s) => [cx.A.wrapU(mix(0, s)), mix(1, s)], qB: (s) => [cx.B.wrapU(mix(2, s)), mix(3, s)],
        closed: false, certified: true, tangent: false, form: (s0, s1) => ({ kind: 'ruling', start: point(s0), end: point(s1) }),
    };
}

/** The first stretch of a branch clipped from the point it was traced from, in `tol`, and how much longer each next one is. */
const FIRST_STRETCH = 256, STRETCH_GROWTH = 4;

/**
 * How far `src` stays on both faces from parameter `from` toward `to`,
 * `size` its length: read in stretches growing from a hair, so that a run
 * a small part of the whole branch is not stepped over. `from` may lie
 * off a face by as much as `band`.
 */
function runFrom(cx: MarchCtx, src: Source, from: number, to: number, size: number, band: number): number {
    const dir = Math.sign(to - from);
    let at = from;
    for (let w = FIRST_STRETCH * cx.tol / size; at !== to; w *= STRETCH_GROWTH) {
        const a = at, d = dir * Math.min(w, Math.abs(to - a)), sOf = (x: number) => a + x * d;
        const part: Source = { ...src, point: (x) => src.point(sOf(x)), qA: (x) => src.qA(sOf(x)), qB: (x) => src.qB(sOf(x)) };
        const off = Math.abs(a - from) * size, run = clipTracks(boundaryTracks(cx.A, cx.B, part, cx.tol), false).find((r) => r.a === 0 || off + r.a * Math.abs(d) * size <= band);
        if (run && run.b < 1 - END_CUT) return sOf(run.b);
        if (!run && off + Math.abs(d) * size > band) return off <= band ? from : at;
        at = Math.abs(to - a) <= w ? to : a + d;
    }
    return at;
}

/** The run through one point, on both faces ({@link FaceFaceCurvesOptions.through}). */
function solveThrough(cx: MarchCtx, { point: P, band }: NonNullable<FaceFaceCurvesOptions['through']>): Answer {
    const none: Answer = { curves: [], contacts: [], overlap: null, method: 'march', certified: true };
    const a = projectToSurface(cx.SA, P), b = projectToSurface(cx.SB, P);
    const sd = seedSolve(cx, { u: a.u, v: a.v, s: b.u, t: b.v }), e = evAt(cx, sd.x);
    if (!(sd.res <= cx.tol) || !inDomains(cx, sd.x, PARAM_EPS) || sinAt(e) <= TANGENT_SIN) return none;
    let seed = node(sd.x, e.PA);
    const br = settleRimEnds(cx, traceBranch(cx, seed)), n = br.nodes;
    // Traced from a point a rounding short of an end (the seed solved onto a rim): the two are one node, and no step to read a rim by.
    for (const [end, by] of [[() => 0, 1], [() => n.length - 1, -1]] as const) while (!br.closed && n.length > 2 && n[end()].P.distanceTo(n[end() + by].P) <= cx.tol) {
        const [cut] = n.splice(end() + by, 1);
        if (cut === seed) seed = n[end()];
    }
    const last = n.length - 1;
    if (last < 1) return none;
    const start = br.closed ? 'free' : endOnRim(cx, n[1], n[0], band), end = br.closed ? 'free' : endOnRim(cx, n[last - 1], n[last], band);
    if (!start || !end) return none;
    if (start !== 'free') n[0] = start.from;
    if (end !== 'free') n[last] = end.from;
    const cum = [0];
    for (let i = 1; i <= last; i++) cum.push(cum[i - 1] + n[i].P.distanceTo(n[i - 1].P));
    // A branch that stays within the tolerance of its seed (its nodes all one point) has no run: and its
    // parameters, read per unit of its length, would be NaN, on which `runFrom` never reaches its end.
    const size = cum[last];
    if (!(size > cx.tol)) return none;
    const src = marchedSource(cx, br, true), s0 = cum[Math.max(0, n.indexOf(seed))] / size;
    const lo = runFrom(cx, src, s0, 0, size, band), hi = runFrom(cx, src, s0, 1, size, band);
    const all = (x: Source) => emit(cx.A, cx.B, x, [], cx.tol);
    const curves = (hi - lo) * size > cx.tol ? emit(cx.A, cx.B, src, [], cx.tol, () => ({ a: lo, b: hi })) : [];
    // On to the rim, where the run reaches the end short of it.
    if (start !== 'free' && lo === 0) curves.push(...all(linkSource(cx, start.from, start.to)));
    if (end !== 'free' && hi === 1) curves.push(...all(linkSource(cx, end.from, end.to)));
    return { ...none, curves };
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
    if (opts.through) out = A.surf && B.surf ? solveThrough({ A, B, SA: A.surf, SB: B.surf, tol, scale, ...outlinesOf(A, B, tol, scale) }, opts.through) : { curves: [], contacts: [], overlap: null, method: 'march', certified: true };
    else if (A.plane) out = solveFlat(A, B, true, tol);
    else if (B.plane) out = solveFlat(A, B, false, tol);
    else if (oneSphereOrTorus(A.m, B.m, tol)) out = { curves: [], contacts: [], overlap: buildOverlap(A, B, tol), method: 'march', certified: true }; // one surface: the overlap
    else {
        const cx: MarchCtx = { A, B, SA: A.surf!, SB: B.surf!, tol, scale, ...outlinesOf(A, B, tol, scale) };
        out = solveSections(A, B, coaxialParallels(A.m, B.m, tol), tol, !!A.m.grid) ?? solveRails(A, B, tol, stats, cx) ?? solveSections(A, B, coaxialParallels(A.m, B.m, tol, true), tol) ?? solveMarch(cx);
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
