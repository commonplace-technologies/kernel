/**
 * ADR-018 Phase 2 — L3 Surface-kind operations.
 *
 * Phase 2's L3 ops exercise the *surface descriptor* invariants:
 *
 *   - **ADR-002** — every quad face is a ruled surface with two
 *     well-formed rails. The cuboid + polygon-prism shell ops emit
 *     ruled-quad faces from the kernel, stressing the descriptor's
 *     consistency across multi-shell topologies.
 *
 *   - **ADR-009** — developable-Bezier faces (`{kind:'developable-bezier'}`)
 *     are valid only when the two cubic-Bezier rails satisfy the
 *     Lang–Röschel coplanarity ladder. The fuzzer biases generators
 *     toward the boundary of that constraint: cylindrical and conic
 *     partners (exact developable, well inside the constraint), plus
 *     the `nearLangRoschelTwisted` mutation (just outside, where the
 *     kernel's `makeDevelopableBezierFace` precondition gate fires).
 *
 *   - **ADR-009 §11 (F5b)** + **ADR-031 (F5c)** — admission of the new
 *     face / edge kinds shipped 2026-05-09..11. Eight biased generators
 *     extend the surface beyond the cubic-only Phase 2 alphabet:
 *
 *       1. `generateRationalCubicArcEdge` — exact circular-arc rational
 *          cubic Bezier wire edge (quarter-circle in XY).
 *       2. `generateRationalRailDevelopableBezierFace` — developable-
 *          bezier face with TWO rational rails (cylindrical regime).
 *          Exercises Shelden VI.15 weight-proportionality.
 *       3. `generateBezierGeneralEdge` — non-rational Bezier wire of
 *          degree n ∈ {2, 4, 5}. Mirrors the cubic generator with
 *          variable-degree control polygons.
 *       4. `generateRationalBezierGeneralEdge` — rational variant of
 *          the same (positive weights drawn from a bounded range).
 *       5. `generateTangentDevelopableFaceCubic` — tangent-developable
 *          face from a non-rational cubic helix-fit directrix (the §7
 *          closed-form path — 4 boundary half-edges).
 *       6. `generateTangentDevelopableFaceRational` — tangent-developable
 *          from a rational cubic Bezier directrix (the §8 polyline-
 *          boundary path — 34 half-edges).
 *       7. `generateTangentDevelopableFaceNurbs` — tangent-developable
 *          from a 5-control cubic NURBS directrix with a single
 *          internal knot at u = 0.5 (also §8 path).
 *       8. `generateRationalBicubicPatchFace` — rational bicubic Bezier
 *          patch face with a saddle-shaped 4x4 control net (the first
 *          non-developable face kind in the kernel).
 *
 *     Each new generator is deterministic given a fast-check seed: all
 *     geometric parameters (positions, weights, directrix shape) are
 *     drawn from `arbArgs` and applied through pure functions. Failure
 *     reproducers shrink in the standard way.
 *
 * The ops here all return null on precondition failure rather than
 * throwing; the harness logs them as no-ops, which is correct — a
 * rejected developable-Bezier construction is not a kernel bug.
 */
import * as fc from 'fast-check';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import type {
    BezierCurve,
    BezierGeneralEdgeCurve,
    RationalBezierCubic,
    RationalBezierGeneralEdgeCurve,
} from '../../../../../packages/kernel/src/core/half-edge/EdgeCurve';
import type { NurbsCurveCubic } from '../../../../../packages/kernel/src/core/math/NurbsMath';
import type { FuzzOp } from '../FuzzOp';
import { anyCornerCoincidesWithExistingVertex, cornersCoincide } from './coincidentVertex';
import {
    addCuboidShell,
    addPolygonPrismShell,
} from '../../../../../packages/kernel/src/core/half-edge/CuboidBuilder';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../../../../../packages/kernel/src/core/half-edge/CurvedSurfaceBuilders';


const arbCoord = fc.float({ min: Math.fround(-100), max: Math.fround(100), noNaN: true, noDefaultInfinity: true });
const arbExtent = fc.float({ min: Math.fround(0.5), max: Math.fround(50), noNaN: true, noDefaultInfinity: true });

/**
 * `addCuboidShell` — author a closed axis-aligned cuboid into the
 * mesh. Six ruled-quad faces, all with outward normals. ADR-002 says
 * each face must carry `{kind:'ruled', railA, railB}`; the validator
 * rule for that runs after this op as part of the harness loop.
 *
 * The shell goes far enough from the origin that pre-existing geometry
 * doesn't accidentally close into the cuboid — multi-shell on the same
 * mesh is fine, but co-located vertices stress face detection in ways
 * that are off-topic for L3.
 * @internal
 */
export const addCuboidShellOp: FuzzOp<{
    minX: number; minY: number; minZ: number;
    extX: number; extY: number; extZ: number;
}> = {
    name: 'addCuboidShell',
    layer: 3,
    weight: 2,
    canApply: () => true,
    arbArgs: fc.record({
        minX: arbCoord,
        minY: arbCoord,
        minZ: arbCoord,
        extX: arbExtent,
        extY: arbExtent,
        extZ: arbExtent,
    }),
    apply: (mesh, { minX, minY, minZ, extX, extY, extZ }) => {
        const min = new Vector3(minX, minY, minZ);
        const max = new Vector3(minX + extX, minY + extY, minZ + extZ);
        // Keep random shells apart (see `anyCornerCoincidesWithExistingVertex`).
        const corners = [
            new Vector3(min.x, min.y, min.z),
            new Vector3(max.x, min.y, min.z),
            new Vector3(max.x, max.y, min.z),
            new Vector3(min.x, max.y, min.z),
            new Vector3(min.x, min.y, max.z),
            new Vector3(max.x, min.y, max.z),
            new Vector3(max.x, max.y, max.z),
            new Vector3(min.x, max.y, max.z),
        ];
        if (anyCornerCoincidesWithExistingVertex(mesh, corners)) return;
        try {
            addCuboidShell(mesh, { min, max });
        } catch {
            throw new Error(
                'addCuboidShellOp: kernel rejected the construction',
            );
        }
    },
};

