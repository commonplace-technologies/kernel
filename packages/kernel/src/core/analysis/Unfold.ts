/**
 * Phase D — R² unfolding of developable ruled faces.
 *
 * A developable surface can be isometrically "unrolled" into a flat 2D
 * pattern — the mapping preserves arc lengths, angles, and areas.
 * This is the product payoff of the Shelden-informed kernel strategy:
 * cladding templates, paneling layouts, and sheet-metal flat patterns.
 *
 * Three unfolding strategies, one per canonical developable form:
 *
 * 1. **Cylindrical** (Level 1, parallel rulings): a RIGHT cylinder
 *    (rulings square to the rails) unfolds to a rectangle. Width = arc
 *    length of the rail. Height = ruling length.
 *
 * 2. **Conical** (Level 2a, converging rulings): a RIGHT CIRCULAR cone
 *    (every rail point the same distance from the apex) unfolds to an
 *    annular sector. Inner/outer radii = ruling lengths from apex.
 *    Sector angle = arc length / radius.
 *
 *    A circular cylinder or cone is recognized off its rails first
 *    (`circularFace`, ADR-134 D2) and laid out from its frame, a full
 *    turn included; it is `exact`. Otherwise both closed forms are
 *    checked against the samples; an oblique cylinder or cone goes to
 *    the strip walk (3) instead. They are `exact` (every sample lands
 *    where the development puts it) only on an arc or straight rail,
 *    whose length is known exactly.
 *
 * 3. **General developable** (Level 3, general rulings with K=0):
 *    incremental geodesic unfolding — walk along the directrix, at
 *    each ruling rotate the ruling into the 2D plane using the
 *    dihedral angle between successive ruling planes. Approximate
 *    but convergent with sample count.
 *
 * Output is a set of 2D polylines (boundary + rulings) suitable for
 * rendering as SVG or exporting to DXF.
 *
 * See Shelden Ch VII.I (Isometries) and Figure VI-23E.
 */
import { Vector2, Vector3 } from '../math/linear';
import type { Face, HalfEdge } from '../half-edge/HalfEdgeMesh';
import { halfEdgeCurveLength } from '../half-edge/CurvedEdgeGeometry';
import {
    faceSurfaceToMathSurface,
    hasRails,
    isTangentDevelopable,
    isRationalBezierBicubicPatchFace,
    isNurbsSurfaceBicubicFace,
} from '../half-edge/FaceSurface';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { degenerateDistanceFloor, RESIDUAL_REL, scaleFor } from '../math/ScaleRelativeTolerance';
import { unfoldTangentDevelopable } from '../math/TangentDevelopableUnfold';
import { isDevelopable } from './Developability';
import { classifyRuling } from './RulingClassifier';
import { circularFace } from './CircularFace';
import type { CircularRailPair } from '../math/RailPairCircular';
import { RULING_PARALLEL_SIN_SQ, STRIP_COLLAPSE_REL } from '../math/tolerances/other';
import { ZERO_VECTOR_LENGTH } from '../math/tolerances/shared';
import { hypot2 } from '../math/hypot';
import * as libm from '../math/fdlibm';

/**
 * Default sample count for unfolding. Higher = more accurate boundary
 * approximation for curved rails.
 */
const DEFAULT_UNFOLD_SAMPLES = 16;

// ─────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────

/**
 * Result of unfolding a developable face into R² (flat pattern).
 *
 * All coordinates are in world units. The pattern is positioned with
 * rail A along the bottom edge, starting at the origin.
 * @internal
 */
export interface UnfoldResult {
    /** 2D boundary polygon of the flat pattern (closed, CCW). */
    boundary: Vector2[];
    /**
     * Ruling lines in 2D — each is a pair [bottom, top] connecting
     * corresponding points on the two unfolded rails.
     */
    rulings: [Vector2, Vector2][];
    /** Unfolded rail A points (bottom edge of the pattern). */
    railA2D: Vector2[];
    /** Unfolded rail B points (top edge of the pattern). */
    railB2D: Vector2[];
    /** Total arc length of rail A (width of pattern for cylinders). */
    railALength: number;
    /** Total arc length of rail B. */
    railBLength: number;
    /** SVG string of the flat pattern with rulings. */
    svg: string;
    /**
     * Whether every sample lands where the exact development puts it (a
     * closed form on rails of known length). `false` for the strip walk
     * and the tangent developable's integration, which approximate it.
     */
    exact: boolean;
    /**
     * The tangent developable's measured distortion (largest relative
     * length error of the pattern's edges and diagonals), when known.
     */
    maxDistortion?: number;
}

