/**
 * ADR-009 F5a Phase 3d — rational bicubic Bezier surface math substrate.
 *
 * Companion to `RationalBezierMath.ts` (which handles 1D rational
 * cubic Bezier curves). This module adds the **2D parameter domain**
 * version — rational bicubic Bezier patches — the surface analog of
 * the curve substrate.
 *
 * A rational bicubic Bezier patch carries a 4×4 net of control points
 * and weights. Its evaluation is the tensor product of two 1D
 * cubic rational Beziers:
 *
 *     S(u, v) = (Σ_i Σ_j B_i(u) B_j(v) w_{i,j} P_{i,j})
 *             / (Σ_i Σ_j B_i(u) B_j(v) w_{i,j})
 *
 * where `B_k(t)` is the cubic Bernstein basis. We implement
 * evaluation by tensor-product de Casteljau in homogeneous
 * coordinates: reduce each row of the 4×4 net in `u` to get a
 * 4-control 1D intermediate, then reduce that intermediate in `v`.
 * Numerically stable for all (u, v).
 *
 * ## What this change ships
 *
 * - `RationalBezierBicubicPatch` interface — 4×4 control net + 4×4
 *   weight net, both row-major (length 16).
 * - `pointOnRationalBezierBicubic(patch, u, v)` — exact evaluation
 *   via tensor-product de Casteljau in homogeneous coordinates.
 * - `tessellateRationalBezierBicubic(patch, density)` — uniform
 *   sampling on a `(density + 1) × (density + 1)` grid in (u, v).
 *
 * ## What this change explicitly does NOT do (deferred F5a Phase 3d-kernel+)
 *
 * - **No `FaceSurface` admission.** The kernel's `FaceSurface`
 *   variants do not yet include a `'rational-bezier-bicubic'` kind.
 *   That's a follow-up kernel slice (Phase 3d-kernel) — similar in
 *   scope to ADR-009 F2's `developable-bezier` face admission.
 * - **No tessellator integration.** Face tessellation in
 *   host code dispatches on the existing `FaceSurface`
 *   kinds. Once kernel admission lands, this module's
 *   `tessellateRationalBezierBicubic` is the natural backbone for
 *   that path.
 * - **No NURBS import.** This is the *math* substrate. Parsing IFC /
 *   STEP NURBS surfaces into rational Bezier patches is the
 *   `NurbsSurfaceMath.ts` companion + the IFC/STEP parsers (Phase
 *   3b/c-surface).
 * - **No higher-degree input.** Bicubic only (`p_u = p_v = 3`), for
 *   parity with the rest of the F5a family. Mixed-degree
 *   (e.g. `(3, n)`) is F5b territory.
 *
 * Reference: Piegl & Tiller, *The NURBS Book*, §1.8 (tensor-product
 * Bezier surfaces), §1.5 (de Casteljau evaluation).
 */

import { Vector3 } from './linear';
import { VANISHING_FLOOR } from './tolerances/math';
import { SingularRationalEvaluation } from '../half-edge/DegeneracyErrors';

// ─── Type ───────────────────────────────────────────────────────────

/**
 * A rational bicubic Bezier patch — a 4×4 net of control points and
 * weights covering the unit (u, v) square.
 *
 * **Storage.** Both `controls` and `weights` are flat row-major
 * arrays of length 16:
 *
 *     controls[i * 4 + j] = P_{i, j}
 *     weights[i * 4 + j]  = w_{i, j}
 *
 * with `i` indexing the u-direction and `j` indexing the v-direction.
 * So a constant-u row is four consecutive entries, and a constant-v
 * column is every 4th entry. Choice of row-major-with-u-outer is
 * conventional for tensor-product Bezier surfaces.
 *
 * **Semantics.**
 *
 *     S(u, v) = (Σ_{i=0..3} Σ_{j=0..3} B_i(u) B_j(v) w_{i,j} P_{i,j})
 *             / (Σ_{i=0..3} Σ_{j=0..3} B_i(u) B_j(v) w_{i,j})
 *
 * for `u, v ∈ [0, 1]`, where `B_k(t)` is the cubic Bernstein basis.
 *
 * **Weights must be positive** (`w_{i,j} > 0`). Zero or negative
 * weights produce singular evaluations; functions in this module
 * assume positive weights.
 *
 * **Identity case.** With all weights equal, the rational form
 * collapses to the non-rational bicubic Bezier patch. Use the
 * weighted form when weights vary (NURBS pieces, exact conics in
 * either parameter direction).
 * @internal
 */