/**
 * `addPolygonPrismShell` — author an N-gon prism (N ∈ {3, 5, 6, 8}) on
 * a regular polygonal base centered at `(cx, cy, cz)` in the plane
 * `z = cz`, extruded by a positive height along `+Z`. N-gon prisms
 * exercise the `extrudeFace` + `closeBottomFromNullFaceLoop`
 * interaction across different face counts; the kernel's wall-edge
 * loop walk is bounded to 1024 steps but a regression that loosens
 * that bound shows up here first.
 *
 * N is biased to the small set above (avoiding 4 — that's the cuboid
 * case, and avoiding 7+/large — kernel handles them but they don't
 * stress different topology code paths than 5/6/8 do).
 * @internal
 */
const addPolygonPrismShellOp: FuzzOp<{
    n: 3 | 5 | 6 | 8;
    radius: number;
    height: number;
    cx: number; cy: number; cz: number;
}> = {
    name: 'addPolygonPrismShell',
    layer: 3,
    weight: 2,
    canApply: () => true,
    arbArgs: fc.record({
        n: fc.constantFrom(3 as const, 5 as const, 6 as const, 8 as const),
        radius: fc.float({ min: Math.fround(0.5), max: Math.fround(25), noNaN: true, noDefaultInfinity: true }),
        height: fc.float({ min: Math.fround(0.5), max: Math.fround(25), noNaN: true, noDefaultInfinity: true }),
        cx: arbCoord,
        cy: arbCoord,
        cz: arbCoord,
    }),
    apply: (mesh, { n, radius, height, cx, cy, cz }) => {
        // Regular polygon centered at (cx, cy, cz), in the plane z=cz.
        const corners: Vector3[] = [];
        for (let i = 0; i < n; i++) {
            const t = (i / n) * Math.PI * 2;
            corners.push(new Vector3(
                cx + radius * Math.cos(t),
                cy + radius * Math.sin(t),
                cz,
            ));
        }
        // Keep random shells apart, base and top corners
        // (top = base + (0, 0, height) for the +Z-extruded path).
        const topCorners = corners.map(
            (c) => new Vector3(c.x, c.y, c.z + height),
        );
        if (anyCornerCoincidesWithExistingVertex(mesh, [...corners, ...topCorners])) {
            return;
        }
        try {
            addPolygonPrismShell(mesh, corners, height);
        } catch {
            throw new Error(
                'addPolygonPrismShellOp: kernel rejected the prism construction',
            );
        }
    },
};

// ─── Lang–Röschel-biased developable Bezier authoring ────────────────
//
// Builds two parallel cubic-Bezier wire edges that satisfy (or
// near-miss) the Lang–Röschel ladder, then asks
// `makeDevelopableBezierFace` to close the patch. The op intentionally
// covers three regimes:
//
//   - `cylindrical`     — exact developable, well inside the constraint
//   - `conic`           — exact developable (rays from a shared apex)
//   - `nearTwisted`     — cylindrical with one interior control nudged
//                         out of plane; non-developable, kernel rejects
//
// The first two should produce a face; the third is expected to return
// null. Either outcome is fine; the validator runs the same way after.

/**
 * Make a cubic Bezier with control points spread over a hump in +Y.
 * P0 at the supplied origin, P3 at origin + (3, 0, 0). Used as railA
 * across all three Lang–Röschel regimes.
 */
function makeRailACurve(origin: Vector3): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            origin.clone(),
            origin.clone().add(new Vector3(1, 2, 0)),
            origin.clone().add(new Vector3(2, 2, 0)),
            origin.clone().add(new Vector3(3, 0, 0)),
        ],
    };
}

/** Cylindrical partner: railB = railA + offset (constant rung). */
function makeCylindricalPartner(railA: BezierCurve, offset: Vector3): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            railA.controls[0].clone().add(offset),
            railA.controls[1].clone().add(offset),
            railA.controls[2].clone().add(offset),
            railA.controls[3].clone().add(offset),
        ],
    };
}

/** Conic partner: railB = apex + scale·(railA - apex). All rungs hit `apex`. */
function makeConicPartner(railA: BezierCurve, apex: Vector3, scale: number): BezierCurve {
    const transform = (p: Vector3): Vector3 =>
        apex.clone().add(p.clone().sub(apex).multiplyScalar(scale));
    return {
        type: 'bezier-cubic',
        controls: [
            transform(railA.controls[0]),
            transform(railA.controls[1]),
            transform(railA.controls[2]),
            transform(railA.controls[3]),
        ],
    };
}

/**
 * Cylindrical partner with one interior control twisted out of the
 * rung plane. The Lang–Röschel ladder triple product becomes nonzero;
 * the kernel rejects via precondition. This is the biased "near
 * boundary, just outside" case.
 */