// ─────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a developable ruled face into a flat 2D pattern.
 *
 * Returns null if the face is not ruled, not developable, or cannot
 * be unfolded (degenerate geometry).
 *
 * @param face The face to unfold.
 * @param sampleCount Number of samples along the rails.
 * @param skipDevelopabilityCheck If true, skips the isDevelopable test
 *        (use when you've already validated). Default false.
 * @internal
 */
export function unfoldFace(
    face: Face,
    sampleCount: number = DEFAULT_UNFOLD_SAMPLES,
    skipDevelopabilityCheck: boolean = false,
): UnfoldResult | null {
    if (face.surface.kind === 'planar') return null;
    // ADR-031 F5c-kernel — tangent-developable unfold dispatches into
    // `unfoldTangentDevelopable` (math substrate from an earlier change), which
    // uses the analytic geodesic-preserving algorithm. Developable by
    // construction, so the developability check is skipped here.
    if (isTangentDevelopable(face.surface)) {
        return unfoldTangentDevelopableFace(face, sampleCount);
    }
    // ADR-009 F5a Phase 3d-kernel — rational bicubic Bezier patches
    // are GENERALLY non-developable: `K` varies across the patch and
    // there's no isometric flattening into the plane. Return `null` as
    // a normal outcome (mirroring the non-developable-general-ruled
    // fall-through below) — NOT a thrown error. Consumers that want
    // a flat pattern need to subdivide the patch into a developable
    // approximation (future slice; conceptually a quilt of strips).
    if (isRationalBezierBicubicPatchFace(face.surface)) return null;
    // ADR-035 Phase 1 — NURBS surface faces are GENERALLY non-
    // developable, same family of deferral as rational-bezier-bicubic-
    // patch above. Return `null` (not a throw) so consumers treat
    // "no flat pattern available" as a normal outcome.
    if (isNurbsSurfaceBicubicFace(face.surface)) return null;
    if (!hasRails(face.surface)) return null;

    if (!skipDevelopabilityCheck && !isDevelopable(face)) {
        return null;
    }

    // A circular cylinder or cone (ADR-134 D2): its development in closed
    // form from the recognized frame, a full turn included.
    const circular = circularFace(face);
    if (circular) return unfoldCircular(circular, sampleCount);

    const ruling = classifyRuling(face);

    if (ruling === 'parallel') {
        return unfoldCylindrical(face, sampleCount);
    }
    if (ruling === 'converging') {
        return unfoldConical(face, sampleCount);
    }
    // General developable
    return unfoldGeneral(face, sampleCount);
}

// ─────────────────────────────────────────────────────────────────────
// Circular cylinder or cone (recognized)
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a face the recognizer reads as a circular cylinder or cone
 * (`circularFace`): rings of radius `rA`, `rB` at heights `zA`, `zB` on
 * one axis, swept through `w`. Every length comes from the frame, so a
 * full turn (whose first and last rulings coincide, where the apex
 * estimate from two rulings has nothing to go on) unrolls the same as a
 * part turn, and the rails' lengths are `|w|·r`, not chord sums.
 *
 * - Cylinder (`rA = rB`): a rectangle `|w|·r` by `|zB − zA|`.
 * - Cone: an annular sector about the apex, of radii `rA·L/|rB − rA|`
 *   and `rB·L/|rB − rA|` (`L` the slant length) and angle
 *   `|w|·|rB − rA|/L`.
 *
 * Rail samples are uniform in the rail's angle (`sampleHalfEdgeUniform`
 * on an arc), so sample `i` is at `u = i / (N − 1)`. Same layout as the
 * sampled closed forms: rail A along `y = 0` (cylinder) or at its own
 * radius about the origin (cone).
 */
