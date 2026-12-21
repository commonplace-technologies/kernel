/**
 * ADR-031 F5c — R² unfolding of a tangent-developable surface.
 *
 * A tangent-developable surface `S(t, s) = c(t) + s · c'(t)` unfolds to
 * R² from its directrix alone. The reason is intrinsic:
 *
 *   - The surface is the envelope of the tangent lines of `c`. Each
 *     ruling is the line `c(t) + s · ĉ(t)` for `t` fixed.
 *   - The tangent plane to the surface is constant along each ruling
 *     (Gaussian curvature `K ≡ 0` off the edge of regression, by
 *     construction — see ADR-031 §D4 and `TangentDevelopableMath.ts`).
 *   - The second derivative `c''(t)` of the directrix lies in the
 *     surface's tangent plane at `c(t)` (it's one of the two spanning
 *     vectors with `c'(t)`; the surface normal is `c' × c''`). Hence
 *     `c''` has **no component normal to the surface**, so the entire
 *     curvature of `c` is tangential — i.e. equal to the geodesic
 *     curvature of `c` on the surface.
 *
 * Consequence: the directrix, unfolded into R², becomes a 2D curve with
 * the **same arc-length parameterization and the same curvature** as
 * the 3D directrix. The rulings, which are straight on the surface,
 * remain straight after unfolding and meet the unfolded directrix at
 * the same angles (which, by the tangent-developable construction,
 * are 0° — the rulings ARE the directrix tangents).
 *
 * ## Algorithm — integrated development
 *
 * 1. Sample the 3D directrix finely (at least `FINE_STEPS` steps, an
 *    even number per output step): base point, unit tangent, and
 *    parameter speed `|c'(t)|`.
 * 2. Lay out the 2D directrix step by step. Its developed heading at
 *    `t` is the heading at the step's start plus `∫κ ds` since (all of
 *    the curvature geodesic; `κ·|c'| = |c' × c''|/|c'|²` read from the
 *    first form), and its run is `∫ |c'(t)|·(cos φ(t), sin φ(t)) dt`,
 *    both by five-point Gauss–Legendre quadrature. (The angle between
 *    the step's end tangents, which this replaced, is a chord of the
 *    tangent's path on the unit sphere: short of `∫κ ds` wherever the
 *    curve twists, a 5e-8 relative error on a cubic rail. It is kept
 *    across a step that holds an inflection, where `κ` has a kink.) Not exact (no closed form exists for a
 *    general directrix), but high order: a plane directrix develops
 *    onto itself to rounding.
 * 3. Build the output grid: the point at `(t_i, s_j)` develops to
 *    `d_2D(t_i) + s_j·|c'(t_i)|·T_2D(t_i)` — the ruling laid along the
 *    developed tangent.
 * 4. Diagnostic — `maxDistortion`: every grid edge and cell diagonal is
 *    a straight run in `(t, s)`; its length through the true surface
 *    and through the development, each measured along the fine samples
 *    (Richardson-extrapolated chord sums), must agree for an isometry.
 *    The largest relative difference is reported.
 *
 * ## SVG conventions
 *
 * Match the existing Phase D unfold output (`Unfold.ts`):
 *  - viewBox covers the 2D extents with a 5% padding margin.
 *  - Y axis is flipped for SVG's Y-down convention.
 *  - Boundary: solid black polyline, closed with `Z`.
 *  - Rulings: dashed gray lines (50% dash duty cycle).
 *  - Stroke widths scale with viewBox extent (0.4% / 0.2%).
 *  - Pixel dimensions = `nominalExtent · unitScale` (default 100×).
 *
 * ## Why this is not the generic Phase D approach
 *
 * `Unfold.ts::unfoldGeneral` walks a quad strip and lays each quad flat
 * by the law of cosines: second order in the sample spacing. Here every
 * ruling is a straight line of the surface and the directrix's
 * geodesic curvature is its whole curvature, so the development is an
 * integral of the directrix alone, taken to high order.
 *
 * ## Edge of regression caveat
 *
 * The parameterization `S(t, s)` is singular at `s = 0` along the
 * directrix (the surface degenerates to a row of identical points).
 * Callers wanting a clean strip should use a non-zero-spanning
 * `sRange` (e.g. `[0.1, 1.0]` or `[-1, -0.1]`) — see ADR-031 §D3.
 * The unfold algorithm handles `s = 0` correctly (the directrix
 * unfolds as a 1D curve in the 2D pattern), but the strip will have
 * zero width at that row.
 */
