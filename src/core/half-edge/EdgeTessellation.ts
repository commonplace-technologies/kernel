/**
 * Phase 6 — Edge tessellation utilities for the renderer.
 *
 * Walks half-edges (straight or curved) and produces a polyline
 * representation suitable for line rendering and earcut face
 * triangulation. Arc edges are tessellated adaptively from a max
 * chordal-deviation tolerance; straight edges produce just their two
 * endpoints.
 *
 * Direction matters: for any half-edge `he`, this returns points
 * traversing from `he`'s origin (`he.twin.vertex`) to its destination
 * (`he.vertex`), regardless of which side of the twin pair owns the
 * "forward" arc parameterization (t=0→1).
 */
import { rowEdgeHalfPointsAt, rowEdgePolyline } from './RowEdge';
import { edgeStoresRadialRing } from './RadialRingCore';
import { railHostOf } from './RailHostView';
import { loopWindingVector } from './LoopWinding';
import { holeAnchoredSense } from './SelfLoopHoleSense';
import { checkedSense, registerSenseDerivation } from './SelfLoopSense';
import { Vector3 } from 'three';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import type { HalfEdge, Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import type { ArcCurve, EllipseCurve, SurfaceTrim } from './EdgeCurve';
import {
    isIntrinsicCircleTrim,
    isIntrinsicCircleUV,
    surfaceTrimHostCache,
    SurfaceTrimUnresolved,
} from './EdgeCurve';
import { developedArcImplOrNull, requireDevelopedArcImpl, selfLoopTrimForward } from './DevelopedArcCore';
import {
    surfaceIntersectionCoarseAt,
    surfaceIntersectionImplOrNull,
    surfaceIntersectionNodePoint,
    surfaceIntersectionNodePoints,
} from './SurfaceIntersectionCore';
import { patchIntersectionImplOrNull, samplePatchIntersection } from './PatchIntersectionCore';
import { pointOnArc, tessellateArcAdaptive } from '../math/ArcMath';
import { ellipseNormal, ellipseSegmentCount, pointOnEllipse, tessellateEllipseAdaptive } from '../math/EllipseMath';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { OWN_SIZE_DEVIATION, edgeDeviation, renderDeviationFor, surfaceTrimSize, type ChordDeviation } from './RenderDeviation';
import { editLane } from './EditLane';
import { isByValueSurfaceBorne, uvCurveAt } from './CurveCarrier';
import { sampleUVCurve, surfaceTrimSampleCount } from './SurfaceTrimSampling';
import { boundedSegments } from '../math/curveBudget';

export { sampleUVCurve, surfaceTrimSampleCount };

/**
 * F5b-kernel — fallback uniform-t segment count for general-degree
 * Bezier tessellation. The math substrate ships only uniform-t
 * tessellation (no adaptive sag-driven path for arbitrary degree), so
 * we pick a segment count that's safely above the visual-smoothness
 * threshold for any sensible architectural-scale curve. 64 segments is
 * over-supply for a cubic at typical zoom (the adaptive path picks
 * ~16) but cheap (O(n²) de Casteljau per sample × 64 samples) and
 * future-proof: past 64 segments needs adaptive logic the math substrate
 * lacks (ADR-009 §11 can add it if a profile shows up).
 *
 * Tied to `tessellateHalfEdge` / `sampleHalfEdgeUniform` /
 * `sampleHalfEdgeAtParameters` general-degree dispatch only — the
 * cubic adaptive paths keep their existing `maxDeviation` driver.
 */
const BEZIER_GENERAL_DEFAULT_SEGMENTS = 64;

/**
 * Deterministic forward/reverse selector for a self-loop (monogon) arc
 * half-edge — the closed-circle edge whose origin and destination are
 * the same vertex.
 *
 * For a self-loop the endpoints can't disambiguate which direction the
 * half-edge walks the shared `ArcCurve` (they coincide), so a tiebreak
 * is needed. The historical tiebreak compared the two half-edges'
 * `uuidv4()` ids (`he.id < he.twin.id`) — a per-process COIN FLIP. When a
 * single ruled wall has two self-loop rails (e.g. a cylinder's top and
 * bottom circles), their independent coin flips could sample the two
 * rails in the same angular sense; the strip emitter then connected
 * rail-A at angle θ to rail-B at angle −θ, producing a TWISTED,
 * self-intersecting wall that manifold-3d intermittently differenced
 * into two disconnected shells. That made a rotated extruded-cylinder
 * void carve non-deterministically. The strip emitter (now the tessellation core's) picks its rail
 * pairing by geometry, but the per-rail direction here must also be
 * deterministic so the emitted soup is byte-stable run to run.
 *
 * The replacement is geometric and UUID-free (same spirit as the earlier
 * tangent-based rotation order): compare the centroids of the two faces
 * the pair separates, projected onto the arc normal. `forward` is the
 * sign of `(centroid(he.face) − centroid(he.twin.face)) · arc.normal`.
 * This is **antisymmetric** — swapping `he` for its twin negates the
 * difference — so the two members of a pair always resolve to OPPOSITE
 * directions (preserving the boundary-walk convention), and the two
 * rails of a ruled wall (which share `he.face` but differ in
 * `he.twin.face`) resolve to opposite senses too. A missing face reads
 * as the circle's own plane, so an open wall's free rail still opposes
 * its other rail. Degenerate ties (equal projections: a loose disc's
 * rim) fall back to a fixed `true`, matching the documented monogon
 * default.
 * @internal
 */
export function selfLoopArcForward(he: HalfEdge): boolean {
    if (he.curveForward !== undefined) return he.curveForward;
    // Curve sense C5: a half not yet stored reads its twin's walk, turned over, before the faces.
    if (he.twin && he.twin !== he && he.twin.curveForward !== undefined) return !he.twin.curveForward;
    return checkedSense(he, derivedArcForward(he));
}

/**
 * The derived sense, or `null` where the rules cannot decide it and a
 * fixed default stands in (a loose disc's rim, a tie of the centroids):
 * there a stored sense wins (`checkedSense`).
 */
function derivedArcForward(he: HalfEdge): boolean | null {
    if (!he.twin) return null;
    // ADR-107 — an ellipse self-loop takes the same rule, about its
    // derived plane normal `U × V`.
    if (he.curve.type !== 'arc' && he.curve.type !== 'ellipse') return null;
    // ADR-026 4c-0 — a self-loop that is a HOLE (an inner loop of its
    // face) walks the arc in reverse, and its twin (the disc inside it)
    // walks forward. The centroid rule below cannot decide this case: an
    // imprinted disc is COPLANAR with its host, so the two centroids
    // project to the same value on the arc normal and the tie used to
    // resolve BOTH halves forward. The rule is antisymmetric by
    // construction (at most one half of a pair can be a hole, since the
    // disc face's loop is its OUTER loop), and together with
    // `imprintMonogon`'s convention — the arc normal is the host's outward
    // normal, the sweep positive — it winds the disc CCW about the host
    // normal (so the disc faces the same way as the host) and the hole CW
    // (ADR-006: inner opposite outer).
    const anchored = holeAnchoredSense(he);
    if (anchored !== null) return anchored;
    // ADR-110 phase 3 (plan 110 §0.2.2) — a use with a free side, on an
    // edge with more than one use (a flange or skirt on a circle rim): the
    // free half has no face to read, so it walks against its face half,
    // and the two halves of the use stay opposite as every pair's do.
    if (he.face === null && he.twin.face !== null && edgeStoresRadialRing(he)) {
        return !selfLoopArcForward(he.twin);
    }
    // …and PROPAGATE that across a monogon wall. A ruled wall between two
    // self-loop rails walks them in opposite angular senses (an annulus
    // boundary, unrolled), so when the wall's OTHER rail is anchored by a
    // hole, this rail's sense follows. This is what orients a pocket
    // floor: pushing an imprinted disc DOWN leaves a floor below its wall
    // that must face UP, which is locally indistinguishable from a
    // cylinder's bottom cap (which faces down) — the centroid rule below
    // gets it backwards, and only the anchored rim at the top of the wall
    // can tell the two apart. Across a stack of such walls (a pocket wall
    // cut in two by a full circle, NIST FTC 10) it hops wall to wall.
    const propagated = wallPropagatedSense(he);
    if (propagated !== null) return propagated;
    const n = he.curve.type === 'arc' ? he.curve.normal : ellipseNormal(he.curve);
    if (!n) return null;
    // A free side (no face: the open end of a tube, a disc's loose rim)
    // stands at the circle's own plane. Without it both rails of an open
    // wall fell to the default and ran the same way, and the wall drew
    // twisted (reported 2026-10-24: a disc pushed against its normal,
    // a tube with a cap deleted).
    const cPlane = he.vertex.position.dot(n);
    const cThis = he.face ? faceCentroidAlongNormal(he.face, n) : cPlane;
    const cTwin = he.twin.face ? faceCentroidAlongNormal(he.twin.face, n) : cPlane;
    if (cThis === null || cTwin === null) return null;
    const diff = cThis - cTwin;
    // ADR-083: zero sentinel — an exact tie takes the fixed default.
    if (Math.abs(diff) < ZERO_LENGTH) return null; // degenerate tie → the stored sense, else the fixed default
    return diff >= 0;
}

registerSenseDerivation(derivedArcForward);

/**
 * ADR-026 4c-0 — true when a self-loop arc half-edge's walking sense is
 * fixed by topology (a hole on one side, or monogon walls away from
 * one) rather than guessed by {@link selfLoopArcForward}'s centroid rule.
 * A consumer that re-derives a monogon wall's outward side from geometry
 * (`RuledSurface.normalAt`'s radial fallback) must defer to the rails'
 * own traversal when this holds: a pocket wall faces its axis.
 * @internal
 */
export function selfLoopSenseIsAnchored(he: HalfEdge): boolean {
    if (!conicPlaneNormal(he.curve) || he.twin?.vertex !== he.vertex) return false;
    return holeAnchoredSense(he) !== null || wallPropagatedSense(he) !== null;
}

/**
 * The host a `surface-trim` half-edge evaluates against: the mesh's face
 * when a mesh is supplied (authoritative), else — only when `useCache` —
 * the trim's resolved-host cache (ADR-026 §4c.4.2).
 */
function resolveTrimHost(
    trim: SurfaceTrim,
    mesh: HalfEdgeMesh | undefined,
    useCache: boolean,
): Face | undefined {
    // ADR-026 §G slice 3 — a `trimmed-rail` host is read through its rail
    // view (`RailHostView`); a rail-pair face is its own host.
    const face = mesh ? mesh.faces.get(trim.hostFaceId) : useCache ? surfaceTrimHostCache(trim) : undefined;
    return face && face.surface.kind === 'trimmed-rail' ? railHostOf(face) ?? face : face;
}

/**
 * Does a SELF-LOOP `surface-trim` half-edge walk the trim forward? The
 * ADR-026 §4c.4.1 side rule ({@link selfLoopTrimForward}); an undecidable
 * pair (reported by validator rule 15(g)) falls back to an id compare so
 * the two halves at least stay opposite.
 */
function selfLoopTrimWalksForward(he: HalfEdge): boolean {
    const side = selfLoopTrimForward(he);
    if (side !== null) return side;
    // Reached only for a pair validator rule 15(g) reports as invalid; all
    // this has to do there is keep the halves opposite. Still an id
    // compare — a residual of the uuid-order dependence on already-invalid input.
    return !he.twin || he.id < he.twin.id;
}

/** The sign of a conic's sweep (+1 for a counter-clockwise one about its normal, and for any other curve). */
const conicSweepSign = (c: HalfEdge['curve']): number => (c.type === 'arc' || c.type === 'ellipse' ? Math.sign(c.sweepAngle) || 1 : 1);

/**
 * The plane normal a conic self-loop's sense is read about: an arc's
 * `normal`, an ellipse's `U × V` (ADR-107; the same vector for an ellipse
 * made from an arc). `null` for any other kind, or a collapsed ellipse.
 */
function conicPlaneNormal(c: HalfEdge['curve']): Vector3 | null {
    if (c.type === 'arc') return c.normal;
    if (c.type === 'ellipse') return ellipseNormal(c);
    return null;
}

/**
 * Propagation of {@link holeAnchoredSense} across a face that carries two
 * self-loop arc rails (a monogon cylinder wall), or ellipse rails (ADR-107
 * slice 2: an elliptic boss or pocket). Looks at the face on each side of
 * `he`'s edge; the first side whose face has another self-loop rail with
 * a sense decides. That rail's sense is its hole's, or, when it bounds
 * another such wall (a closed band cut in two by a full circle: NIST FTC
 * 10's counterbore walls cut by a box's top), read the same way across
 * that wall, up to {@link WALL_HOPS} walls from `he`, never back over
 * `from`. An annulus (a groove's side round a bore, ABC 00064576) is read
 * off its whole-conic hole. The sides are visited in a canonical (id)
 * order so `he` and its twin read the SAME side and the answer stays
 * antisymmetric.
 */
function wallPropagatedSense(he: HalfEdge, hops = WALL_HOPS, from: Face | null = null): boolean | null {
    const twin = he.twin;
    if (!twin || !conicPlaneNormal(he.curve)) return null;
    // The side ORDER only matters if both sides carry a sensed partner
    // rail and the two disagree — contradictory input. On consistent
    // input either order gives the same answer.
    const sides = he.id < twin.id ? [he, twin] : [twin, he];
    for (const side of sides) {
        const face = side.face;
        if (!face || !face.outerLoop || face === from) continue;
        let partner: HalfEdge | null = null, h: HalfEdge | null = face.outerLoop, steps = 0;
        do {
            if (h !== side && conicPlaneNormal(h.curve) && h.twin?.vertex === h.vertex) { partner = h; break; }
            h = h.next;
        } while (h && h !== face.outerLoop && ++steps < 64);
        // A flat face whose outer loop is this one whole conic (an annulus, the side of a groove round a bore) winds
        // against its hole: a whole conic walked in reverse ({@link holeAnchoredSense}), else one cut into arcs as its
        // corners say (a gear's bore cut by a box, ABC 00060961). Read through each conic's sweep as well as its
        // normal, which a wall's rails share and an annulus's two circles need not (a BSP pipe's ends).
        if (!partner && face.surface.kind === 'planar' && face.outerLoop === side && side.next === side) {
            const hole = face.innerLoops.find((l) => l.next === l && conicPlaneNormal(l.curve) && l.twin?.vertex === l.vertex);
            const hn = hole ? conicPlaneNormal(hole.curve) : null, sn = conicPlaneNormal(side.curve);
            if (hole && hn && sn) return (side === he) === (hn.dot(sn) * conicSweepSign(hole.curve) * conicSweepSign(side.curve) >= 0);
            const w = !hole && sn && face.innerLoops.length === 1 ? loopWindingVector(face.innerLoops[0]) : null;
            if (w && sn) return (side === he) === (w.dot(sn) * conicSweepSign(side.curve) < 0);
        }
        const partnerNormal = partner ? conicPlaneNormal(partner.curve) : null;
        const sideNormal = conicPlaneNormal(side.curve);
        if (!partner || !partnerNormal || !sideNormal) {
            // The far rim split into open arcs (`CurvedEdgeOps.openRimSense`, lazy).
            const rim = sideNormal ? developedArcImplOrNull()?.curvedEdge.openRimSense(face, side) ?? null : null;
            if (rim !== null) return side === he ? rim : !rim;
            continue;
        }
        const partnerSense = holeAnchoredSense(partner) ?? (hops > 1 ? wallPropagatedSense(partner, hops - 1, face) : null);
        if (partnerSense === null) continue;
        // Opposite ANGULAR senses; convert through the two conics' normals.
        const sameAxis = partnerNormal.dot(sideNormal) >= 0;
        const sideSense = sameAxis ? !partnerSense : partnerSense;
        return side === he ? sideSense : !sideSense;
    }
    return null;
}

const WALL_HOPS = 8; // how many stacked monogon walls `wallPropagatedSense` reads across

/**
 * Mean of a face's loop-vertex positions projected onto `axis`. Returns
 * `null` for a null face (the open side of a boundary half-edge) or an
 * empty loop. Used only by {@link selfLoopArcForward} as an
 * antisymmetric, deterministic tiebreak input — exact centroid accuracy
 * is irrelevant, only the SIGN of the difference between the pair's two
 * faces matters.
 */
function faceCentroidAlongNormal(face: Face | null, axis: Vector3): number | null {
    if (!face) return null;
    let sum = 0;
    let count = 0;
    let h: HalfEdge | null = face.outerLoop;
    if (!h) return null;
    const start = h;
    do {
        const v = h.vertex.position;
        sum += v.x * axis.x + v.y * axis.y + v.z * axis.z;
        count++;
        h = h.next;
    } while (h && h !== start && count < 4096);
    if (count === 0) return null;
    return sum / count;
}

/**
 * Sample a developed-arc or self-loop trim half-edge at walk parameters
 * (`0` = origin, `1` = destination, endpoints snapped) against `host`.
 * Returns `null` — the caller chords — only for an OPEN trim with no
 * host; a self-loop throws `SurfaceTrimUnresolved` instead.
 */
function sampleResolvedTrim(he: HalfEdge, host: Face | undefined, params: readonly number[]): Vector3[] | null {
    const trim = he.curve as SurfaceTrim;
    const origin = (he.twin as HalfEdge).vertex.position;
    const dest = he.vertex.position;
    const selfLoop = he.twin?.vertex === he.vertex;
    if (!host) throw new SurfaceTrimUnresolved('host-unresolved', trim.hostFaceId, selfLoop ? 'no host' : 'no host bound');
    if (!isIntrinsicCircleTrim(trim)) {
        // No producer makes a uv-line / uv-arc self-loop; refuse rather
        // than chord it to a point.
        throw new SurfaceTrimUnresolved('uv-self-loop-unsupported', trim.hostFaceId, trim.uvCurve.type);
    }
    const at = (ts: readonly number[]) => requireDevelopedArcImpl(trim).developedArcPoints(trim, host, ts);
    let forward: boolean;
    if (selfLoop) {
        forward = selfLoopTrimWalksForward(he);
    } else {
        const p0 = at([0])[0];
        forward = p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
    }
    const pts = at(params.map((u) => (forward ? u : 1 - u)));
    return params.map((u, i) => (u <= 0 ? origin.clone() : u >= 1 ? dest.clone() : pts[i]));
}

/**
 * ADR-026 Phase 3 — tessellate a `SurfaceTrim` edge into a 3D polyline
 * that lies on its host face's surface.
 *
 * The trim curve's 2D `(u, v)` curve is sampled (adaptively for
 * `uv-arc`, fixed density for `uv-line`), and each `(u, v)` sample is
 * back-substituted through the host's **rail-pair** surface evaluation
 *
 *   `S(u, v) = (1 − v) · railA(u) + v · railB(u)`
 *
 * — the same parameterization `tessellateRuledFace` uses (ADR-002).
 * Per the boundary-walk convention on {@link RuledFaceSurface} (railA
 * walks `u = 0 → 1`, railB walks `u = 1 → 0`), `railB(u)` is evaluated
 * at boundary parameter `1 − u` so the two rails stay in lockstep along
 * `u`. The rails are sampled via `sampleHalfEdgeAtParameters`, which
 * already resolves each rail half-edge's traversal direction and snaps
 * its endpoints — so an arc rail (cylinder cross-section) contributes
 * its true curved position, not a chord.
 *
 * **No `parameterAt(u, v)` surface API.** ADR-026 §3 corrects an
 * earlier draft that referenced an imaginary
 * `hostFace.surface.parameterAt(u, v)` method — there is no such
 * method. Tessellation uses the existing rail-pair evaluation only.
 *
 * **Direction.** Both half-edges of a twin pair share the same
 * `SurfaceTrim` object. This function evaluates the `uvCurve` in its
 * canonical `start → end` (uv-line) / `t = 0 → 1` (uv-arc) order; the
 * caller (`tessellateHalfEdge` / `sampleHalfEdgeUniform`) reverses the
 * result when `he` walks origin←dest, matching the other curve
 * variants.
 *
 * @param curve - The SurfaceTrim edge curve.
 * @param hostFace - The resolved host face (must expose a rail pair).
 * @param mesh - The owning mesh. Reserved for parity with the other
 *        kernel-resolving signatures; rails are dereferenced directly
 *        from `hostFace.surface`, so the mesh is not currently read.
 * @param maxDeviation - Chord-arc sag budget for the `uv-arc` adaptive
 *        sample count (world units; applied in parameter space).
 * @returns The 3D polyline in `uvCurve` start→end order, or `null` if
 *        the host face does not expose a rail pair (caller should fall
 *        back to the chord between the edge's vertices).
 * @internal
 */
export function tessellateSurfaceTrim(
    curve: SurfaceTrim,
    hostFace: Face,
    mesh: HalfEdgeMesh,
    maxDeviation: number = renderDeviationFor(surfaceTrimSize(curve)),
): Vector3[] | null {
    void mesh; // rails dereferenced from hostFace.surface; mesh kept for signature parity
    if (isIntrinsicCircleTrim(curve)) {
        // ADR-026 §4c.3 — the decal circle (ADR-108 D7: or the geodesic
        // circle on a wall that does not unroll). Throws a typed
        // `SurfaceTrimUnresolved` (never a chord) when the host has no
        // rails or no v1 development.
        return requireDevelopedArcImpl(curve).developedArcPolyline(curve, hostFace, maxDeviation);
    }
    if (curve.offset !== undefined && curve.offset !== 0) {
        throw new SurfaceTrimUnresolved(
            'offset-unsupported',
            curve.hostFaceId,
            curve.uvCurve.type,
        );
    }
    const uvCurve = curve.uvCurve;
    if (isIntrinsicCircleUV(uvCurve)) return null; // handled above
    // The same evaluation as every other reader of an open trim
    // (`surfaceTrimPointsOnHost`), at the uvCurve's own sample parameters.
    const count = surfaceTrimSampleCount(uvCurve, maxDeviation);
    return surfaceTrimPointsOnHost(curve, hostFace, Array.from({ length: count }, (_, i) => (count === 1 ? 0 : i / (count - 1))));
}

/**
 * The points of an OPEN `uv-line` / `uv-arc` {@link SurfaceTrim} at the
 * curve's own parameters `ts` (`0` = the `uvCurve`'s start, `1` = its
 * end), evaluated on the host's rail-pair surface exactly as
 * {@link tessellateSurfaceTrim} evaluates its samples.
 *
 * `null` when the trim cannot be evaluated this way: a `developed-arc`
 * (its own evaluator), a trim with a normal offset, a host that is
 * missing from `mesh` or exposes no rail pair.
 * @internal
 */
export function surfaceTrimPointsAt(
    curve: SurfaceTrim,
    mesh: HalfEdgeMesh,
    ts: readonly number[],
): Vector3[] | null {
    return surfaceTrimPointsOnHost(curve, resolveTrimHost(curve, mesh, false), ts);
}

/** {@link surfaceTrimPointsAt} against an already-resolved host. */
function surfaceTrimPointsOnHost(
    curve: SurfaceTrim,
    hostFace: Face | undefined,
    ts: readonly number[],
): Vector3[] | null {
    const uvCurve = curve.uvCurve;
    if (isIntrinsicCircleUV(uvCurve)) return null;
    if (curve.offset !== undefined && curve.offset !== 0) return null;
    if (!hostFace || !hasRails(hostFace.surface)) return null;
    const { railA, railB } = hostFace.surface;
    const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
    const uOf = (u: number) => (closed ? u - Math.floor(u) : u);
    const uvs = ts.map((t) => uvCurveAt(uvCurve, t));
    const aPoints = sampleHalfEdgeAtParameters(railA, uvs.map(([u]) => uOf(u)));
    const bPoints = sampleHalfEdgeAtParameters(railB, uvs.map(([u]) => 1 - uOf(u)));
    return uvs.map(([, v], i) => new Vector3(
        (1 - v) * aPoints[i].x + v * bPoints[i].x,
        (1 - v) * aPoints[i].y + v * bPoints[i].y,
        (1 - v) * aPoints[i].z + v * bPoints[i].z,
    ));
}

/**
 * Resolve a `surface-trim` half-edge to a 3D polyline from the
 * half-edge's origin to its destination, reusing
 * {@link tessellateSurfaceTrim} and reversing for twin direction.
 *
 * Returns `null` when the curve isn't a SurfaceTrim, when its host cannot
 * be resolved (no mesh AND no host bound to the trim, or the host face is
 * missing), or when the host exposes no rail pair — in every such case
 * the caller falls back to the straight origin→dest chord (the safe
 * degradation; legacy `LineCurve` inner loops render the same way).
 */
function resolveSurfaceTrimPolyline(
    he: HalfEdge,
    origin: Vector3,
    dest: Vector3,
    mesh: HalfEdgeMesh | undefined,
    maxDeviation: number,
): Vector3[] | null {
    if (he.curve.type !== 'surface-trim') return null;
    const trim = he.curve;
    const selfLoop = he.twin?.vertex === he.vertex;
    // ADR-026 §4c.4.2 — with no mesh, a trim reads its host from the
    // resolved-host cache: every op that makes a trim binds it, a load
    // rebuilds it, and validator rule 15 reports a stale one. A self-loop
    // that still cannot be resolved throws (its chord is a POINT); an
    // open trim with no host bound is the only one left on its chord.
    // (Until 2026-10-03 an open trim took the chord whenever no mesh was
    // passed, bound or not, so the samplers that take no mesh disagreed
    // with the ones that do about where a window's sill is.)
    const hostFace = resolveTrimHost(trim, mesh, true);
    if (!hostFace) throw new SurfaceTrimUnresolved('host-unresolved', trim.hostFaceId, selfLoop ? 'no host' : 'no host bound');
    const polyline = tessellateSurfaceTrim(trim, hostFace, mesh as HalfEdgeMesh, maxDeviation);
    if (!polyline || polyline.length === 0) {
        throw new SurfaceTrimUnresolved('host-has-no-rails', trim.hostFaceId, 'no rails');
    }

    // Direction: the SurfaceTrim is evaluated in its canonical
    // uvCurve start→end order. Decide whether THIS half-edge walks
    // that order (origin near the start sample) or the reverse, then
    // snap endpoints to the topological vertices. A self-loop ties on
    // that test (origin = dest), so it takes the §4c.4.1 side rule.
    let forward: boolean;
    if (selfLoop) {
        forward = selfLoopTrimWalksForward(he);
    } else {
        const startPt = polyline[0];
        forward = startPt.distanceToSquared(origin) <= startPt.distanceToSquared(dest);
    }
    const points = forward ? polyline : polyline.slice().reverse();
    points[0] = origin.clone();
    points[points.length - 1] = dest.clone();
    return points;
}

/**
 * ADR-106 — points of a `surface-intersection` half-edge at parameters
 * measured from ITS origin (`0`) to its destination (`1`). The shared
 * curve runs from its first chart node; a half-edge whose origin is the
 * other end reads it at `1 − u`.
 */
function sampleSurfaceIntersection(
    he: HalfEdge, origin: Vector3, dest: Vector3, params: readonly number[],
): Vector3[] {
    const curve = he.curve;
    if (curve.type !== 'surface-intersection') return [];
    const first = surfaceIntersectionNodePoint(curve, 0);
    const forward = !first || first.distanceToSquared(origin) <= first.distanceToSquared(dest);
    const ts = forward ? params : params.map((u) => 1 - u);
    const impl = surfaceIntersectionImplOrNull();
    return impl ? impl.pointsAt(curve, ts) : surfaceIntersectionCoarseAt(curve, ts);
}

/** A conic edge's point at `t` (ADR-107: an arc or an ellipse). */
function pointOnConic(c: ArcCurve | EllipseCurve, t: number): Vector3 {
    return c.type === 'arc' ? pointOnArc(c, t) : pointOnEllipse(c, t);
}

/**
 * Whether `he` walks its conic curve forward (`t` from 0 to 1): a self-loop
 * by {@link selfLoopArcForward}, an open edge by which end the curve's
 * `t = 0` point is at.
 * @internal
 */
export function conicWalksForward(he: HalfEdge, c: ArcCurve | EllipseCurve, origin: Vector3, dest: Vector3): boolean {
    if (he.twin?.vertex === he.vertex) return selfLoopArcForward(he);
    const p0 = pointOnConic(c, 0);
    return p0.distanceToSquared(origin) <= p0.distanceToSquared(dest);
}

/**
 * Tessellate a half-edge into a polyline from origin to destination.
 *
 * For straight edges this returns exactly two points. For arc edges
 * the curve is tessellated adaptively and the resulting points are
 * reversed if `he` traverses the curve in the t=1→0 direction.
 *
 * **Monogon support**: when origin and destination resolve to the
 * same vertex (a closed-circle self-loop edge), the half-edge is
 * always traversed in the curve's forward direction t=0→1 — there is
 * no twin direction to disambiguate. The returned polyline is a
 * closed loop where the first and last points coincide.
 *
 * @param he - The half-edge to tessellate.
 * @param deviation - Maximum chord-arc sag: a length in world units, or a
 *        rule (`RenderDeviation.ts`); default, the curve's own render
 *        deviation (`deviationOf`).
 * @param mesh - Optional. Resolves a `surface-trim` edge's
 *        `hostFaceId` → host face → rails. When omitted, the trim reads
 *        the host bound to it (its resolved-host cache); a trim with no
 *        host bound degrades to the straight origin→dest chord. Every
 *        other curve kind ignores this argument.
 * @returns Ordered points from origin to destination, inclusive.
 * @internal
 */
export function tessellateHalfEdge(
    he: HalfEdge,
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
    mesh?: HalfEdgeMesh,
): Vector3[] {
    const maxDeviation = edgeDeviation(deviation, he);
    const origin = he.twin ? he.twin.vertex.position : null;
    const dest = he.vertex.position;
    if (!origin) return [dest.clone()];

    // ADR-106 — the curve two surfaces share, refined between its chart
    // nodes by the lazy evaluator; until that has loaded, the polyline
    // through the nodes themselves, which are on the curve. ADR-108 K4 —
    // a grid surface's likewise. A row of an offset face: its
    // chord until the evaluator has loaded.
    const c = he.curve;
    const charted = c.type === 'surface-intersection'
        ? (surfaceIntersectionImplOrNull()?.polyline(c, maxDeviation) ?? surfaceIntersectionNodePoints(c))
        : c.type === 'patch-intersection'
            ? (patchIntersectionImplOrNull()?.polyline(c, maxDeviation) ?? c.points.map((p) => p.clone()))
            : c.type === 'trim-rim' ? (rowEdgePolyline(c, maxDeviation) ?? []) : null;
    if (charted) {
        if (charted.length < 2) return [origin.clone(), dest.clone()];
        const forward = charted[0].distanceToSquared(origin) <= charted[0].distanceToSquared(dest);
        const points = forward ? charted : charted.slice().reverse();
        points[0] = origin.clone();
        points[points.length - 1] = dest.clone();
        return points;
    }

    if (he.curve.type === 'surface-trim') {
        // ADR-026 Phase 3 — evaluate the trim's uvCurve against the
        // host face's rail-pair surface. Falls back to the straight
        // chord when the host can't be resolved (no mesh / missing
        // face / host has no rails).
        const polyline = resolveSurfaceTrimPolyline(
            he, origin, dest, mesh, maxDeviation,
        );
        if (polyline) return polyline;
        return [origin.clone(), dest.clone()];
    }

    if (he.curve.type === 'bezier-cubic') {
        const bezier = he.curve;
        const samples = editLane().tessellateBezierAdaptive(bezier, maxDeviation);
        // Twin direction resolution: the shared BezierCurve has P0 at
        // t=0 and P3 at t=1. If our origin is closer to P0 we walk
        // forward (t=0→1); else we reverse.
        const p0 = bezier.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const points = forward ? samples : samples.slice().reverse();
        // Snap endpoints to topology.
        if (points.length >= 1) {
            points[0] = origin.clone();
            points[points.length - 1] = dest.clone();
        }
        return points;
    }

    if (he.curve.type === 'rational-bezier-cubic') {
        // F5a Phase 2a — rational Bezier dispatch. Mirrors the
        // non-rational case: adaptive tessellate, choose direction by
        // P0-vs-origin proximity, snap endpoints to topology.
        const rb = he.curve;
        const samples = editLane().tessellateRationalBezierAdaptive(rb, maxDeviation);
        const p0 = rb.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const points = forward ? samples : samples.slice().reverse();
        if (points.length >= 1) {
            points[0] = origin.clone();
            points[points.length - 1] = dest.clone();
        }
        return points;
    }

    if (he.curve.type === 'bezier-general') {
        // F5b-kernel — general-degree non-rational Bezier dispatch.
        // Math substrate ships uniform-t only; use the default segment
        // count (see `BEZIER_GENERAL_DEFAULT_SEGMENTS` JSDoc). The
        // `maxDeviation` arg is accepted for signature parity but is
        // not yet driving an adaptive path — adaptive higher-degree
        // tessellation is a future math-substrate refinement.
        void maxDeviation;
        const bg = he.curve;
        const samples = editLane().tessellateBezierGeneral(bg, BEZIER_GENERAL_DEFAULT_SEGMENTS);
        const p0 = bg.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const points = forward ? samples : samples.slice().reverse();
        if (points.length >= 1) {
            points[0] = origin.clone();
            points[points.length - 1] = dest.clone();
        }
        return points;
    }

    if (he.curve.type === 'rational-bezier-general') {
        // F5b-kernel — general-degree rational Bezier dispatch.
        const rbg = he.curve;
        const samples = editLane().tessellateRationalBezierGeneral(rbg, BEZIER_GENERAL_DEFAULT_SEGMENTS);
        const p0 = rbg.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const points = forward ? samples : samples.slice().reverse();
        if (points.length >= 1) {
            points[0] = origin.clone();
            points[points.length - 1] = dest.clone();
        }
        return points;
    }

    if (he.curve.type === 'ellipse') {
        // ADR-107 — uniform in θ at the chord budget of the major radius.
        const e = he.curve;
        const samples = tessellateEllipseAdaptive(e, maxDeviation);
        const points = conicWalksForward(he, e, origin, dest) ? samples : samples.slice().reverse();
        points[0] = origin.clone();
        points[points.length - 1] = dest.clone();
        return points;
    }

    if (he.curve.type !== 'arc') {
        return [origin.clone(), dest.clone()];
    }

    const arc = he.curve;
    const samples = tessellateArcAdaptive(arc, maxDeviation);

    // Monogon (self-loop): origin === destination at the same vertex.
    // Direction is unambiguous; convention is that h1 (the first half
    // of the pair) traverses t=0→1, h2 traverses t=1→0. We pick the
    // forward direction here for h1; tessellateFaceBoundary will only
    // ever walk one half-edge of a monogon since both halves are their
    // own length-1 face cycles.
    const isSelfLoop = he.twin?.vertex === he.vertex;

    let forward: boolean;
    if (isSelfLoop) {
        // Monogon: endpoints coincide, so direction is disambiguated by a
        // deterministic, geometry-based tiebreak (see
        // `selfLoopArcForward`). The two members of the pair resolve to
        // opposite directions, preserving the boundary-walk convention
        // without the old non-deterministic `uuidv4()` id compare.
        forward = selfLoopArcForward(he);
    } else {
        // The shared ArcCurve always parameterizes one specific direction
        // (t=0 at the half-edge that originally owned the curve). To know
        // which direction THIS half-edge traverses, compare the curve's
        // t=0 endpoint to our origin: if they coincide, we go forward
        // (t=0→1); otherwise we walk the samples in reverse.
        const p0 = pointOnArc(arc, 0);
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        forward = distFromOrigin <= distFromDest;
    }

    const points = forward ? samples : samples.slice().reverse();

    // Snap exact endpoints to the topological vertex positions so that
    // adjacent edges meet seamlessly even with floating-point drift.
    if (points.length >= 1) {
        points[0] = origin.clone();
        points[points.length - 1] = dest.clone();
    }
    return points;
}

/**
 * How many points {@link tessellateHalfEdge} gives `he` at `deviation`,
 * without making them where the count has a closed form: a straight edge,
 * an arc, an ellipse (uniform in angle at the sag formula's step) and a
 * general-degree Bézier (a fixed count). Any other kind is tessellated and
 * counted. A tight chord against a long arc is thousands of points the
 * BSP Boolean's rim sampler only counted and capped; the count is the same number, made without them.
 * @internal
 */
export function tessellateHalfEdgeCount(
    he: HalfEdge,
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
    mesh?: HalfEdgeMesh,
): number {
    if (!he.twin) return 1;
    const c = he.curve;
    const maxDeviation = edgeDeviation(deviation, he);
    let segments: number | null = null;
    switch (c.type) {
        case 'arc':
            // As `tessellateArcAdaptive` steps it; it refuses a deviation
            // of zero or less, so that is left to it.
            if (!(maxDeviation > 0)) break;
            segments = maxDeviation >= c.radius
                ? 1
                : boundedSegments(Math.ceil(Math.abs(c.sweepAngle) / (2 * Math.acos(1 - maxDeviation / c.radius))));
            break;
        case 'ellipse':
            segments = ellipseSegmentCount(c, maxDeviation);
            break;
        case 'bezier-general':
        case 'rational-bezier-general':
            segments = BEZIER_GENERAL_DEFAULT_SEGMENTS;
            break;
        case 'surface-intersection':
        case 'patch-intersection':
        case 'trim-rim':
        case 'surface-trim':
        case 'bezier-cubic':
        case 'rational-bezier-cubic':
            break;
        default:
            return 2;
    }
    if (segments !== null && Number.isInteger(segments) && segments >= 1) return segments + 1;
    return tessellateHalfEdge(he, deviation, mesh).length;
}

/**
 * Sample a half-edge at `count` uniform parameter values from origin
 * to destination. Unlike `tessellateHalfEdge`, this does not adapt to
 * chord-arc deviation — the caller specifies exactly how many samples
 * it wants. Used by the ruled-surface tessellator (ADR-002) to keep
 * two rails of differing radius in lockstep: rail A is tessellated
 * adaptively to determine N, then rail B is sampled at the same N
 * uniform u values so the strip quads line up cleanly even when the
 * rails would otherwise produce different adaptive counts.
 *
 * Straight half-edges are linearly interpolated. Arc half-edges are
 * evaluated via `pointOnArc`, accounting for the half-edge's traversal
 * direction using the same origin/destination disambiguation as
 * `tessellateHalfEdge`.
 *
 * @param he - The half-edge to sample.
 * @param count - Number of samples (must be >= 2). The first and last
 *        samples are snapped to the exact origin/destination vertex
 *        positions so that strip seams meet seamlessly.
 * @param mesh - Optional. Resolves a `surface-trim` edge's
 *        `hostFaceId` → host face → rails; when omitted the trim reads
 *        the host bound to it, and one with no host bound degrades to
 *        the straight chord (linear interpolation between origin and
 *        destination).
 * @returns An array of `count` points from origin to destination.
 * @internal
 */
export function sampleHalfEdgeUniform(
    he: HalfEdge,
    count: number,
    mesh?: HalfEdgeMesh,
): Vector3[] {
    if (count < 2) throw new Error('sampleHalfEdgeUniform: count must be >= 2');
    const origin = he.twin ? he.twin.vertex.position : null;
    const dest = he.vertex.position;
    if (!origin) {
        const only = dest.clone();
        return Array.from({ length: count }, () => only.clone());
    }

    if (isByValueSurfaceBorne(he.curve)) {
        // ADR-106 / ADR-108 K4 — `count` points uniform in the curve's own parameter.
        const params = Array.from({ length: count }, (_, i) => i / (count - 1));
        const pts = he.curve.type === 'surface-intersection'
            ? sampleSurfaceIntersection(he, origin, dest, params)
            : he.curve.type === 'trim-rim' ? rowEdgeHalfPointsAt(he.curve, origin, dest, params)
                : samplePatchIntersection(he, origin, dest, params);
        pts[0] = origin.clone();
        pts[count - 1] = dest.clone();
        return pts;
    }

    if (he.curve.type === 'surface-trim') {
        // ADR-026 Phase 3 — sample the trim's uvCurve at exactly
        // `count` uniform parameter values and evaluate each against
        // the host's rail-pair surface, matching the rail-pair density
        // contract of the rest of this function. Falls back to a
        // straight-chord lerp when the host can't be resolved.
        const trim = he.curve;
        const selfLoop = he.twin?.vertex === he.vertex;
        const hostFace = resolveTrimHost(trim, mesh, true);
        if (selfLoop || isIntrinsicCircleTrim(trim)) {
            // ADR-026 §4c.4 — developed arcs and self-loop trims: the
            // cache stands in for the mesh, the side rule decides a
            // self-loop's direction, and nothing chords a self-loop.
            const pts = sampleResolvedTrim(he, hostFace, Array.from({ length: count }, (_, i) => i / (count - 1)));
            if (pts) return pts;
        }
        if (hostFace && hasRails(hostFace.surface)) {
            const { railA, railB } = hostFace.surface;
            // Evaluate the uvCurve start→end at `count` uniform params,
            // then orient to this half-edge's walk direction.
            // On a closed band a trim across the seam runs past `u = 1`
            // (its `u` is unwrapped): read it on the band, as
            // `surfaceTrimPointsOnHost` does, not clamped to the seam.
            const closed = railA.twin?.vertex === railA.vertex && railB.twin?.vertex === railB.vertex;
            const uOf = (u: number) => (closed ? u - Math.floor(u) : u);
            const uvSamples = sampleUVCurve(he.curve.uvCurve, count);
            const aPoints = sampleHalfEdgeAtParameters(
                railA, uvSamples.map(([u]) => uOf(u)),
            );
            const bPoints = sampleHalfEdgeAtParameters(
                railB, uvSamples.map(([u]) => 1 - uOf(u)),
            );
            const canonical: Vector3[] = [];
            for (let i = 0; i < count; i++) {
                const v = uvSamples[i][1];
                canonical.push(new Vector3(
                    (1 - v) * aPoints[i].x + v * bPoints[i].x,
                    (1 - v) * aPoints[i].y + v * bPoints[i].y,
                    (1 - v) * aPoints[i].z + v * bPoints[i].z,
                ));
            }
            const startPt = canonical[0];
            const forward =
                startPt.distanceToSquared(origin) <=
                startPt.distanceToSquared(dest);
            const result = forward ? canonical : canonical.slice().reverse();
            result[0] = origin.clone();
            result[count - 1] = dest.clone();
            return result;
        }
        // No chord: a trim's host is bound by every op that makes it.
        throw new SurfaceTrimUnresolved(
            hostFace ? 'host-has-no-rails' : 'host-unresolved', trim.hostFaceId, hostFace ? 'no rails' : 'no host bound',
        );
    }

    if (he.curve.type === 'bezier-cubic') {
        const bezier = he.curve;
        const p0 = bezier.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const result: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const u = i / (count - 1);
            const t = forward ? u : 1 - u;
            result.push(editLane().pointOnBezier(bezier, t));
        }
        result[0] = origin.clone();
        result[count - 1] = dest.clone();
        return result;
    }

    if (he.curve.type === 'rational-bezier-cubic') {
        const rb = he.curve;
        const p0 = rb.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const result: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const u = i / (count - 1);
            const t = forward ? u : 1 - u;
            result.push(editLane().pointOnRationalBezier(rb, t));
        }
        result[0] = origin.clone();
        result[count - 1] = dest.clone();
        return result;
    }

    if (he.curve.type === 'bezier-general') {
        const bg = he.curve;
        const p0 = bg.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const result: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const u = i / (count - 1);
            const t = forward ? u : 1 - u;
            result.push(editLane().pointOnBezierGeneral(bg, t));
        }
        result[0] = origin.clone();
        result[count - 1] = dest.clone();
        return result;
    }

    if (he.curve.type === 'rational-bezier-general') {
        const rbg = he.curve;
        const p0 = rbg.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        const result: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const u = i / (count - 1);
            const t = forward ? u : 1 - u;
            result.push(editLane().pointOnRationalBezierGeneral(rbg, t));
        }
        result[0] = origin.clone();
        result[count - 1] = dest.clone();
        return result;
    }

    if (he.curve.type === 'ellipse') {
        const e = he.curve;
        const forward = conicWalksForward(he, e, origin, dest);
        const result: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const u = i / (count - 1);
            result.push(pointOnEllipse(e, forward ? u : 1 - u));
        }
        result[0] = origin.clone();
        result[count - 1] = dest.clone();
        return result;
    }

    if (he.curve.type !== 'arc') {
        const result: Vector3[] = [];
        for (let i = 0; i < count; i++) {
            const t = i / (count - 1);
            result.push(new Vector3().lerpVectors(origin, dest, t));
        }
        result[0] = origin.clone();
        result[count - 1] = dest.clone();
        return result;
    }

    const arc = he.curve;

    // Same forward/reverse disambiguation as tessellateHalfEdge: a
    // half-edge traverses the shared ArcCurve in whichever direction
    // puts its origin at the curve's t=0 endpoint (or t=1 if it owns
    // the reverse side of the twin pair).
    const isSelfLoop = he.twin?.vertex === he.vertex;
    let forward: boolean;
    if (isSelfLoop) {
        forward = selfLoopArcForward(he);
    } else {
        const p0 = pointOnArc(arc, 0);
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        forward = distFromOrigin <= distFromDest;
    }

    const result: Vector3[] = [];
    for (let i = 0; i < count; i++) {
        const u = i / (count - 1);
        const t = forward ? u : 1 - u;
        result.push(pointOnArc(arc, t));
    }
    result[0] = origin.clone();
    result[count - 1] = dest.clone();
    return result;
}