function unfoldCircular(c: CircularRailPair, N: number): UnfoldResult | null {
    if (N < 2) return null;
    const dr = c.rB - c.rA, dz = c.zB - c.zA;
    const slant = hypot2(dr, dz);
    const sweep = Math.abs(c.w);
    const lenA = sweep * c.rA, lenB = sweep * c.rB;
    if (!(slant > 0) || !(Math.max(lenA, lenB) > 0)) return null;
    const railA2D: Vector2[] = [];
    const railB2D: Vector2[] = [];
    const rulings: [Vector2, Vector2][] = [];
    // The radii differ by rounding only: a cylinder, laid out as one.
    const cylinder = Math.abs(dr) <= RESIDUAL_REL * slant;
    const RA = cylinder ? 0 : (c.rA * slant) / Math.abs(dr);
    const RB = cylinder ? 0 : (c.rB * slant) / Math.abs(dr);
    const sector = cylinder ? 0 : (sweep * Math.abs(dr)) / slant;
    for (let i = 0; i < N; i++) {
        const u = i / (N - 1);
        let a: Vector2, b: Vector2;
        if (cylinder) {
            a = new Vector2(u * lenA, 0);
            b = new Vector2(u * lenA, slant);
        } else {
            const cos = libm.cos(u * sector), sin = libm.sin(u * sector);
            a = new Vector2(RA * cos, RA * sin);
            b = new Vector2(RB * cos, RB * sin);
        }
        railA2D.push(a);
        railB2D.push(b);
        rulings.push([a.clone(), b.clone()]);
    }
    const boundary = [...railA2D, ...railB2D.slice().reverse()];
    const w = cylinder ? lenA : 2 * Math.max(RA, RB);
    const h = cylinder ? slant : 2 * Math.max(RA, RB);
    return {
        boundary,
        rulings,
        railA2D,
        railB2D,
        railALength: lenA,
        railBLength: lenB,
        svg: generateSVG(boundary, rulings, w, h),
        exact: true,
    };
}

// ─────────────────────────────────────────────────────────────────────
// Cylindrical unfold (Level 1)
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a cylindrical (parallel ruling) face to a rectangle.
 *
 * The surface is a right cylinder segment: rail A and rail B are
 * congruent curves separated by a constant translation vector.
 * The flat pattern is a rectangle with:
 * - Width = arc length of rail A
 * - Height = length of any ruling (constant for parallel rulings)
 *
 * Rail A is placed along the x-axis from (0,0) to (width,0).
 * Rail B runs from (0,height) to (width,height).
 * Intermediate points are spaced by arc-length proportion.
 */
function unfoldCylindrical(face: Face, N: number): UnfoldResult | null {
    if (!hasRails(face.surface)) return null;
    const { railA, railB } = face.surface;

    const aSamples = sampleHalfEdgeUniform(railA, N);
    const bSamples = sampleHalfEdgeUniform(railB, N).slice().reverse();
    if (aSamples.length !== N || bSamples.length !== N) return null;

    // Ruling height = distance between corresponding rail points
    // (constant for parallel, use first ruling)
    const rulingHeight = aSamples[0].distanceTo(bSamples[0]);
    const zero = zeroLengthFloor(aSamples, bSamples);
    if (computePolylineLength(aSamples) < zero || rulingHeight < zero) return null;
    // An oblique cylinder (rulings not square to the rails) does not
    // unroll to a rectangle: its rails unroll to curves. Walk its strip.
    if (!isRightCylinder(aSamples, bSamples)) return unfoldGeneral(face, N);

    // Place rail A along x-axis, at each sample's distance along the curve.
    const cumulativeLen = alongCurve(aSamples, railA);
    const totalLenA = cumulativeLen[N - 1];
    const railA2D: Vector2[] = [];
    const railB2D: Vector2[] = [];
    const rulings: [Vector2, Vector2][] = [];

    for (let i = 0; i < N; i++) {
        const x = cumulativeLen[i];
        railA2D.push(new Vector2(x, 0));
        railB2D.push(new Vector2(x, rulingHeight));
        rulings.push([new Vector2(x, 0), new Vector2(x, rulingHeight)]);
    }

    // Boundary: bottom (railA L→R), right edge, top (railB R→L), left edge
    const boundary = [
        ...railA2D,
        ...railB2D.slice().reverse(),
    ];

    const railBLength = alongCurve(bSamples, railB)[N - 1];
    const svg = generateSVG(boundary, rulings, totalLenA, rulingHeight);

    return {
        boundary,
        rulings,
        railA2D,
        railB2D,
        railALength: totalLenA,
        railBLength,
        svg,
        exact: knownLength(railA),
    };
}