import { Vector2, Vector3 } from './linear';
import {
    firstFormTangentDevelopable,
    directrixTurning,
    rulingAt,
    type TangentDevelopableSurface,
} from './TangentDevelopableMath';
import { PARAM_RESOLUTION, UNIT_ZERO } from './tolerances/basis';
import * as libm from './fdlibm';

// ─────────────────────────────────────────────────────────────────────
// Public types
// ─────────────────────────────────────────────────────────────────────

/**
 * Optional SVG-styling overrides. All fields default to the Phase D
 * conventions (see `Unfold.ts::generateSVG` for the reference).
 * @internal
 */
export interface SVGOptions {
    /**
     * SVG pixel units per world-space modeler unit. Default `100` —
     * a 1-modeler-unit rectangle renders at 100×100 SVG units. Match
     * the existing Phase D SVG output.
     */
    unitScale?: number;
    /**
     * Override the boundary stroke width in viewBox units. By default
     * the boundary stroke is `0.4%` of the viewBox width — matches
     * Phase D's proportional scaling so the line weight reads the
     * same regardless of pattern size.
     */
    strokeWidth?: number;
    /** Boundary stroke color. Default `'#000'`. */
    boundaryStroke?: string;
    /** Ruling stroke color. Default `'#999'` (rendered dashed). */
    rulingStroke?: string;
    /** Whether to draw the internal ruling lines. Default `true`. */
    drawRulings?: boolean;
}

/**
 * Result of unfolding a tangent-developable patch to R².
 * @internal
 */
export interface TangentDevelopableUnfoldResult {
    /**
     * 2D coordinates of the surface samples, laid out as a
     * `(densityT + 1) × (densityS + 1)` row-major grid:
     * `uv[i * (densityS + 1) + j]` is the unfolded image of the 3D
     * sample at `(t_i, s_j)`.
     *
     * Row `i` is the 2D image of the `i`-th ruling — a straight
     * segment of length `|sRange[1] − sRange[0]|` (the 3D ruling
     * length, preserved by isometry).
     */
    uv: readonly Vector2[];
    /**
     * The four 2D boundary corners in winding order:
     *   `[ (t=0, s=sMin), (t=1, s=sMin), (t=1, s=sMax), (t=0, s=sMax) ]`.
     *
     * Useful for callers that just want the outline of a flattened
     * strip without re-walking the `uv` grid.
     */
    corners2D: readonly [Vector2, Vector2, Vector2, Vector2];
    /**
     * SVG string of the flat pattern. Self-contained — includes the
     * `<svg>` element with `xmlns`, `viewBox`, `width`, and `height`
     * attributes. Boundary is a closed path; rulings (if enabled) are
     * dashed gray lines inside the boundary.
     */
    svg: string;
    /**
     * Diagnostic — the **maximum isometric distortion**: the largest
     * relative difference between an edge's length on the surface and
     * on the pattern, over every edge of the output grid (along the
     * rulings, across them at each `s`) and both diagonals of each cell.
     * Each length is measured along the run's fine samples, through the
     * true surface point and through its developed image, so it is the
     * integration's own error, not a chord effect of the surface's bend.
     * Rounding-level for a plane directrix; small but not zero for a
     * twisted one, and larger across an inflection (a singular ruling).
     */
    maxDistortion: number;
}

// ─────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────