/**
 * Evaluate a half-edge at explicit parameter values in `[0, 1]` where
 * `u = 0` is the origin and `u = 1` is the destination. Straight
 * half-edges are linearly interpolated; arc half-edges are evaluated
 * via `pointOnArc` with the same forward/reverse disambiguation as
 * {@link sampleHalfEdgeUniform}.
 *
 * Endpoints at `u = 0` / `u = 1` are snapped to the exact origin /
 * destination vertex positions so that panel seams meet seamlessly
 * when adjacent panels share a boundary sample.
 *
 * Used by the host's custom panelization (ADR-011 step 3c) to sample the parent's
 * rails at the caller-supplied `uSamples` array — without re-sampling
 * at an arbitrary fine resolution and interpolating (which would be
 * lossy on curved rails).
 *
 * **Endpoint snapping contract.** Parameter values satisfying `u <= 0`
 * snap exactly to the half-edge's origin vertex; values with `u >= 1`
 * snap to the destination vertex. This is **strict equality** against
 * 0 and 1, not tolerance-based — a caller passing `u = 1e-10` will NOT
 * get the origin vertex; it'll get a rail evaluation at
 * `u = 1e-10`. Callers that need tolerance-based snapping (e.g.
 * the custom panelization accepting endpoints within `ENDPOINT_TOLERANCE`)
 * must normalize their parameters to exact 0 / 1 *before* calling this
 * function.
 *
 * @param he - The half-edge to sample.
 * @param params - Parameter values in `[0, 1]`. No monotonicity
 *        requirement is enforced here — callers validate that their
 *        rule's sample arrays are monotone.
 * @returns An array of `params.length` points, one per parameter.
 * @internal
 */