// ─────────────────────────────────────────────────────────────────────
// Conical unfold (Level 2a)
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a conical (converging ruling) face to an annular sector.
 *
 * The surface is a cone frustum: all rulings converge to a common
 * apex. The flat pattern is a sector of an annulus:
 * - Outer radius R = distance from apex to rail A points
 * - Inner radius r = distance from apex to rail B points
 * - Sector angle θ = arc length of rail A / R
 *
 * The apex is placed at the origin. Rail A sweeps from angle 0 to θ
 * at radius R. Rail B sweeps at radius r.
 */
function unfoldConical(face: Face, N: number): UnfoldResult | null {
    if (!hasRails(face.surface)) return null;
    const { railA, railB } = face.surface;

    const aSamples = sampleHalfEdgeUniform(railA, N);
    const bSamples = sampleHalfEdgeUniform(railB, N).slice().reverse();
    if (aSamples.length !== N || bSamples.length !== N) return null;

    // Estimate apex: extend rulings to their convergence point.
    // For a true cone, all rulings meet at one point. Use the first
    // and last rulings to estimate the apex.
    const apex = estimateApex(aSamples[0], bSamples[0], aSamples[N - 1], bSamples[N - 1]);
    if (!apex) {
        // Rulings are parallel — fall back to cylindrical unfold
        return unfoldCylindrical(face, N);
    }

    // Compute radii from apex
    const outerR = apex.distanceTo(aSamples[0]);
    const innerR = apex.distanceTo(bSamples[0]);
    if (outerR < zeroLengthFloor(aSamples, bSamples)) return null;
    // An oblique cone (rail points at different distances from the apex)
    // does not unroll to an annular sector. Walk its strip.
    if (!isRightCircularCone(apex, aSamples, bSamples)) return unfoldGeneral(face, N);

    // Sector angle: total arc length of rail A divided by outer radius
    const cumulativeLen = alongCurve(aSamples, railA);
    const totalLenA = cumulativeLen[N - 1];
    const sectorAngle = totalLenA / outerR;

    // Generate 2D points on the annular sector
    const railA2D: Vector2[] = [];
    const railB2D: Vector2[] = [];
    const rulings: [Vector2, Vector2][] = [];

    for (let i = 0; i < N; i++) {
        const angle = (cumulativeLen[i] / totalLenA) * sectorAngle;
        const cos = libm.cos(angle);
        const sin = libm.sin(angle);

        const aPoint = new Vector2(outerR * cos, outerR * sin);
        const bPoint = new Vector2(innerR * cos, innerR * sin);
        railA2D.push(aPoint);
        railB2D.push(bPoint);
        rulings.push([aPoint.clone(), bPoint.clone()]);
    }

    // Boundary: outer arc (railA), right ruling, inner arc (railB reversed), left ruling
    const boundary = [
        ...railA2D,
        ...railB2D.slice().reverse(),
    ];

    const railBLength = alongCurve(bSamples, railB)[N - 1];
    const width = outerR * 2;
    const height = outerR * 2;
    const svg = generateSVG(boundary, rulings, width, height);

    return {
        boundary,
        rulings,
        railA2D,
        railB2D,
        railALength: totalLenA,
        railBLength,
        svg,
        exact: knownLength(railA),
    };
}

// ─────────────────────────────────────────────────────────────────────
// General developable unfold (Level 3)
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a general developable ruled face via incremental geodesic
 * unfolding along the ruling hinges.
 *
 * Algorithm: walk along the directrix. At each successive ruling,
 * compute the dihedral angle between the current strip quad's plane
 * and the next quad's plane. Rotate the next ruling into the 2D
 * plane by this angle, accumulating the 2D positions.
 *
 * Shelden's Figure VI-23E shows such a developed mapping for a Bézier
 * patch; the thesis does not give the method.
 */