/**
 * Unfold a tangent-developable patch to R² by integrating its
 * development (the directrix's curvature, all of it geodesic) to high
 * order; `maxDistortion` measures the error that is left.
 *
 * @param surface - The tangent-developable surface to unfold.
 * @param densityT - Number of subdivisions along the directrix.
 *                   Must be a positive integer. Higher → lower
 *                   discretization error in the unfolded directrix.
 * @param densityS - Number of subdivisions across the ruling. Must
 *                   be a positive integer. Each ruling unfolds as a
 *                   straight line, so any positive value is exact;
 *                   higher values give more rendering granularity in
 *                   the SVG.
 * @param svgOptions - Optional SVG-styling overrides (units, strokes,
 *                   ruling-render). Defaults match the existing Phase
 *                   D unfold output.
 * @returns 2D grid, corners, SVG, and a distortion diagnostic.
 *
 * @throws If `densityT < 1`, `densityS < 1`, either density is not a
 *         finite integer, `sRange` is inverted (`s_min > s_max`),
 *         `sRange` contains non-finite values, or the directrix has
 *         a zero-speed sample (cusp or stationary point) that would
 *         make the unfolding ambiguous.
 * @internal
 */
export function unfoldTangentDevelopable(
    surface: TangentDevelopableSurface,
    densityT: number,
    densityS: number,
    svgOptions?: SVGOptions,
): TangentDevelopableUnfoldResult {
    // ─── 1. Validate inputs ────────────────────────────────────────
    if (!Number.isFinite(densityT) || !Number.isInteger(densityT) || densityT < 1) {
        throw new Error(
            `unfoldTangentDevelopable: densityT must be a positive integer ` +
            `(got ${densityT}).`,
        );
    }
    if (!Number.isFinite(densityS) || !Number.isInteger(densityS) || densityS < 1) {
        throw new Error(
            `unfoldTangentDevelopable: densityS must be a positive integer ` +
            `(got ${densityS}).`,
        );
    }
    const [sMin, sMax] = surface.sRange;
    if (!Number.isFinite(sMin) || !Number.isFinite(sMax)) {
        throw new Error(
            `unfoldTangentDevelopable: sRange components must be finite ` +
            `(got [${sMin}, ${sMax}]).`,
        );
    }
    if (sMin > sMax) {
        throw new Error(
            `unfoldTangentDevelopable: sRange has s_min > s_max ` +
            `([${sMin}, ${sMax}]).`,
        );
    }

    // ─── 2–3. Develop the directrix ────────────────────────────────
    // On a fine grid of `M = N·K` steps, read back every `K`-th step: a
    // ruling at each output sample (`developDirectrix`).
    const N = densityT;
    // Even, so each edge's length can be read at two spacings (step 5).
    const K = 2 * Math.max(1, Math.ceil(FINE_STEPS / (2 * N)));
    const { base3D, unitTangents3D, parameterSpeeds, directrix2D, heading } = developDirectrix(surface, N * K);
    const at2D = (k: number, s: number) => new Vector2(
        directrix2D[k].x + s * parameterSpeeds[k] * libm.cos(heading[k]),
        directrix2D[k].y + s * parameterSpeeds[k] * libm.sin(heading[k]),
    );
    const at3D = (k: number, s: number) => base3D[k].clone().addScaledVector(unitTangents3D[k], s * parameterSpeeds[k]);

    // ─── 4. Build the (densityT+1) × (densityS+1) 2D grid ──────────
    // A ruling develops straight, along the developed tangent, its points
    // at their distance `s·|c'(t)|` from the directrix.
    const sAt = (j: number) => sMin + (sMax - sMin) * (j / densityS);
    const uv: Vector2[] = [];
    for (let i = 0; i <= N; i++) {
        for (let j = 0; j <= densityS; j++) uv.push(at2D(i * K, sAt(j)));
    }

    // ─── 5. Compute maxDistortion ──────────────────────────────────
    // Every edge of the grid — along the rulings, across them at each
    // `s`, and each cell's two diagonals — is a straight run in `(t, s)`.
    // Its length on the surface and on the pattern are each measured
    // along the fine samples of that run, through the true surface point
    // and through the developed one: equal for an isometry, whatever the
    // surface's bend in space. The largest relative difference is the
    // distortion.
    let maxDistortion = 0;
    // Each run's length is its chord sum at the fine spacing and at twice
    // it, extrapolated (Richardson): a chord sum falls short of a curve
    // by the square of the spacing, and the surface curve bends in space
    // where its developed image does not.
    const runLength = (points: ReadonlyArray<Vector2 | Vector3>) => {
        let fine = 0, coarse = 0;
        for (let q = 1; q < points.length; q++) fine += (points[q] as Vector3).distanceTo(points[q - 1] as Vector3);
        for (let q = 2; q < points.length; q += 2) coarse += (points[q] as Vector3).distanceTo(points[q - 2] as Vector3);
        return points.length > 2 ? (4 * fine - coarse) / 3 : fine;
    };
    const measure = (k0: number, s0: number, k1: number, s1: number) => {
        const steps = k1 === k0 ? 1 : Math.abs(k1 - k0);
        const run3D: Vector3[] = [], run2D: Vector2[] = [];
        for (let q = 0; q <= steps; q++) {
            const k = k0 + Math.sign(k1 - k0) * q;
            const s = s0 + ((s1 - s0) * q) / steps;
            run3D.push(at3D(k, s)); run2D.push(at2D(k, s));
        }
        const len3D = runLength(run3D), len2D = runLength(run2D);
        // ADR-083: zero sentinel — guards the ratio, not a size test.
        if (len3D > UNIT_ZERO) maxDistortion = Math.max(maxDistortion, Math.abs(len2D - len3D) / len3D);
        else maxDistortion = Math.max(maxDistortion, len2D);
    };
    for (let i = 0; i <= N; i++) {
        for (let j = 0; j <= densityS; j++) {
            if (j < densityS) measure(i * K, sAt(j), i * K, sAt(j + 1));
            if (i < N) measure(i * K, sAt(j), (i + 1) * K, sAt(j));
            if (i < N && j < densityS) {
                measure(i * K, sAt(j), (i + 1) * K, sAt(j + 1));
                measure(i * K, sAt(j + 1), (i + 1) * K, sAt(j));
            }
        }
    }

    // ─── 6. Extract the four corners ───────────────────────────────
    // Winding order: t=0/s=sMin → t=1/s=sMin → t=1/s=sMax → t=0/s=sMax.
    // This matches the boundary winding used in `Unfold.ts` for
    // cylindrical / conical / general-developable strips: rail A
    // (sMin) bottom-to-top, then the trailing ruling, then rail B
    // (sMax) top-to-bottom, then the leading ruling.
    const corner_00 = uv[0];
    const corner_N0 = uv[N * (densityS + 1)];
    const corner_NS = uv[N * (densityS + 1) + densityS];
    const corner_0S = uv[densityS];
    const corners2D: [Vector2, Vector2, Vector2, Vector2] = [
        corner_00.clone(),
        corner_N0.clone(),
        corner_NS.clone(),
        corner_0S.clone(),
    ];

    // ─── 7. Build the SVG ──────────────────────────────────────────
    // Boundary polyline: walk j=0 (sMin) from i=0..N, then the
    // trailing ruling (i=N, j=0..densityS), then j=densityS (sMax)
    // from i=N..0, then the leading ruling (i=0, j=densityS..0).
    const boundary2D: Vector2[] = [];
    for (let i = 0; i <= N; i++) {
        boundary2D.push(uv[i * (densityS + 1)]);
    }
    for (let j = 1; j <= densityS; j++) {
        boundary2D.push(uv[N * (densityS + 1) + j]);
    }
    for (let i = N - 1; i >= 0; i--) {
        boundary2D.push(uv[i * (densityS + 1) + densityS]);
    }
    for (let j = densityS - 1; j >= 1; j--) {
        boundary2D.push(uv[j]);
    }

    // Ruling segments (i-th ruling = uv[i, 0] → uv[i, densityS]).
    const rulings2D: [Vector2, Vector2][] = [];
    for (let i = 0; i <= N; i++) {
        rulings2D.push([
            uv[i * (densityS + 1)],
            uv[i * (densityS + 1) + densityS],
        ]);
    }

    const svg = generateUnfoldSVG(boundary2D, rulings2D, svgOptions);

    return {
        uv,
        corners2D,
        svg,
        maxDistortion,
    };
}