export function sampleHalfEdgeAtParameters(
    he: HalfEdge,
    params: number[],
): Vector3[] {
    const origin = he.twin ? he.twin.vertex.position : null;
    const dest = he.vertex.position;
    if (!origin) {
        const only = dest.clone();
        return params.map(() => only.clone());
    }

    if (isByValueSurfaceBorne(he.curve)) {
        // ADR-106 — same endpoint contract as every other kind here:
        // `u <= 0` is the origin vertex, `u >= 1` the destination.
        const pts = he.curve.type === 'surface-intersection'
            ? sampleSurfaceIntersection(he, origin, dest, params)
            : he.curve.type === 'trim-rim' ? rowEdgeHalfPointsAt(he.curve, origin, dest, params)
                : samplePatchIntersection(he, origin, dest, params);
        return params.map((u, i) => (u <= 0 ? origin.clone() : u >= 1 ? dest.clone() : pts[i]));
    }

    if (he.curve.type === 'surface-trim') {
        // ADR-026 §4c.4.2 — this sampler takes no mesh, so a trim reads
        // its host from the resolved-host cache: a developed arc and any
        // self-loop through their own evaluator, an open uv-line / uv-arc
        // on its host's rails. Only a trim with no host bound falls
        // through to the chord lerp below.
        const trim = he.curve;
        const selfLoop = he.twin?.vertex === he.vertex;
        if (selfLoop || isIntrinsicCircleTrim(trim)) {
            const pts = sampleResolvedTrim(he, resolveTrimHost(trim, undefined, true), params);
            if (pts) return pts;
        } else {
            const host = resolveTrimHost(trim, undefined, true);
            const ends = surfaceTrimPointsOnHost(trim, host, [0]);
            if (ends) {
                const forward = ends[0].distanceToSquared(origin) <= ends[0].distanceToSquared(dest);
                const pts = surfaceTrimPointsOnHost(trim, host, params.map((u) => (forward ? u : 1 - u))) as Vector3[];
                return params.map((u, i) => (u <= 0 ? origin.clone() : u >= 1 ? dest.clone() : pts[i]));
            }
            throw new SurfaceTrimUnresolved(host ? 'host-has-no-rails' : 'host-unresolved', trim.hostFaceId, host ? 'no rails' : 'no host bound');
        }
    }

    if (he.curve.type === 'bezier-cubic') {
        const bezier = he.curve;
        const p0 = bezier.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        return params.map((u) => {
            if (u <= 0) return origin.clone();
            if (u >= 1) return dest.clone();
            const t = forward ? u : 1 - u;
            return editLane().pointOnBezier(bezier, t);
        });
    }

    if (he.curve.type === 'rational-bezier-cubic') {
        const rb = he.curve;
        const p0 = rb.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        return params.map((u) => {
            if (u <= 0) return origin.clone();
            if (u >= 1) return dest.clone();
            const t = forward ? u : 1 - u;
            return editLane().pointOnRationalBezier(rb, t);
        });
    }

    if (he.curve.type === 'bezier-general') {
        const bg = he.curve;
        const p0 = bg.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        return params.map((u) => {
            if (u <= 0) return origin.clone();
            if (u >= 1) return dest.clone();
            const t = forward ? u : 1 - u;
            return editLane().pointOnBezierGeneral(bg, t);
        });
    }

    if (he.curve.type === 'rational-bezier-general') {
        const rbg = he.curve;
        const p0 = rbg.controls[0];
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        const forward = distFromOrigin <= distFromDest;
        return params.map((u) => {
            if (u <= 0) return origin.clone();
            if (u >= 1) return dest.clone();
            const t = forward ? u : 1 - u;
            return editLane().pointOnRationalBezierGeneral(rbg, t);
        });
    }

    if (he.curve.type === 'ellipse') {
        const e = he.curve;
        const forward = conicWalksForward(he, e, origin, dest);
        return params.map((u) => {
            if (u <= 0) return origin.clone();
            if (u >= 1) return dest.clone();
            return pointOnEllipse(e, forward ? u : 1 - u);
        });
    }

    if (he.curve.type !== 'arc') {
        return params.map((u) => {
            if (u <= 0) return origin.clone();
            if (u >= 1) return dest.clone();
            return new Vector3().lerpVectors(origin, dest, u);
        });
    }

    const arc = he.curve;

    // Same forward/reverse disambiguation as sampleHalfEdgeUniform.
    const isSelfLoop = he.twin?.vertex === he.vertex;
    let forward: boolean;
    if (isSelfLoop) {
        forward = selfLoopArcForward(he);
    } else {
        const p0 = pointOnArc(arc, 0);
        const distFromOrigin = p0.distanceToSquared(origin);
        const distFromDest = p0.distanceToSquared(dest);
        forward = distFromOrigin <= distFromDest;
    }

    return params.map((u) => {
        if (u <= 0) return origin.clone();
        if (u >= 1) return dest.clone();
        const t = forward ? u : 1 - u;
        return pointOnArc(arc, t);
    });
}