export interface RationalBezierBicubicPatch {
    /** Marks a rational bicubic Bézier patch. */
    readonly type: 'rational-bezier-bicubic';
    /**
     * 4×4 control net, row-major: `controls[i * 4 + j] = P_{i,j}`,
     * with `i` indexing the u-direction and `j` the v-direction.
     */
    readonly controls: readonly Vector3[];
    /**
     * 4×4 weight net, row-major: `weights[i * 4 + j] = w_{i,j}`.
     * Length 16. Each weight must be positive.
     */
    readonly weights: readonly number[];
}

// ─── Evaluation ─────────────────────────────────────────────────────

/**
 * Evaluate a rational bicubic Bezier patch at parameters
 * `(u, v) ∈ [0, 1]²` via tensor-product de Casteljau in homogeneous
 * coordinates.
 *
 * Algorithm:
 *   1. Lift each control + weight to homogeneous 4D:
 *      `H_{i,j} = (w_{i,j} P_{i,j}, w_{i,j})`.
 *   2. **U-pass.** For each `i ∈ {0..3}`, run cubic de Casteljau in
 *      `u` over the four homogeneous controls `H_{i,0..3}` of row `i`.
 *      Wait — that's the **V-pass** for our row-major-with-u-outer
 *      layout. Re-read: `controls[i * 4 + j]` means row `i` is a
 *      constant-`i` (= constant-`u`) row of varying `j` (= varying
 *      `v`). So reducing along row `i` in `j` reduces along `v`.
 *   3. Decide the order. Either order works (tensor-product
 *      symmetry). We pick: **reduce each constant-`i` row in `v`
 *      first** (this is cheap — `j` varies inside the row, four
 *      contiguous entries), yielding an intermediate `H'_i` for each
 *      of the four rows. Then **reduce the 4-element column
 *      `H'_{0..3}` in `u`** to a single homogeneous point.
 *   4. Project back to 3D: `S = (x/w, y/w, z/w)`.
 *
 * Matches the corner cases exactly:
 *   `pointOnRationalBezierBicubic(P, 0, 0)` === `P.controls[0]`
 *   `pointOnRationalBezierBicubic(P, 1, 0)` === `P.controls[12]`
 *   `pointOnRationalBezierBicubic(P, 0, 1)` === `P.controls[3]`
 *   `pointOnRationalBezierBicubic(P, 1, 1)` === `P.controls[15]`
 *
 * @param patch - The rational bicubic Bezier patch.
 * @param u - Parameter in the u-direction, `[0, 1]`.
 * @param v - Parameter in the v-direction, `[0, 1]`.
 * @returns The evaluated surface point in 3D.
 * @internal
 */
export function pointOnRationalBezierBicubic(
    patch: RationalBezierBicubicPatch,
    u: number,
    v: number,
): Vector3 {
    validatePatchShape(patch);

    // 1. Lift the entire 4×4 net to homogeneous coords, stored as a
    //    flat array of (x, y, z, w) tuples in the same row-major layout.
    const H: [number, number, number, number][] = [];
    for (let i = 0; i < 16; i++) {
        const P = patch.controls[i];
        const w = patch.weights[i];
        H.push([P.x * w, P.y * w, P.z * w, w]);
    }

    // 2. V-pass: for each row i ∈ {0..3}, de Casteljau the four
    //    contiguous homogeneous controls `H[i*4 + 0..3]` in `v`,
    //    yielding a single homogeneous intermediate `R_i`.
    const R: [number, number, number, number][] = [];
    for (let i = 0; i < 4; i++) {
        R.push(deCasteljau4Homog(
            H[i * 4 + 0],
            H[i * 4 + 1],
            H[i * 4 + 2],
            H[i * 4 + 3],
            v,
        ));
    }

    // 3. U-pass: de Casteljau the four intermediates in `u`.
    const S = deCasteljau4Homog(R[0], R[1], R[2], R[3], u);

    // 4. Project back to 3D.
    if (Math.abs(S[3]) < VANISHING_FLOOR) {
        // Positive weights cannot get here; the origin this returned was a
        // legal point.
        throw new SingularRationalEvaluation('pointOnRationalBezierBicubic', `(u, v) = (${u}, ${v})`);
    }
    return new Vector3(S[0] / S[3], S[1] / S[3], S[2] / S[3]);
}