// ─────────────────────────────────────────────────────────────────────
// Internal helpers
// ─────────────────────────────────────────────────────────────────────

/** Fine integration steps across the directrix, at least (each output step is split evenly). */
const FINE_STEPS = 256;

/** Gauss–Legendre nodes and weights on `[-1, 1]`, five points. */
const GL_NODES = [0, -0.5384693101056831, 0.5384693101056831, -0.9061798459386640, 0.9061798459386640];
const GL_WEIGHTS = [0.5688888888888889, 0.4786286704993665, 0.4786286704993665, 0.2369268850561891, 0.2369268850561891];

/** The directrix developed on a fine grid of `M` steps (see the module doc, steps 1–2). */
interface DevelopedDirectrix {
    /** `t` of fine step `k` is `k / M`. */
    M: number;
    base3D: Vector3[];
    unitTangents3D: Vector3[];
    parameterSpeeds: number[];
    directrix2D: Vector2[];
    heading: number[];
    /** The developed heading's gain from fine step `k`'s start to `t` (within the step), signed for the page. */
    gain: (k: number, t: number) => number;
}

/**
 * Develop the directrix on `M` fine steps. At each fine sample, the 3D
 * base point, unit tangent and parameter speed `|c'(t)|` (the factor that
 * turns the surface's `s` into length along the ruling); then the 2D
 * directrix, a plane curve with the directrix's arc length and its
 * curvature (all of it geodesic: `c''` lies in the tangent plane). Its
 * developed heading at `t` is the heading at the step's start plus the
 * integral of its curvature since; each fine step's run is
 * `∫ |c'(t)|·(cos φ(t), sin φ(t)) dt`, by five-point Gauss–Legendre
 * quadrature. The turn's sense is the surface's: its normal is
 * `s·(c'' × c')`, the same way round along the whole strip, so the
 * developed directrix turns one way, clockwise where the strip lies on
 * the forward tangents (`s > 0`).
 */