/**
 * Result of tessellating a face boundary: parallel arrays of dense
 * boundary points and the vertex id each point originated from.
 *
 * `vertexIds[i]` is the mesh vertex id when `points[i]` is a true
 * topological face corner, or `null` if the point is a synthetic
 * sample interior to an arc edge. The dense polygon never repeats
 * its closing point — the loop wraps implicitly from the last index
 * back to index 0.
 * @internal
 */
export interface TessellatedFaceBoundary {
    points: Vector3[];
    vertexIds: (string | null)[];
}

/**
 * Build the dense ordered boundary polygon of a face's outer loop by
 * tessellating each of its half-edges and concatenating them.
 * Adjacent edges share a vertex which is included only once at the
 * boundary.
 *
 * Only walks the OUTER loop. For faces with inner loops (holes), use
 * {@link tessellateFaceBoundaryAllLoops} to get outer + inner
 * boundaries together.
 *
 * @param mesh - The half-edge mesh.
 * @param face - The face to tessellate.
 * @param maxDeviation - Maximum chord-arc sag in world units.
 * @returns Dense boundary points + parallel vertex-id ownership map.
 * @internal
 */
export function tessellateFaceBoundary(
    mesh: HalfEdgeMesh,
    face: Face,
    maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION,
): TessellatedFaceBoundary {
    return tessellateSingleLoop(mesh, mesh.getFaceHalfEdges(face, 'outer'), maxDeviation);
}