/**
 * The point and both first partials `S_u`, `S_v` of a rational bicubic
 * patch at `(u, v)`, exactly: the homogeneous surface `A(u, v)` and its
 * weight `w` are polynomials, so `S_u = (A_u − S·w_u) / w` (likewise in
 * `v`), each derivative a de Casteljau of the net's differences. Used for
 * the viewport's smooth normals (ADR-028 R4 slice 3).
 * @internal
 */
export function rationalBezierBicubicPartials(
    patch: RationalBezierBicubicPatch,
    u: number,
    v: number,
): { point: Vector3; su: Vector3; sv: Vector3 } {
    validatePatchShape(patch);
    const H: [number, number, number, number][] = [];
    for (let i = 0; i < 16; i++) {
        const P = patch.controls[i];
        const w = patch.weights[i];
        H.push([P.x * w, P.y * w, P.z * w, w]);
    }
    const at = (i: number, j: number) => H[i * 4 + j];
    // Rows reduced in `v` (a cubic in `u`), columns reduced in `u` (a cubic in `v`).
    const rows = [0, 1, 2, 3].map((i) => deCasteljau4Homog(at(i, 0), at(i, 1), at(i, 2), at(i, 3), v));
    const cols = [0, 1, 2, 3].map((j) => deCasteljau4Homog(at(0, j), at(1, j), at(2, j), at(3, j), u));
    const A = deCasteljau4Homog(rows[0], rows[1], rows[2], rows[3], u);
    const diff = (q: [number, number, number, number][]) => {
        const d = [0, 1, 2].map((k) => q[k + 1].map((x, n) => 3 * (x - q[k][n])) as [number, number, number, number]);
        const s = 1 - (q === rows ? u : v);
        const t = q === rows ? u : v;
        const l1 = [0, 1].map((k) => d[k].map((x, n) => s * x + t * d[k + 1][n]));
        return l1[0].map((x, n) => s * x + t * l1[1][n]);
    };
    const Au = diff(rows);
    const Av = diff(cols);
    const w = A[3];
    const point = new Vector3(A[0] / w, A[1] / w, A[2] / w);
    const part = (D: number[]) => new Vector3(
        (D[0] - point.x * D[3]) / w,
        (D[1] - point.y * D[3]) / w,
        (D[2] - point.z * D[3]) / w,
    );
    return { point, su: part(Au), sv: part(Av) };
}

/**
 * Cubic de Casteljau on four homogeneous 4D points at parameter `t`.
 * Returns the single homogeneous point at parameter `t`. Standard
 * three-level reduction:
 *
 *   Level 1: H'_k = (1-t)·H_k + t·H_{k+1} for k = 0, 1, 2
 *   Level 2: H''_k = (1-t)·H'_k + t·H'_{k+1} for k = 0, 1
 *   Level 3: H''' = (1-t)·H''_0 + t·H''_1
 */