function developDirectrix(surface: TangentDevelopableSurface, M: number): DevelopedDirectrix {
    const base3D: Vector3[] = [];
    const unitTangents3D: Vector3[] = [];
    const parameterSpeeds: number[] = [];
    for (let k = 0; k <= M; k++) {
        const t = k / M;
        const ruling = rulingAt(surface, t);
        if (ruling.direction.length() < PARAM_RESOLUTION) {
            throw new Error(
                `unfoldTangentDevelopable: degenerate directrix at t=${t} ` +
                `(zero-speed point — c'(t) = 0). Tangent-developable ` +
                `surfaces require a non-zero directrix tangent at every ` +
                `sample. Re-author the directrix or restrict the ` +
                `sampling away from cusps.`,
            );
        }
        base3D.push(ruling.base);
        unitTangents3D.push(ruling.direction);
        parameterSpeeds.push(speedAt(surface, t));
    }
    const [sMin, sMax] = surface.sRange;
    const sProbe = pickStableProbe(sMin, sMax);
    const sense = sProbe !== null && sProbe < 0 ? 1 : -1;
    const turned = (from: Vector3, to: Vector3) => sense * libm.atan2(new Vector3().crossVectors(from, to).length(), from.dot(to));
    // A step holding an inflection (the turning vector reverses: the
    // surface is singular there) has a kink in `κ`, which quadrature reads
    // poorly; across it the heading gains the angle between the tangents.
    const inflected: boolean[] = [];
    for (let k = 0; k < M; k++) {
        const b0 = directrixTurning(surface, k / M);
        inflected.push([...GL_NODES.map((x) => (k + (1 + x) / 2) / M), (k + 1) / M].some((t) => directrixTurning(surface, t).dot(b0) <= 0));
    }
    const gain = (k: number, t: number): number => {
        const t0 = k / M;
        if (!(t > t0)) return 0;
        if (inflected[k]) return turned(unitTangents3D[k], rulingAt(surface, t).direction);
        return sense * gauss((x) => directrixTurning(surface, x).length(), t0, t);
    };
    const directrix2D: Vector2[] = [new Vector2(0, 0)];
    const heading: number[] = [0];
    for (let k = 0; k < M; k++) {
        const run = stepRun(surface, (t) => gain(k, t), heading[k], k / M, (k + 1) / M);
        directrix2D.push(new Vector2(directrix2D[k].x + run.x, directrix2D[k].y + run.y));
        heading.push(heading[k] + gain(k, (k + 1) / M));
    }
    return { M, base3D, unitTangents3D, parameterSpeeds, directrix2D, heading, gain };
}