/**
 * Result of tessellating every boundary loop of a face: the outer
 * loop plus one entry per inner loop (hole), in face-order.
 * @internal
 */
export interface TessellatedFaceBoundaryAll {
    outer: TessellatedFaceBoundary;
    innerLoops: TessellatedFaceBoundary[];
}

/**
 * Minimum rail sample count for ruled-face outer-loop tessellation
 * (ADR-006 H5b). Kept in sync with `MIN_RULED_SUBDIVISIONS` in
 * `RuledSurface.ts` (a file-local constant there — duplicated here
 * rather than shared because the two modules have deliberately
 * independent tessellation paths). Eight samples per rail captures
 * moderate twist in straight-rail ruled quads at negligible cost —
 * critical for faces with holes where earcut-with-holes needs enough
 * boundary points to produce plausible triangulation across the twist.
 */
const MIN_RULED_RAIL_SAMPLES = 8;

/**
 * Like {@link tessellateFaceBoundary} but also tessellates every
 * inner loop (hole) on the face. Used by the planar-face tessellator
 * (ADR-006 H5) to produce the flat coord array + hole indices that
 * earcut expects for polygons-with-holes.
 *
 * For ruled faces with inner loops (ADR-006 H5b) this dispatches to
 * a specialized outer-loop walker that densely samples the rails via
 * `sampleHalfEdgeUniform(rail, N)` with
 * `N = max(adaptive_count, MIN_RULED_RAIL_SAMPLES)`. This gives earcut
 * enough rail-tracking vertices to produce a triangulation that
 * follows the ruled boundary rather than drawing flat chords between
 * the 4 corner vertices. The face interior is still flat-triangulated
 * by earcut; genuinely curvature-tracking interior tessellation for
 * holed twisted ruled quads is future work (grid-cell 2D clip with
 * bilinear remap) and currently falls under the "mildly twisted quads
 * are visually acceptable, strongly twisted get approximated" carve-out.
 *
 * For ruled faces *without* holes, the caller (the host's renderer)
 * uses the strip tessellator directly and never calls this function.
 *
 * @param mesh - The half-edge mesh.
 * @param face - The face to tessellate.
 * @param maxDeviation - Maximum chord-arc sag in world units.
 * @returns Dense boundary points for outer + every inner loop.
 * @internal
 */