function unfoldGeneral(face: Face, N: number): UnfoldResult | null {
    if (!hasRails(face.surface)) return null;
    const { railA, railB } = face.surface;

    const aSamples = sampleHalfEdgeUniform(railA, N);
    const bSamples = sampleHalfEdgeUniform(railB, N).slice().reverse();
    if (aSamples.length !== N || bSamples.length !== N) return null;

    // Start: place the first ruling vertically from origin
    const firstRulingLen = aSamples[0].distanceTo(bSamples[0]);
    if (firstRulingLen < zeroLengthFloor(aSamples, bSamples)) return null;

    const railA2D: Vector2[] = [new Vector2(0, 0)];
    const railB2D: Vector2[] = [new Vector2(0, firstRulingLen)];

    // Walk along the strip, unfolding each successive quad
    for (let i = 1; i < N; i++) {
        // 3D edge lengths for the current strip segment
        const edgeLenA = aSamples[i - 1].distanceTo(aSamples[i]);
        const rulingLen = aSamples[i].distanceTo(bSamples[i]);
        const edgeLenB = bSamples[i - 1].distanceTo(bSamples[i]);
        const diagLen = aSamples[i].distanceTo(bSamples[i - 1]);

        // Unfold triangle 1: (A[i-1], A[i], B[i-1])
        // A[i-1] is already placed. A[i] is at distance edgeLenA from A[i-1].
        // Place A[i] by computing the angle at A[i-1] in triangle
        // (A[i-1], A[i], B[i-1]) using the law of cosines.
        const prevA = railA2D[i - 1];
        const prevB = railB2D[i - 1];

        // Direction from prevA toward prevB (the previous ruling direction in 2D)
        const prevRulingDir = new Vector2().subVectors(prevB, prevA);
        const prevRulingAngle = libm.atan2(prevRulingDir.y, prevRulingDir.x);

        // Angle at A[i-1] in the quad, using triangle (A[i-1], A[i], B[i-1]):
        // We know: side opposite A[i-1] = diagLen, sides adjacent = edgeLenA and prevRulingLen
        const prevRulingLen = prevRulingDir.length();
        const angleAtPrevA = triangleAngle(edgeLenA, prevRulingLen, diagLen);

        // Place A[i] using the "unfold triangles" approach. A development
        // keeps the strip's orientation: every quad lands on the same side
        // of the ruling before it (rail A on the right of A→B), whichever
        // way the surface bends in space. Taking the side from the 3D
        // dihedral folded an S-curve's strip back over itself at each
        // inflection.
        const newAAngle = prevRulingAngle - angleAtPrevA;
        const newA = new Vector2(
            prevA.x + edgeLenA * libm.cos(newAAngle),
            prevA.y + edgeLenA * libm.sin(newAAngle),
        );
        railA2D.push(newA);

        // Triangle 2 of the quad: (A[i], B[i-1], B[i])
        // B[i] is at distance rulingLen from A[i] and edgeLenB from B[i-1].
        // Angle at A[i] between edge A[i]→B[i-1] and edge A[i]→B[i].
        const angleAtNewA = triangleAngle(rulingLen, diagLen, edgeLenB);

        // Direction from A[i] to B[i-1]
        const toBPrev = libm.atan2(prevB.y - newA.y, prevB.x - newA.x);
        // B[i] lies across the diagonal from A[i-1]: clockwise from it, as A[i] is from the ruling.
        const newBAngle = toBPrev - angleAtNewA;
        const newB = new Vector2(
            newA.x + rulingLen * libm.cos(newBAngle),
            newA.y + rulingLen * libm.sin(newBAngle),
        );
        railB2D.push(newB);
    }

    // Build rulings
    const rulings: [Vector2, Vector2][] = [];
    for (let i = 0; i < N; i++) {
        rulings.push([railA2D[i].clone(), railB2D[i].clone()]);
    }

    // Boundary
    const boundary = [
        ...railA2D,
        ...railB2D.slice().reverse(),
    ];

    const railALength = computePolylineLength(aSamples);
    const railBLength = computePolylineLength(bSamples);

    // Compute bounding box for SVG
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of boundary) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
    }
    const svg = generateSVG(boundary, rulings, maxX - minX, maxY - minY);

    return {
        boundary,
        rulings,
        railA2D,
        railB2D,
        railALength,
        railBLength,
        svg,
        exact: false,
    };
}