/** `∫ g` over `[a, b]` by five-point Gauss–Legendre. */
function gauss(g: (t: number) => number, a: number, b: number): number {
    const half = (b - a) / 2;
    let n = 0;
    for (let i = 0; i < GL_NODES.length; i++) n += GL_WEIGHTS[i] * g(a + half * (1 + GL_NODES[i]));
    return half * n;
}

/** The developed directrix's run from `t0` to `t1` (within one fine step), its heading at `t0` being `h0` and `gain(t)` since. */
function stepRun(
    surface: TangentDevelopableSurface,
    gain: (t: number) => number,
    h0: number,
    t0: number,
    t1: number,
): Vector2 {
    const half = (t1 - t0) / 2;
    let dx = 0, dy = 0;
    for (let g = 0; g < GL_NODES.length; g++) {
        const t = t0 + half * (1 + GL_NODES[g]);
        const phi = h0 + gain(t);
        const w = GL_WEIGHTS[g] * half * speedAt(surface, t);
        dx += w * libm.cos(phi); dy += w * libm.sin(phi);
    }
    return new Vector2(dx, dy);
}

/**
 * A tangent developable's development as a map, read at any `(t, s)`.
 * @internal
 */
export interface TangentDevelopmentMap {
    /** The page point of the surface point `S(t, s)`: the same frame as {@link unfoldTangentDevelopable}'s grid. */
    at(t: number, s: number): Vector2;
    /**
     * The `(t, s)` of the surface point nearest `p` along the rulings (`t`
     * in `[0, 1]`), and `p`'s distance from that ruling's line. `null`
     * when no ruling passes near.
     */
    paramOf(p: Vector3): { t: number; s: number; dist: number } | null;
}

/** Coarse `t` steps {@link TangentDevelopmentMap.paramOf} scans before it refines. */
const PARAM_SCAN = 128;
/** Golden-section steps that refine it (the bracket shrinks to `0.618^n` of a scan step). */
const PARAM_REFINE = 72;

/**
 * The development of `surface` as a map (`at`) and its inverse on the
 * surface (`paramOf`), integrated as {@link unfoldTangentDevelopable}
 * integrates it, to the same order. `at` at a fine node is the grid's
 * point; between nodes it integrates the step's part by the same rule.
 *
 * `paramOf` reads `t` as the ruling whose line passes nearest `p` (a
 * scan, then golden section), and `s` along it. On the edge of
 * regression (`s = 0`) the distance has a double root in `t`, so `t` is
 * found only to the square root of rounding; the point it names, and its
 * page image, move by the square of that, which is rounding again.
 * @throws As {@link unfoldTangentDevelopable}, on a zero-speed directrix.
 * @internal
 */