export function tessellateFaceBoundaryAllLoops(
    mesh: HalfEdgeMesh,
    face: Face,
    maxDeviation: ChordDeviation = OWN_SIZE_DEVIATION,
    /** Half-edge id → a finer deviation for that edge (`loopChordCaps`). */
    edgeCaps?: ReadonlyMap<string, number>,
): TessellatedFaceBoundaryAll {
    // Ruled dispatch fires only when the face has inner loops — that
    // is the case this function exists to serve. Without inner loops
    // the renderer uses the strip tessellator directly, so there's
    // no production path where a holes-free ruled face reaches this
    // function, and paying for dense rail sampling on every flat
    // quad (all quads are ruled per ADR-003) would be wasted work.
    const useRuledSampling =
        face.surface.kind === 'ruled' && face.innerLoops.length > 0;
    const outer = useRuledSampling
        ? tessellateRuledOuterLoop(mesh, face, maxDeviation)
        : tessellateSingleLoop(
            mesh,
            mesh.getFaceHalfEdges(face, 'outer'),
            maxDeviation,
            edgeCaps,
        );
    const innerLoops: TessellatedFaceBoundary[] = [];
    for (let i = 0; i < face.innerLoops.length; i++) {
        innerLoops.push(tessellateSingleLoop(
            mesh,
            mesh.getFaceHalfEdges(face, i),
            maxDeviation,
            edgeCaps,
        ));
    }
    return { outer, innerLoops };
}