/**
 * The strip unroll on its own, for any developable rail-pair face,
 * whatever its rulings: `FlatPattern`'s fallback for the torsal faces
 * `RuledDevelopment` has no closed form for yet (oblique and Bézier-rail
 * cylinders, oblique cones, general Shelden strips). It never applies
 * the cylindrical / conical closed forms above, which assume a RIGHT
 * cylinder and a RIGHT CIRCULAR cone. Approximate: each strip between
 * adjacent rulings is laid flat as two triangles, so the error falls
 * with the square of the sample spacing.
 * @internal
 */
export function unfoldRuledStrip(face: Face, sampleCount: number): UnfoldResult | null {
    return unfoldGeneral(face, sampleCount);
}

// ─────────────────────────────────────────────────────────────────────
// Tangent-developable unfold (Level 3-analytic, ADR-031 F5c)
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a `tangent-developable` face into an `UnfoldResult` by
 * delegating to the analytic geodesic-preserving algorithm in
 * `unfoldTangentDevelopable` (math substrate).
 *
 * Tangent-developable surfaces are developable by construction
 * (K = 0 everywhere except along the edge of regression), so the
 * developability check is skipped. The math substrate's
 * `maxDistortion` diagnostic confirms numerical correctness; we
 * propagate it via the SVG and ignore it here (the public
 * `UnfoldResult` shape has no distortion field — consistent with the
 * three legacy unfold paths above).
 *
 * Mapping math → kernel result:
 * - `railA2D` ← s = sMin column (j = 0)  →  rendered as the bottom
 *   edge of the pattern, matching the `UnfoldResult` convention.
 * - `railB2D` ← s = sMax column (j = densityS)  →  top edge.
 * - `boundary` ← railA2D forward, railB2D reversed, closed.
 * - `rulings` ← straight segments from railA2D[i] to railB2D[i] for
 *   each ruling i (corresponds to a 3D tangent line at directrix(t_i)).
 * - `railALength` / `railBLength` ← polyline arc length of each rail
 *   in 2D (equal to the 3D arc length by isometry, modulo discrete
 *   sampling).
 *
 * @param face A face whose `surface.kind === 'tangent-developable'`.
 * @param sampleCount Number of subdivisions along the directrix
 *        (passed through to `densityT`). `densityS = 1` is sufficient
 *        because each ruling is straight; the SVG renders one
 *        boundary line per ruling regardless.
 */
function unfoldTangentDevelopableFace(
    face: Face,
    sampleCount: number,
): UnfoldResult | null {
    if (!isTangentDevelopable(face.surface)) return null;
    const mathSurface = faceSurfaceToMathSurface(face.surface);
    const densityT = sampleCount;
    const densityS = 1; // each ruling is a straight line; 1 subdivision is exact
    let result;
    try {
        result = unfoldTangentDevelopable(mathSurface, densityT, densityS);
    } catch {
        // Degenerate directrix (e.g. coincident control points → zero
        // tangent) — surface to caller as null per the public contract.
        return null;
    }
    const stride = densityS + 1;
    const railA2D: Vector2[] = [];
    const railB2D: Vector2[] = [];
    for (let i = 0; i <= densityT; i++) {
        railA2D.push(result.uv[i * stride + 0].clone());
        railB2D.push(result.uv[i * stride + densityS].clone());
    }
    const rulings: [Vector2, Vector2][] = railA2D.map((a, i) => [a.clone(), railB2D[i].clone()]);
    const boundary: Vector2[] = [
        ...railA2D.map((p) => p.clone()),
        ...railB2D.slice().reverse().map((p) => p.clone()),
    ];
    return {
        boundary,
        rulings,
        railA2D,
        railB2D,
        railALength: polylineLength2D(railA2D),
        railBLength: polylineLength2D(railB2D),
        svg: result.svg,
        exact: false,
        maxDistortion: result.maxDistortion,
    };
}