export function tangentDevelopmentMap(surface: TangentDevelopableSurface): TangentDevelopmentMap {
    const dev = developDirectrix(surface, FINE_STEPS);
    const { M } = dev;
    const at = (t: number, s: number): Vector2 => {
        const tc = Math.min(1, Math.max(0, t));
        const k = Math.min(M - 1, Math.floor(tc * M));
        const t0 = k / M;
        const run = tc > t0 ? stepRun(surface, (x) => dev.gain(k, x), dev.heading[k], t0, tc) : new Vector2();
        const h = dev.heading[k] + dev.gain(k, tc);
        const r = s * speedAt(surface, tc);
        return new Vector2(dev.directrix2D[k].x + run.x + r * libm.cos(h), dev.directrix2D[k].y + run.y + r * libm.sin(h));
    };
    const read = (p: Vector3, t: number) => {
        const { base, direction } = rulingAt(surface, t);
        const v = p.clone().sub(base);
        const along = v.dot(direction);
        return { t, s: along / speedAt(surface, t), dist: v.addScaledVector(direction, -along).length() };
    };
    const [sMin, sMax] = surface.sRange;
    const margin = Math.max(sMax - sMin, PARAM_RESOLUTION);
    const golden = (p: Vector3, lo: number, hi: number) => {
        const g = (Math.sqrt(5) - 1) / 2;
        let a = hi - g * (hi - lo), b = lo + g * (hi - lo);
        let fa = read(p, a).dist, fb = read(p, b).dist;
        for (let n = 0; n < PARAM_REFINE; n++) {
            if (fa <= fb) { hi = b; b = a; fb = fa; a = hi - g * (hi - lo); fa = read(p, a).dist; }
            else { lo = a; a = b; fa = fb; b = lo + g * (hi - lo); fb = read(p, b).dist; }
        }
        return read(p, (lo + hi) / 2);
    };
    const paramOf = (p: Vector3) => {
        // The scan: every local minimum of the distance to a ruling's line
        // with `s` near the strip's range (a ruling's line runs on past the
        // strip, and may pass a point of the strip far along it), each
        // refined; the nearest wins.
        const scan = Array.from({ length: PARAM_SCAN + 1 }, (_, i) => read(p, i / PARAM_SCAN));
        const inRange = (r: { s: number }) => r.s >= sMin - margin && r.s <= sMax + margin;
        let best: { t: number; s: number; dist: number } | null = null;
        for (let i = 0; i <= PARAM_SCAN; i++) {
            const r = scan[i];
            if (!inRange(r)) continue;
            if ((i > 0 && scan[i - 1].dist < r.dist) || (i < PARAM_SCAN && scan[i + 1].dist < r.dist)) continue;
            const refined = golden(p, Math.max(0, r.t - 1 / PARAM_SCAN), Math.min(1, r.t + 1 / PARAM_SCAN));
            const pick = refined.dist <= r.dist ? refined : r;
            if (!best || pick.dist < best.dist) best = pick;
        }
        return best;
    };
    return { at, paramOf };
}

/** The directrix's parameter speed `|c'(t)|`, from the first form (`G = |S_s|²`). */
function speedAt(surface: TangentDevelopableSurface, t: number): number {
    return firstFormTangentDevelopable(surface, t, 0).ds_ds_norm;
}

/**
 * Pick a stable ruling parameter for surface-normal extraction.
 *
 * The tangent-developable parameterization is singular at `s = 0`
 * (the edge of regression). Picking an `s` value as far as possible
 * from `0` within `[sMin, sMax]` gives the most numerically robust
 * cross-product `S_t × S_s`.
 *
 * Returns `null` only if `[sMin, sMax]` is a single point at zero,
 * in which case the surface is degenerate (zero-area strip exactly
 * on the edge of regression) and the unfold's turning-angle sign is
 * moot.
 */