/**
 * Tessellate a ruled face's outer loop with dense rail sampling.
 * Used by {@link tessellateFaceBoundaryAllLoops} on ruled faces so
 * earcut-with-holes (H5b) sees enough rail points to track twist on
 * straight-rail ruled quads. For every half-edge on the boundary
 * loop: if it is one of the face's ruled rails (`surface.railA` or
 * `surface.railB`), sample it uniformly at
 * `max(adaptive_count, MIN_RULED_RAIL_SAMPLES)` points; otherwise
 * (ruling edges — straight by ADR-002 invariant) fall back to the
 * adaptive `tessellateHalfEdge` which returns just endpoints.
 */
function tessellateRuledOuterLoop(
    mesh: HalfEdgeMesh,
    face: Face,
    maxDeviation: ChordDeviation,
): TessellatedFaceBoundary {
    const points: Vector3[] = [];
    const vertexIds: (string | null)[] = [];
    if (face.surface.kind !== 'ruled') return { points, vertexIds };
    const { railA, railB } = face.surface;

    // Resolve the sample count N using the same logic as the strip
    // tessellator so both paths agree on density.
    const adaptiveA = tessellateHalfEdge(railA, maxDeviation).length;
    const adaptiveB = tessellateHalfEdge(railB, maxDeviation).length;
    const N = Math.max(adaptiveA, adaptiveB, MIN_RULED_RAIL_SAMPLES);

    const halfEdges = mesh.getFaceHalfEdges(face, 'outer');
    for (let i = 0; i < halfEdges.length; i++) {
        const he = halfEdges[i];
        let segment: Vector3[];
        if (he === railA || he === railB) {
            // sampleHalfEdgeUniform traverses from the half-edge's
            // origin to its destination, so the resulting samples
            // follow the boundary walk direction without needing a
            // reverse.
            segment = sampleHalfEdgeUniform(he, N);
        } else {
            segment = tessellateHalfEdge(he, maxDeviation);
        }
        if (segment.length === 0) continue;

        const originId = he.twin?.vertex.id ?? null;
        const destId = he.vertex.id;
        const startIdx = i === 0 ? 0 : 1;
        for (let j = startIdx; j < segment.length; j++) {
            points.push(segment[j]);
            if (j === 0) vertexIds.push(originId);
            else if (j === segment.length - 1) vertexIds.push(destId);
            else vertexIds.push(null);
        }
    }

    // Dedup trailing closing point (same invariant as tessellateSingleLoop).
    if (points.length > 1 && closesOnItself(points)) {
        points.pop();
        vertexIds.pop();
    }
    return { points, vertexIds };
}