/** Sum of segment lengths of a 2D polyline. */
function polylineLength2D(points: Vector2[]): number {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        total += points[i].distanceTo(points[i - 1]);
    }
    return total;
}

// ─────────────────────────────────────────────────────────────────────
// SVG generation
// ─────────────────────────────────────────────────────────────────────

/**
 * Generate an SVG string for a flat pattern with boundary and rulings.
 */
function generateSVG(
    boundary: Vector2[],
    rulings: [Vector2, Vector2][],
    nominalWidth: number,
    nominalHeight: number,
): string {
    if (boundary.length < 3) return '';

    // Compute bounding box with padding
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of boundary) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
    }
    const pad = Math.max(maxX - minX, maxY - minY) * 0.05;
    const vbX = minX - pad;
    const vbW = (maxX - minX) + 2 * pad;
    const vbH = (maxY - minY) + 2 * pad;

    // Boundary path — flip Y for SVG coordinate system (Y-down)
    const pathPoints = boundary.map((p, i) => {
        const cmd = i === 0 ? 'M' : 'L';
        return `${cmd}${fmt(p.x)},${fmt(-p.y)}`;
    }).join(' ');

    // Ruling lines
    const rulingLines = rulings.map(([a, b]) =>
        `<line x1="${fmt(a.x)}" y1="${fmt(-a.y)}" x2="${fmt(b.x)}" y2="${fmt(-b.y)}" ` +
        `stroke="#999" stroke-width="${fmt(vbW * 0.002)}" stroke-dasharray="${fmt(vbW * 0.008)},${fmt(vbW * 0.008)}"/>`
    ).join('\n  ');

    // Stroke width proportional to pattern size
    const sw = vbW * 0.004;

    return `<svg xmlns="http://www.w3.org/2000/svg" ` +
        `viewBox="${fmt(vbX)} ${fmt(-maxY - pad)} ${fmt(vbW)} ${fmt(vbH)}" ` +
        `width="${Math.round(nominalWidth * 100)}" height="${Math.round(nominalHeight * 100)}">\n` +
        `  <g fill="none">\n` +
        `  ${rulingLines}\n` +
        `  <path d="${pathPoints} Z" stroke="#000" stroke-width="${fmt(sw)}" fill="rgba(200,220,255,0.15)"/>\n` +
        `  </g>\n` +
        `</svg>`;
}

/** Format a number for SVG attributes: meters to six places, a micron. */
function fmt(n: number): string {
    // A value that is not finite (a degenerate piece) writes as 0, never `NaN` in a coordinate.
    return Number.isFinite(n) ? n.toFixed(6) : '0';
}

// ─────────────────────────────────────────────────────────────────────
// Geometry helpers
// ─────────────────────────────────────────────────────────────────────

/** Total polyline length through a sequence of 3D points. */
function computePolylineLength(points: Vector3[]): number {
    let len = 0;
    for (let i = 1; i < points.length; i++) {
        len += points[i - 1].distanceTo(points[i]);
    }
    return len;
}

/** Cumulative arc lengths along a polyline (first entry = 0). */
function cumulativeArcLengths(points: Vector3[]): number[] {
    const result = [0];
    for (let i = 1; i < points.length; i++) {
        result.push(result[i - 1] + points[i - 1].distanceTo(points[i]));
    }
    return result;
}

/**
 * Two rulings whose directions make `sin²θ` below this are parallel in
 * {@link estimateApex} (dimensionless, ADR-083 D1).
 */
const RULING_PARALLEL_SINSQ = RULING_PARALLEL_SIN_SQ;

/**
 * Below what length a strip's rail, ruling or apex radius has collapsed:
 * `1e-12` of the rails' extent (ADR-083 D2; the old absolute 1e-12 at unit
 * extent, and the old value itself for rails of no extent).
 */
function zeroLengthFloor(a: readonly Vector3[], b: readonly Vector3[]): number {
    return degenerateDistanceFloor(scaleFor([...a, ...b]), STRIP_COLLAPSE_REL);
}

/**
 * Each sample's distance along the rail it was taken from: the chord sums
 * scaled to the curve's own length, which is exact on an arc (its uniform
 * samples are evenly spaced along it) and on a line.
 */