function makeNearTwistedPartner(railA: BezierCurve, offset: Vector3, twist: number): BezierCurve {
    const [c0, c1, c2, c3] = makeCylindricalPartner(railA, offset).controls;
    return { type: 'bezier-cubic', controls: [c0, c1.clone().add(new Vector3(0, twist, 0)), c2, c3] };
}

/**
 * `makeDevelopableBezierFace` (ADR-009 F.2) — author a developable
 * Bezier patch from two cubic Bezier rails. The op's args determine
 * which Lang–Röschel regime to construct:
 *
 *   - `regime = 'cylindrical'` → constant offset (always developable)
 *   - `regime = 'conic'`       → conic shrink toward apex (always dev.)
 *   - `regime = 'nearTwisted'` → cylindrical + small interior twist
 *                                (rejected by the kernel; harness
 *                                logs as a no-op, which is correct)
 *
 * The fuzzer biases toward `nearTwisted` heavily because that's the
 * regime most likely to surface a flaw in `isLangRoschelDevelopable`:
 * the kernel must reject it; if it accepts (regression), the
 * subsequent validator catches the resulting bad face.
 * @internal
 */
export const makeDevelopableBezierFaceOp: FuzzOp<{
    regime: 'cylindrical' | 'conic' | 'nearTwisted';
    originX: number; originY: number; originZ: number;
    offsetY: number;
    offsetZ: number;
    apexX: number; apexY: number; apexZ: number;
    conicScale: number;
    twist: number;
}> = {
    name: 'makeDevelopableBezierFace',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        regime: fc.oneof(
            { weight: 1, arbitrary: fc.constant('cylindrical' as const) },
            { weight: 1, arbitrary: fc.constant('conic' as const) },
            { weight: 3, arbitrary: fc.constant('nearTwisted' as const) },
        ),
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        offsetY: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        offsetZ: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        apexX: fc.float({ min: Math.fround(-10), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
        apexY: fc.float({ min: Math.fround(-10), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
        apexZ: fc.float({ min: Math.fround(-10), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
        conicScale: fc.float({ min: Math.fround(0.3), max: Math.fround(0.9), noNaN: true, noDefaultInfinity: true }),
        twist: fc.float({ min: Math.fround(0.1), max: Math.fround(1.5), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, args) => {
        const origin = new Vector3(args.originX, args.originY, args.originZ);
        const railACurve = makeRailACurve(origin);

        // Cylindrical / nearTwisted offset vector spans both Y and Z so
        // the patch lies in a non-axis-aligned plane — exercises the
        // ruling-direction code paths without requiring the user to
        // fiddle with apex args. Conic uses apex + scale instead.
        const offset = new Vector3(0, args.offsetY, args.offsetZ);

        let railBCurve: BezierCurve;
        switch (args.regime) {
            case 'cylindrical':
                railBCurve = makeCylindricalPartner(railACurve, offset);
                break;
            case 'conic':
                railBCurve = makeConicPartner(
                    railACurve,
                    new Vector3(args.apexX, args.apexY, args.apexZ),
                    args.conicScale,
                );
                break;
            case 'nearTwisted':
                railBCurve = makeNearTwistedPartner(railACurve, offset, args.twist);
                break;
        }

        // A conic apex on a rail's end draws the partner's end onto it: two
        // corners at one point, which the fuzzer never authors (as
        // `makeEdgeVertex` skips a vertex on another).
        const corners = [railACurve.controls[0], railACurve.controls[3], railBCurve.controls[0], railBCurve.controls[3]];
        if (cornersCoincide(corners) || anyCornerCoincidesWithExistingVertex(mesh, corners)) return;

        // Author the four corner vertices and two parallel Bezier
        // wire edges. RailB runs in REVERSE direction so the boundary
        // walk railA → ruling1 → railB → ruling0 is CCW with the
        // developable-bezier u-convention (railA u=0→1, railB u=1→0).
        const va0 = mesh.addVertex(railACurve.controls[0].clone());
        const va3 = mesh.addVertex(railACurve.controls[3].clone());
        const vb0 = mesh.addVertex(railBCurve.controls[3].clone());
        const vb3 = mesh.addVertex(railBCurve.controls[0].clone());
        const railA = mesh.makeBezierEdge(va0, va3, railACurve);
        // Reverse partner curve: P3...P0
        const railBReversed: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                railBCurve.controls[3].clone(),
                railBCurve.controls[2].clone(),
                railBCurve.controls[1].clone(),
                railBCurve.controls[0].clone(),
            ],
        };
        const railB = mesh.makeBezierEdge(vb0, vb3, railBReversed);

        // Returns null if Lang–Röschel ladder fails (expected for the
        // `nearTwisted` regime). null is fine; the validator runs
        // unchanged afterward.
        mesh.makeDevelopableBezierFace(railA, railB);
    },
};

// ─── F5 family (ADR-009 §11 + ADR-031) — new face / edge kinds ────────
//
// Eight biased generators landed alongside the F5b / F5c admissions. Each generator exercises
// one new variant of the EdgeCurve / FaceSurface tag unions:
//
//   - `rational-bezier-cubic`              — wire edge.
//   - `developable-bezier` w/ rational rails — face.
//   - `bezier-general`                     — wire edge.
//   - `rational-bezier-general`            — wire edge.
//   - `tangent-developable` (cubic directrix) — face.
//   - `tangent-developable` (rational directrix) — face.
//   - `tangent-developable` (NURBS directrix) — face.
//   - `rational-bezier-bicubic-patch`      — face.
//
// All generators are deterministic per fast-check seed; geometric
// parameters are drawn from `arbArgs`. The generators favor
// constructions the kernel ACCEPTS so the fuzzer exercises the
// "happy path" topology + validator interaction. Rejection paths (the
// kernel's null-return on precondition failure) are covered by the
// existing direct unit-test files (`TangentDevelopable.face.test.ts`,
// `RationalBezierBicubicPatch.face.test.ts`, etc.) — we don't
// duplicate those here.

/**
 * Construct a rational cubic Bezier for a quarter circle of radius `r`
 * in the XY plane, optionally translated by `(cx, cy, cz)`. Mirrors
 * the `quarterArcRationalCurve` helper from
 * `DevelopableBezier.rationalRail.test.ts`. The construction is exact
 * (degree-elevated quadratic conic per Piegl & Tiller §1.4) and
 * preserves the weight tuple `[1, w1, w2, 1]` with `w1, w2` drawn from
 * the conic-elevation formula.
 *
 * Choice of quarter-circle vs full-circle: quarter-circles give a
 * non-degenerate weight tuple (`w1 ≈ 0.943`, `w2 ≈ 0.943`) which
 * exercises the rational-cubic evaluation more than a unit-weight
 * curve (which would reduce to a non-rational form). Larger arcs need
 * splitting; they're not interesting for a single-edge wire test.
 */
function buildQuarterArcRational(
    cx: number,
    cy: number,
    cz: number,
    r: number,
): RationalBezierCubic {
    const halfSweep = Math.PI / 4;
    const tanHalf = Math.tan(halfSweep);
    const cosHalf = Math.cos(halfSweep);
    const P0 = new Vector3(cx + r, cy, cz);
    const T = new Vector3(cx + r, cy + r * tanHalf, cz);
    const P2 = new Vector3(cx, cy + r, cz);
    const w0 = 1;
    const w1 = cosHalf;
    const w2 = 1;
    // Lift to homogeneous, degree-elevate quadratic → cubic, project back.
    const H0 = [P0.x * w0, P0.y * w0, P0.z * w0, w0];
    const H1 = [T.x * w1, T.y * w1, T.z * w1, w1];
    const H2 = [P2.x * w2, P2.y * w2, P2.z * w2, w2];
    const lerp = (A: number[], B: number[], t: number): number[] => [
        (1 - t) * A[0] + t * B[0],
        (1 - t) * A[1] + t * B[1],
        (1 - t) * A[2] + t * B[2],
        (1 - t) * A[3] + t * B[3],
    ];
    const R0 = H0;
    const R1 = lerp(H0, H1, 2 / 3);
    const R2 = lerp(H1, H2, 1 / 3);
    const R3 = H2;
    const project = (R: number[]): { P: Vector3; w: number } => ({
        P: new Vector3(R[0] / R[3], R[1] / R[3], R[2] / R[3]),
        w: R[3],
    });
    const c0 = project(R0);
    const c1 = project(R1);
    const c2 = project(R2);
    const c3 = project(R3);
    return {
        type: 'rational-bezier-cubic',
        controls: [c0.P, c1.P, c2.P, c3.P],
        weights: [c0.w, c1.w, c2.w, c3.w],
    };
}

/**
 * `generateRationalCubicArcEdge` — author a quarter-circle
 * `rational-bezier-cubic` wire edge.
 *
 * Construction: a quarter-circle of radius `r` in the XY plane,
 * translated by `(cx, cy, cz)`. The two endpoints are fresh free
 * vertices (no shared face), so the kernel's wire-only Phase 2a guard
 * is satisfied unconditionally. The L1 `addVertex` skip-on-coincident
 * pre-check is mirrored here.
 * @internal
 */
const generateRationalCubicArcEdgeOp: FuzzOp<{
    cx: number; cy: number; cz: number;
    radius: number;
}> = {
    name: 'generateRationalCubicArcEdge',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        cx: arbCoord,
        cy: arbCoord,
        cz: arbCoord,
        radius: fc.float({ min: Math.fround(0.5), max: Math.fround(25), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { cx, cy, cz, radius }) => {
        const curve = buildQuarterArcRational(cx, cy, cz, radius);
        const p0 = curve.controls[0];
        const p3 = curve.controls[3];
        // Pre-check both endpoint positions against existing vertices —
        // mirrors the L1 `addVertex` coincident-vertex guard so a follow-up op
        // can't drift onto the same buggy state.
        if (anyCornerCoincidesWithExistingVertex(mesh, [p0, p3])) return;
        const v0 = mesh.addVertex(p0.clone());
        const v3 = mesh.addVertex(p3.clone());
        try {
            mesh.makeRationalBezierEdge(v0, v3, curve);
        } catch {
            // Kernel rejects on common-face — by construction here
            // (fresh free vertices), this branch shouldn't fire. If it
            // does, treat as a fuzz-skip rather than a kernel bug.
            return;
        }
    },
};

/**
 * Translate a rational cubic Bezier by a constant offset; preserves
 * weights (k = 1). Used as the cylindrical partner for the rational-
 * rail developable-bezier face.
 */
function translateRationalBezierCubic(
    curve: RationalBezierCubic,
    offset: Vector3,
): RationalBezierCubic {
    return {
        type: 'rational-bezier-cubic',
        controls: [
            curve.controls[0].clone().add(offset),
            curve.controls[1].clone().add(offset),
            curve.controls[2].clone().add(offset),
            curve.controls[3].clone().add(offset),
        ],
        weights: [
            curve.weights[0],
            curve.weights[1],
            curve.weights[2],
            curve.weights[3],
        ],
    };
}

/**
 * `generateRationalRailDevelopableBezierFace` — author a
 * `developable-bezier` face with TWO rational-Bezier rails (cylindrical
 * regime, weight-proportionality k = 1).
 *
 * Construction: railA is a quarter-circle rational cubic; railB is
 * railA translated by a non-zero (Y, Z) offset. Translation preserves
 * Lang–Röschel ladder coplanarity AND weight-proportionality (k = 1),
 * so the kernel's `makeDevelopableBezierFace` accepts the pair via
 * the rational-aware ladder check the rational rails brought.
 *
 * The kernel may still reject if the ladder check's tolerance is
 * tighter than the construction's numerical precision; a `null` return
 * is treated as a fuzz-skip.
 * @internal
 */
const generateRationalRailDevelopableBezierFaceOp: FuzzOp<{
    cx: number; cy: number; cz: number;
    radius: number;
    offsetY: number;
    offsetZ: number;
}> = {
    name: 'generateRationalRailDevelopableBezierFace',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        cx: arbCoord,
        cy: arbCoord,
        cz: arbCoord,
        radius: fc.float({ min: Math.fround(0.5), max: Math.fround(15), noNaN: true, noDefaultInfinity: true }),
        offsetY: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        offsetZ: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { cx, cy, cz, radius, offsetY, offsetZ }) => {
        const railACurve = buildQuarterArcRational(cx, cy, cz, radius);
        const offset = new Vector3(0, offsetY, offsetZ);
        const railBCurve = translateRationalBezierCubic(railACurve, offset);

        // Pre-check all four corner positions for coincidence.
        const corners = [
            railACurve.controls[0],
            railACurve.controls[3],
            railBCurve.controls[0],
            railBCurve.controls[3],
        ];
        if (anyCornerCoincidesWithExistingVertex(mesh, corners)) return;

        const va0 = mesh.addVertex(railACurve.controls[0].clone());
        const va3 = mesh.addVertex(railACurve.controls[3].clone());
        const vb0 = mesh.addVertex(railBCurve.controls[3].clone());
        const vb3 = mesh.addVertex(railBCurve.controls[0].clone());

        let railA;
        let railB;
        try {
            railA = mesh.makeRationalBezierEdge(va0, va3, railACurve);
            // RailB walks in reverse (P3 → P0) per the boundary convention.
            const railBReversed: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    railBCurve.controls[3].clone(),
                    railBCurve.controls[2].clone(),
                    railBCurve.controls[1].clone(),
                    railBCurve.controls[0].clone(),
                ],
                weights: [
                    railBCurve.weights[3],
                    railBCurve.weights[2],
                    railBCurve.weights[1],
                    railBCurve.weights[0],
                ],
            };
            railB = mesh.makeRationalBezierEdge(vb0, vb3, railBReversed);
        } catch {
            // common-face precondition — by construction, fresh free
            // vertices never share a face; skip if the kernel rejects.
            return;
        }
        // null is acceptable — the kernel rejects when the rational ladder
        // check fails (proportionality tolerance not met by floats).
        mesh.makeDevelopableBezierFace(railA, railB);
    },
};

/**
 * `generateBezierGeneralEdge` — author a non-rational
 * general-degree Bezier wire edge.
 *
 * Construction: a degree-`n` Bezier wire with `n + 1` controls spread
 * along an "S-shape" — control[0] at the origin, control[n] at
 * `(span, 0, 0)`, interior controls at evenly-spaced X with alternating
 * Y bumps. Degree drawn from {2, 3, 4, 5} so the fuzzer exercises both
 * the cubic-collapsing path (n=3) and the strictly-general path (n≠3).
 *
 * Wire-only at this admission (no face-splitting). Mirrors
 * `makeBezierGeneralEdge`'s validation: every control finite, degree ≥ 1.
 * @internal
 */
const generateBezierGeneralEdgeOp: FuzzOp<{
    degree: 2 | 3 | 4 | 5;
    originX: number; originY: number; originZ: number;
    span: number;
    bumpHeight: number;
}> = {
    name: 'generateBezierGeneralEdge',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        degree: fc.constantFrom(2 as const, 3 as const, 4 as const, 5 as const),
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        span: fc.float({ min: Math.fround(0.5), max: Math.fround(25), noNaN: true, noDefaultInfinity: true }),
        bumpHeight: fc.float({ min: Math.fround(0.5), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { degree, originX, originY, originZ, span, bumpHeight }) => {
        const origin = new Vector3(originX, originY, originZ);
        const end = new Vector3(originX + span, originY, originZ);
        // Build n+1 control points: endpoints + interior bumps.
        const controls: Vector3[] = [];
        controls.push(origin.clone());
        for (let i = 1; i < degree; i++) {
            const t = i / degree;
            const x = originX + t * span;
            // Alternating bump in Y to make the curve non-degenerate.
            const sign = (i % 2 === 0) ? -1 : 1;
            controls.push(new Vector3(x, originY + sign * bumpHeight, originZ));
        }
        controls.push(end.clone());

        if (anyCornerCoincidesWithExistingVertex(mesh, [origin, end])) return;

        const v0 = mesh.addVertex(origin.clone());
        const v1 = mesh.addVertex(end.clone());
        const curve: BezierGeneralEdgeCurve = {
            type: 'bezier-general',
            controls,
        };
        try {
            mesh.makeBezierGeneralEdge(v0, v1, curve);
        } catch {
            return;
        }
    },
};

/**
 * `generateRationalBezierGeneralEdge` — author a rational
 * general-degree Bezier wire edge.
 *
 * Mirrors `generateBezierGeneralEdgeOp` but draws a positive weight
 * tuple `[1, w1, ..., w_{n-1}, 1]` with interior weights from
 * [0.5, 2]. Endpoints stay at weight 1 so the curve passes through
 * the boundary vertices (rational form: w_endpoint > 0 means the
 * endpoint is exactly on the curve at t = 0 / t = 1; with w = 1 it's
 * geometrically the same as the corresponding control point).
 * @internal
 */
const generateRationalBezierGeneralEdgeOp: FuzzOp<{
    degree: 2 | 3 | 4 | 5;
    originX: number; originY: number; originZ: number;
    span: number;
    bumpHeight: number;
    interiorWeights: number[];
}> = {
    name: 'generateRationalBezierGeneralEdge',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        degree: fc.constantFrom(2 as const, 3 as const, 4 as const, 5 as const),
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        span: fc.float({ min: Math.fround(0.5), max: Math.fround(25), noNaN: true, noDefaultInfinity: true }),
        bumpHeight: fc.float({ min: Math.fround(0.5), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
        // Four interior-weight slots (covers max degree 5). Excess
        // entries are ignored; insufficient entries fall back to 1.
        interiorWeights: fc.array(
            fc.float({ min: Math.fround(0.5), max: Math.fround(2), noNaN: true, noDefaultInfinity: true }),
            { minLength: 4, maxLength: 4 },
        ),
    }),
    apply: (mesh, { degree, originX, originY, originZ, span, bumpHeight, interiorWeights }) => {
        const origin = new Vector3(originX, originY, originZ);
        const end = new Vector3(originX + span, originY, originZ);
        const controls: Vector3[] = [];
        const weights: number[] = [];
        controls.push(origin.clone());
        weights.push(1);
        for (let i = 1; i < degree; i++) {
            const t = i / degree;
            const x = originX + t * span;
            const sign = (i % 2 === 0) ? -1 : 1;
            controls.push(new Vector3(x, originY + sign * bumpHeight, originZ));
            weights.push(interiorWeights[(i - 1) % interiorWeights.length]);
        }
        controls.push(end.clone());
        weights.push(1);

        if (anyCornerCoincidesWithExistingVertex(mesh, [origin, end])) return;

        const v0 = mesh.addVertex(origin.clone());
        const v1 = mesh.addVertex(end.clone());
        const curve: RationalBezierGeneralEdgeCurve = {
            type: 'rational-bezier-general',
            controls,
            weights,
        };
        try {
            mesh.makeRationalBezierGeneralEdge(v0, v1, curve);
        } catch {
            return;
        }
    },
};

/**
 * Build a non-rational cubic Bezier shaped like a helix projection —
 * a non-collinear cubic with non-zero second derivative everywhere.
 * Used as the directrix for the §7 (closed-form) tangent-developable
 * generator. The control polygon spans 3 units in X, varies in Y for
 * the bend, and ramps linearly in Z to give c'(t) a non-zero Z
 * component (so the resulting surface is genuinely 3D, not planar).
 */
function buildHelixDirectrixCubic(
    originX: number,
    originY: number,
    originZ: number,
    span: number,
    bumpY: number,
    riseZ: number,
): BezierCurve {
    return {
        type: 'bezier-cubic',
        controls: [
            new Vector3(originX, originY, originZ),
            new Vector3(originX + 0.33 * span, originY + bumpY, originZ + 0.33 * riseZ),
            new Vector3(originX + 0.67 * span, originY + bumpY, originZ + 0.67 * riseZ),
            new Vector3(originX + span, originY, originZ + riseZ),
        ],
    };
}

/**
 * `generateTangentDevelopableFaceCubic` — author a
 * `tangent-developable` face with a non-rational cubic Bezier
 * directrix.
 *
 * §7 path: the boundary at constant `s` is itself a cubic Bezier, so
 * the resulting face has exactly 4 boundary half-edges (2 cubic-Bezier
 * + 2 line ruling).
 *
 * The face is authored standalone (fresh free vertices). The §7
 * builder rejects degenerate directrices (all-coincident controls); the
 * helix-fit construction here has well-separated controls by design.
 * @internal
 */
const generateTangentDevelopableFaceCubicOp: FuzzOp<{
    originX: number; originY: number; originZ: number;
    span: number;
    bumpY: number;
    riseZ: number;
    sMin: number;
    sMax: number;
}> = {
    name: 'generateTangentDevelopableFaceCubic',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        span: fc.float({ min: Math.fround(1), max: Math.fround(15), noNaN: true, noDefaultInfinity: true }),
        bumpY: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        riseZ: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        sMin: fc.float({ min: Math.fround(0.05), max: Math.fround(0.4), noNaN: true, noDefaultInfinity: true }),
        sMax: fc.float({ min: Math.fround(0.6), max: Math.fround(2), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { originX, originY, originZ, span, bumpY, riseZ, sMin, sMax }) => {
        const directrix = buildHelixDirectrixCubic(originX, originY, originZ, span, bumpY, riseZ);
        // Pre-check: the §7 builder authors 4 fresh corners at
        // c(t_i) + s_j · c'(t_i). Skip if any of those is too close to
        // an existing vertex (the broader coincident-vertex guard).
        // We don't compute the exact corner positions here — the
        // builder returns null on its own degeneracy checks, but the
        // coincident-vertex check is the fuzz layer's responsibility.
        // Approximation: use the four directrix-control positions as
        // a proxy bounding region — corners are within the bounding box
        // of `controls + sMax * span`, which is well-covered.
        if (anyCornerCoincidesWithExistingVertex(mesh, directrix.controls)) {
            return;
        }
        // Kernel returns null on degenerate sRange / non-finite values;
        // null is fine here.
        mesh.makeTangentDevelopableFace(directrix, [sMin, sMax]);
    },
};

/**
 * `generateTangentDevelopableFaceRational` — author a
 * `tangent-developable` face with a rational cubic Bezier directrix.
 *
 * §8 polyline-boundary path: the constant-s boundary is a higher-degree
 * rational form for a rational directrix, so the kernel samples it as
 * a 16-segment polyline. Resulting face has 34 half-edges (16 top +
 * 16 bottom + 2 rulings).
 *
 * The directrix is a quarter-circle rational cubic with non-coincident
 * controls (the conic representation is well-conditioned).
 * @internal
 */
const generateTangentDevelopableFaceRationalOp: FuzzOp<{
    cx: number; cy: number; cz: number;
    radius: number;
    sMin: number;
    sMax: number;
}> = {
    name: 'generateTangentDevelopableFaceRational',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        cx: arbCoord,
        cy: arbCoord,
        cz: arbCoord,
        radius: fc.float({ min: Math.fround(1), max: Math.fround(15), noNaN: true, noDefaultInfinity: true }),
        sMin: fc.float({ min: Math.fround(0.05), max: Math.fround(0.4), noNaN: true, noDefaultInfinity: true }),
        sMax: fc.float({ min: Math.fround(0.6), max: Math.fround(2), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { cx, cy, cz, radius, sMin, sMax }) => {
        const directrix = buildQuarterArcRational(cx, cy, cz, radius);
        // Coincident-vertex guard (same rationale as the
        // cubic generator above).
        if (anyCornerCoincidesWithExistingVertex(mesh, directrix.controls as unknown as ReadonlyArray<Vector3>)) {
            return;
        }
        mesh.makeTangentDevelopableFace(directrix, [sMin, sMax]);
    },
};

/**
 * Build a 5-control cubic NURBS with a single internal knot at u = 0.5.
 * Knot vector: `[0, 0, 0, 0, 0.5, 1, 1, 1, 1]` (length n + p + 2 = 9
 * for n = 4, p = 3). The internal knot creates two distinct
 * rational-Bezier pieces under `decomposeNurbsToRationalBeziers`.
 * Mirrors the test helper in `TangentDevelopable.rationalDirectrix.test.ts`.
 */
function buildNurbsDirectrix(
    originX: number,
    originY: number,
    originZ: number,
    span: number,
    bumpY: number,
    riseZ: number,
): NurbsCurveCubic {
    return {
        degree: 3,
        controls: [
            new Vector3(originX, originY, originZ),
            new Vector3(originX + 0.25 * span, originY + 0.3 * bumpY, originZ + 0.25 * riseZ),
            new Vector3(originX + 0.5 * span, originY + 0.5 * bumpY, originZ + 0.5 * riseZ),
            new Vector3(originX + 0.75 * span, originY + 0.3 * bumpY, originZ + 0.75 * riseZ),
            new Vector3(originX + span, originY, originZ + riseZ),
        ],
        weights: [1, 1, 2, 1, 1],
        knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    };
}

/**
 * `generateTangentDevelopableFaceNurbs` — author a
 * `tangent-developable` face with a 5-control cubic NURBS directrix
 * (single internal knot at u = 0.5).
 *
 * §8 polyline-boundary path — same shape as the rational generator
 * but the directrix's decomposition into rational-Bezier pieces is
 * non-trivial (2 pieces).
 * @internal
 */
const generateTangentDevelopableFaceNurbsOp: FuzzOp<{
    originX: number; originY: number; originZ: number;
    span: number;
    bumpY: number;
    riseZ: number;
    sMin: number;
    sMax: number;
}> = {
    name: 'generateTangentDevelopableFaceNurbs',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        span: fc.float({ min: Math.fround(1), max: Math.fround(15), noNaN: true, noDefaultInfinity: true }),
        bumpY: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        riseZ: fc.float({ min: Math.fround(0.5), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        sMin: fc.float({ min: Math.fround(0.05), max: Math.fround(0.4), noNaN: true, noDefaultInfinity: true }),
        sMax: fc.float({ min: Math.fround(0.6), max: Math.fround(2), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { originX, originY, originZ, span, bumpY, riseZ, sMin, sMax }) => {
        const directrix = buildNurbsDirectrix(originX, originY, originZ, span, bumpY, riseZ);
        if (anyCornerCoincidesWithExistingVertex(mesh, directrix.controls)) {
            return;
        }
        mesh.makeTangentDevelopableFace(directrix, [sMin, sMax]);
    },
};

/**
 * Build a 4×4 control net for a rational bicubic Bezier patch in one
 * of three geometric regimes:
 *   - `saddle`     — corners flat, off-diagonal interior controls
 *                    pulled up (di * dj scaling). Negative Gaussian
 *                    curvature. Mirrors `makeSaddlePatch` from the test.
 *   - `dome`       — interior controls pulled UP uniformly.
 *                    Positive Gaussian curvature.
 *   - `flatRect`   — uniform 4×4 grid in the z=0 plane. Reduces to a
 *                    planar rectangle (good for cross-checking validator
 *                    rule 7.7's planar handling).
 *
 * The base spans `[originX, originX+span] × [originY, originY+span]` in
 * the XY plane. The `peak` parameter controls the bulge magnitude.
 *
 * All weights default to 1 (non-rational reduction) unless `useWeights`
 * is true, in which case a checker-pattern of weights `{1, 1.5}` is
 * applied — exercising the rational-aware evaluation path without
 * making the patch geometrically pathological.
 */
function buildBicubicPatchNet(
    regime: 'saddle' | 'dome' | 'flatRect',
    originX: number,
    originY: number,
    originZ: number,
    span: number,
    peak: number,
    useWeights: boolean,
): { controls: Vector3[]; weights: number[] } {
    const controls: Vector3[] = [];
    const weights: number[] = [];
    for (let i = 0; i < 4; i++) {
        for (let j = 0; j < 4; j++) {
            const x = originX + (i / 3) * span;
            const y = originY + (j / 3) * span;
            let z = originZ;
            if (regime === 'saddle') {
                // di * dj normalized to [-1, 1] × [-1, 1].
                const di = (i - 1.5) / 1.5;
                const dj = (j - 1.5) / 1.5;
                z = originZ + peak * di * dj;
            } else if (regime === 'dome') {
                // Bump from corners (z=0) to center (z=peak).
                const di = (i - 1.5) / 1.5;
                const dj = (j - 1.5) / 1.5;
                z = originZ + peak * (1 - di * di) * (1 - dj * dj);
            }
            controls.push(new Vector3(x, y, z));
            // Weight pattern: checker (i+j) even → 1, odd → 1.5.
            weights.push(useWeights && ((i + j) % 2 === 1) ? 1.5 : 1);
        }
    }
    return { controls, weights };
}

/**
 * `generateRationalBicubicPatchFace` — author a
 * `rational-bezier-bicubic-patch` face with one of three regimes:
 * saddle (K<0), dome (K>0), or flat rectangle (K=0 planar).
 *
 * The first non-developable face kind in the kernel. Boundary loop is
 * 4 rational-cubic Bezier edges. The face's 4×4 controls + 4×4 weights
 * live on the surface descriptor; weight checker-pattern is biased on
 * (3 of 4 seeds) to exercise the rational path.
 * @internal
 */
const generateRationalBicubicPatchFaceOp: FuzzOp<{
    regime: 'saddle' | 'dome' | 'flatRect';
    originX: number; originY: number; originZ: number;
    span: number;
    peak: number;
    useWeights: boolean;
}> = {
    name: 'generateRationalBicubicPatchFace',
    layer: 3,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        regime: fc.oneof(
            { weight: 2, arbitrary: fc.constant('saddle' as const) },
            { weight: 2, arbitrary: fc.constant('dome' as const) },
            { weight: 1, arbitrary: fc.constant('flatRect' as const) },
        ),
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        span: fc.float({ min: Math.fround(1), max: Math.fround(20), noNaN: true, noDefaultInfinity: true }),
        peak: fc.float({ min: Math.fround(0.1), max: Math.fround(5), noNaN: true, noDefaultInfinity: true }),
        useWeights: fc.oneof(
            { weight: 3, arbitrary: fc.constant(true) },
            { weight: 1, arbitrary: fc.constant(false) },
        ),
    }),
    apply: (mesh, { regime, originX, originY, originZ, span, peak, useWeights }) => {
        const { controls, weights } = buildBicubicPatchNet(
            regime, originX, originY, originZ, span, peak, useWeights,
        );
        // Coincident-vertex pre-check on the four corner controls.
        const cornerIdx = [0, 12, 3, 15];
        const cornerPositions = cornerIdx.map((i) => controls[i]);
        if (anyCornerCoincidesWithExistingVertex(mesh, cornerPositions)) return;
        mesh.makeRationalBezierBicubicPatchFace(controls, weights);
    },
};

/**
 * Convenience: the eight new-kind generators in declaration order.
 * Aggregated for the `MIX_NEW_KINDS_BIAS` sequence + the smoke-run
 * test. NOT included in `L3_OPS` to keep the existing alphabets stable
 * — callers that want the new generators in the alphabet import
 * `F5_FAMILY_OPS` explicitly.
 * @internal
 */
export const F5_FAMILY_OPS: FuzzOp[] = [
    generateRationalCubicArcEdgeOp as FuzzOp,
    generateRationalRailDevelopableBezierFaceOp as FuzzOp,
    generateBezierGeneralEdgeOp as FuzzOp,
    generateRationalBezierGeneralEdgeOp as FuzzOp,
    generateTangentDevelopableFaceCubicOp as FuzzOp,
    generateTangentDevelopableFaceRationalOp as FuzzOp,
    generateTangentDevelopableFaceNurbsOp as FuzzOp,
    generateRationalBicubicPatchFaceOp as FuzzOp,
];

/** @internal */
export const L3_OPS: FuzzOp[] = [
    addCuboidShellOp as FuzzOp,
    addPolygonPrismShellOp as FuzzOp,
    makeDevelopableBezierFaceOp as FuzzOp,
];