/**
 * A tessellated loop's closing-point dedupe band, as a fraction of the
 * loop's own extent (ADR-083 D1/D2: it compares a squared length): its
 * square is the absolute `1e-12` it replaced at unit extent.
 */
const LOOP_CLOSE_REL = APPROXIMATION_REL;

/** Is the loop's last point its first again (within {@link LOOP_CLOSE_REL} of its extent)? */
function closesOnItself(points: Vector3[]): boolean {
    const band = LOOP_CLOSE_REL * scaleFor(points);
    return points[0].distanceToSquared(points[points.length - 1]) <= band * band;
}

/**
 * Shared core: walk an ordered half-edge loop and produce its dense
 * boundary polygon + parallel vertex-id ownership map. Extracted so
 * the outer-loop and inner-loop entry points above don't duplicate
 * the boundary-assembly logic.
 */
function tessellateSingleLoop(
    mesh: HalfEdgeMesh,
    halfEdges: HalfEdge[],
    maxDeviation: ChordDeviation,
    edgeCaps?: ReadonlyMap<string, number>,
): TessellatedFaceBoundary {
    void mesh; // reserved for future use (currently only needs the edges)
    const points: Vector3[] = [];
    const vertexIds: (string | null)[] = [];
    if (halfEdges.length === 0) return { points, vertexIds };

    for (let i = 0; i < halfEdges.length; i++) {
        const he = halfEdges[i];
        const cap = edgeCaps?.get(he.id);
        const segment = tessellateHalfEdge(he, cap === undefined ? maxDeviation : Math.min(edgeDeviation(maxDeviation, he), cap));
        if (segment.length === 0) continue;

        // Origin id of this half-edge (= destination of previous one).
        // For all but the first edge we drop the leading sample because
        // it was already pushed by the previous edge.
        const originId = he.twin?.vertex.id ?? null;
        const destId = he.vertex.id;

        const startIdx = i === 0 ? 0 : 1;
        for (let j = startIdx; j < segment.length; j++) {
            points.push(segment[j]);
            // Mark only the true topological endpoints — arc samples
            // in between are synthetic and have no vertex id.
            if (j === 0) {
                vertexIds.push(originId);
            } else if (j === segment.length - 1) {
                vertexIds.push(destId);
            } else {
                vertexIds.push(null);
            }
        }
    }

    // Drop the trailing duplicate of the first point (the loop closes
    // back at index 0 because the last edge's destination is the first
    // edge's origin).
    if (points.length > 1 && closesOnItself(points)) {
        points.pop();
        vertexIds.pop();
    }
    return { points, vertexIds };
}


/**
 * The middle of an arc or ellipse edge (empty for any other curve): a
 * conic shorter than the deviation tessellates to its chord, but a face
 * between that chord and the rim (a sliver) is its bulge, and a polygon
 * winding read without it can turn over.
 * @internal
 */
export function conicMiddle(he: HalfEdge): Vector3[] {
    if (he.curve.type === 'arc') return [pointOnArc(he.curve, 0.5)];
    if (he.curve.type === 'ellipse') return [pointOnEllipse(he.curve, 0.5)];
    return [];
}