function pickStableProbe(sMin: number, sMax: number): number | null {
    if (sMin === sMax && sMin === 0) return null;
    // If sRange is entirely positive (or entirely negative), pick the
    // endpoint farther from zero. If sRange straddles zero, pick the
    // endpoint with the larger absolute value.
    if (Math.abs(sMin) >= Math.abs(sMax) && Math.abs(sMin) > 0) return sMin;
    if (Math.abs(sMax) > 0) return sMax;
    return null;
}

/**
 * Generate an SVG string for the unfolded pattern. Matches the Phase D
 * conventions from `Unfold.ts::generateSVG` while exposing a small
 * style-override surface for callers.
 */
function generateUnfoldSVG(
    boundary: readonly Vector2[],
    rulings: readonly [Vector2, Vector2][],
    options: SVGOptions | undefined,
): string {
    if (boundary.length < 3) return '';

    const unitScale = options?.unitScale ?? 100;
    const boundaryStroke = strokeColor(options?.boundaryStroke, '#000');
    const rulingStroke = strokeColor(options?.rulingStroke, '#999');
    const drawRulings = options?.drawRulings ?? true;

    // Bounding box of the boundary polyline, with 5% padding (Phase D
    // convention).
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of boundary) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
    }
    const extent = Math.max(maxX - minX, maxY - minY);
    const pad = extent * 0.05;
    const vbX = minX - pad;
    const vbW = (maxX - minX) + 2 * pad;
    const vbH = (maxY - minY) + 2 * pad;

    // Default proportional stroke widths from Phase D.
    const boundarySw = options?.strokeWidth ?? vbW * 0.004;
    const rulingSw = vbW * 0.002;
    const dashLen = vbW * 0.008;

    // Y-flip for SVG's Y-down convention (matches Phase D).
    const pathPoints = boundary.map((p, i) => {
        const cmd = i === 0 ? 'M' : 'L';
        return `${cmd}${fmt(p.x)},${fmt(-p.y)}`;
    }).join(' ');

    const rulingLines = drawRulings
        ? rulings.map(([a, b]) =>
            `<line x1="${fmt(a.x)}" y1="${fmt(-a.y)}" ` +
            `x2="${fmt(b.x)}" y2="${fmt(-b.y)}" ` +
            `stroke="${rulingStroke}" stroke-width="${fmt(rulingSw)}" ` +
            `stroke-dasharray="${fmt(dashLen)},${fmt(dashLen)}"/>`,
        ).join('\n  ')
        : '';

    // Nominal pixel dimensions = bounding-box extent × unitScale.
    // Mirrors Phase D's "round(nominalWidth * 100)" pattern.
    const widthPx = Math.round((maxX - minX) * unitScale);
    const heightPx = Math.round((maxY - minY) * unitScale);

    return `<svg xmlns="http://www.w3.org/2000/svg" ` +
        `viewBox="${fmt(vbX)} ${fmt(-maxY - pad)} ${fmt(vbW)} ${fmt(vbH)}" ` +
        `width="${widthPx}" height="${heightPx}">\n` +
        `  <g fill="none">\n` +
        (rulingLines.length > 0 ? `  ${rulingLines}\n` : '') +
        `  <path d="${pathPoints} Z" stroke="${boundaryStroke}" ` +
        `stroke-width="${fmt(boundarySw)}" fill="rgba(200,220,255,0.15)"/>\n` +
        `  </g>\n` +
        `</svg>`;
}

/**
 * A stroke color as written into an attribute: a hex color, a color
 * name or an `rgb()`/`rgba()` of numbers; anything else (a quote, a
 * `url(…)`) takes `fallback`.
 */
function strokeColor(c: unknown, fallback: string): string {
    return typeof c === 'string' && /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]{1,24}|rgba?\([0-9.,%\s]{1,48}\))$/.test(c) ? c : fallback;
}

/** Format a number for SVG output (4 decimal places, matches Phase D). */
function fmt(n: number): string {
    // A value that is not finite (a degenerate piece) writes as 0, never `NaN` in a coordinate.
    return Number.isFinite(n) ? n.toFixed(4) : '0';
}