function deCasteljau4Homog(
    H0: readonly [number, number, number, number],
    H1: readonly [number, number, number, number],
    H2: readonly [number, number, number, number],
    H3: readonly [number, number, number, number],
    t: number,
): [number, number, number, number] {
    const s = 1 - t;
    // Level 1.
    let x0 = s * H0[0] + t * H1[0], y0 = s * H0[1] + t * H1[1],
        z0 = s * H0[2] + t * H1[2], w0 = s * H0[3] + t * H1[3];
    let x1 = s * H1[0] + t * H2[0], y1 = s * H1[1] + t * H2[1],
        z1 = s * H1[2] + t * H2[2], w1 = s * H1[3] + t * H2[3];
    const x2 = s * H2[0] + t * H3[0], y2 = s * H2[1] + t * H3[1],
        z2 = s * H2[2] + t * H3[2], w2 = s * H2[3] + t * H3[3];
    // Level 2.
    x0 = s * x0 + t * x1; y0 = s * y0 + t * y1;
    z0 = s * z0 + t * z1; w0 = s * w0 + t * w1;
    x1 = s * x1 + t * x2; y1 = s * y1 + t * y2;
    z1 = s * z1 + t * z2; w1 = s * w1 + t * w2;
    // Level 3.
    x0 = s * x0 + t * x1; y0 = s * y0 + t * y1;
    z0 = s * z0 + t * z1; w0 = s * w0 + t * w1;
    return [x0, y0, z0, w0];
}

// ─── Tessellation ───────────────────────────────────────────────────

/**
 * Tessellate a rational bicubic Bezier patch to a uniform
 * `(density + 1) × (density + 1)` grid of points in (u, v).
 *
 * The returned array is row-major in (u, v): `out[i * (density + 1) + j]`
 * is the sample at `u = i / density`, `v = j / density`. So a
 * constant-u row is `(density + 1)` consecutive entries.
 *
 * For most rendering use cases the caller drives a separate
 * tessellation policy (chord deviation, screen-space subdivision);
 * this uniform tessellator is the simple baseline that matches the
 * curve-side `tessellateRationalBezier` pattern.
 *
 * @param patch - The rational bicubic Bezier patch.
 * @param density - Subdivision count per parameter direction. The
 *        output is `(density + 1) × (density + 1)` points. Must be a
 *        positive integer.
 * @returns Flat row-major array of `(density + 1)²` points.
 * @internal
 */
export function tessellateRationalBezierBicubic(
    patch: RationalBezierBicubicPatch,
    density: number,
): Vector3[] {
    // Match the curve-side validation: reject non-integer, non-finite,
    // and non-positive density up front rather than letting NaN /
    // fractional values silently skip the boundary `t = 1`.
    if (!Number.isFinite(density) || !Number.isInteger(density) || density < 1) {
        throw new Error(
            `tessellateRationalBezierBicubic: density must be a positive ` +
            `integer (got ${density})`,
        );
    }
    validatePatchShape(patch);

    const out: Vector3[] = [];
    for (let i = 0; i <= density; i++) {
        const u = i / density;
        for (let j = 0; j <= density; j++) {
            const v = j / density;
            out.push(pointOnRationalBezierBicubic(patch, u, v));
        }
    }
    return out;
}

// ─── Validation ─────────────────────────────────────────────────────

/**
 * Defensive shape check: assert `controls` and `weights` are both
 * length 16. Throws on mismatch. Used by all public entry points so
 * malformed patches fail fast rather than producing garbage output.
 */
function validatePatchShape(patch: RationalBezierBicubicPatch): void {
    if (patch.controls.length !== 16) {
        throw new Error(
            `RationalBezierBicubicPatch: controls array must have length 16 ` +
            `(got ${patch.controls.length}). Patch is a 4×4 control net.`,
        );
    }
    if (patch.weights.length !== 16) {
        throw new Error(
            `RationalBezierBicubicPatch: weights array must have length 16 ` +
            `(got ${patch.weights.length}). Patch is a 4×4 weight net.`,
        );
    }
}

/**
 * The `v`-side of a patch's domain that is one point (a cap's pole: the
 * row `j = 0` or `j = 3` of its net, every control in it equal), as the
 * `v` it lies at and the point; `null` when there is none. Exact equality:
 * the builder writes one value, and a carry moves each copy the same way.
 * @internal
 */
export function patchPoleSide(controls: readonly Vector3[]): { v: 0 | 1; point: Vector3 } | null {
    if (controls.length !== 16) return null;
    for (const [j, v] of [[0, 0], [3, 1]] as const) {
        const c = controls[j];
        if (controls[4 + j].equals(c) && controls[8 + j].equals(c) && controls[12 + j].equals(c)) return { v, point: c };
    }
    return null;
}