function alongCurve(samples: readonly Vector3[], rail: HalfEdge): number[] {
    const chords = cumulativeArcLengths(samples as Vector3[]);
    const total = chords[chords.length - 1];
    const length = halfEdgeCurveLength(rail);
    if (!(total > 0) || !(length > 0)) return chords;
    return chords.map((c) => (c * length) / total);
}

/** Whether a rail's samples sit at known distances along it: a line or an arc. */
function knownLength(rail: HalfEdge): boolean {
    return rail.curve.type === 'line' || rail.curve.type === 'arc';
}

/**
 * Whether the strip between two sampled rails is a RIGHT cylinder: every
 * ruling the same vector, square to the rail it leaves.
 */
function isRightCylinder(a: readonly Vector3[], b: readonly Vector3[]): boolean {
    const d = new Vector3().subVectors(b[0], a[0]);
    const h = d.length();
    const band = RESIDUAL_REL * scaleFor([...a, ...b]);
    const chord = new Vector3();
    for (let i = 0; i < a.length; i++) {
        if (new Vector3().subVectors(b[i], a[i]).sub(d).length() > band) return false;
        if (i === 0) continue;
        chord.subVectors(a[i], a[i - 1]);
        if (Math.abs(chord.dot(d)) > RESIDUAL_REL * chord.length() * h) return false;
    }
    return true;
}

/**
 * Whether the strip between two sampled rails is a RIGHT CIRCULAR cone
 * about `apex`: each rail's samples all the same distance from it.
 */
function isRightCircularCone(apex: Vector3, a: readonly Vector3[], b: readonly Vector3[]): boolean {
    const band = RESIDUAL_REL * scaleFor([...a, ...b, apex]);
    const ra = apex.distanceTo(a[0]), rb = apex.distanceTo(b[0]);
    return a.every((p) => Math.abs(apex.distanceTo(p) - ra) <= band)
        && b.every((p) => Math.abs(apex.distanceTo(p) - rb) <= band);
}

/**
 * Estimate the apex (convergence point) of two ruling lines.
 * Returns null if the rulings are parallel.
 */
function estimateApex(
    a0: Vector3, b0: Vector3,
    a1: Vector3, b1: Vector3,
): Vector3 | null {
    // Ruling 0: a0 + t*(b0 - a0)
    // Ruling 1: a1 + s*(b1 - a1)
    // Find the closest point of approach (approximate intersection)
    const d0 = new Vector3().subVectors(b0, a0);
    const d1 = new Vector3().subVectors(b1, a1);
    const w0 = new Vector3().subVectors(a0, a1);

    const a = d0.dot(d0);
    const b = d0.dot(d1);
    const c = d1.dot(d1);
    const d = d0.dot(w0);
    const e = d1.dot(w0);

    // `denom = |d0|²|d1|² sin²θ` is a length⁴: compare the sine², not the
    // raw value (ADR-083 D1). At unit rulings this is the absolute `1e-12`
    // it was; before, rulings shorter than ~1e-3 always read as parallel.
    const denom = a * c - b * b;
    if (Math.abs(denom) < RULING_PARALLEL_SINSQ * a * c) return null; // parallel

    const t = (b * e - c * d) / denom;

    return new Vector3().copy(a0).addScaledVector(d0, t);
}

/**
 * Angle at vertex A in a triangle with sides a (opposite A), b, c
 * (adjacent to A). Uses law of cosines: cos(A) = (b² + c² − a²) / (2bc).
 * Returns angle in radians. Clamps to [0, π] for safety.
 */
function triangleAngle(adjacent1: number, adjacent2: number, opposite: number): number {
    // ADR-083: zero sentinel — guards the law-of-cosines division, not a size test.
    if (adjacent1 < ZERO_VECTOR_LENGTH || adjacent2 < ZERO_VECTOR_LENGTH) return 0;
    const cosA = (adjacent1 * adjacent1 + adjacent2 * adjacent2 - opposite * opposite) /
        (2 * adjacent1 * adjacent2);
    return libm.acos(Math.max(-1, Math.min(1, cosA)));
}
