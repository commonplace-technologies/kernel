/**
 * ADR-018 Phase 2 — L4 Composition operations.
 *
 * L4 exercises the multi-shell + signed-manifold surface area
 * (ADR-007). At the kernel layer this means authoring multiple
 * disjoint shells on the same `HalfEdgeMesh` — both `+1` solids and
 * `-1` voids (via `addCuboidShell({reverseWinding:true})`) — and
 * letting the validator + face-detection code paths exercise the
 * cross-shell interactions.
 *
 * The signed-assembly composer lives in the host application's
 * scene layer, not the half-edge layer; full L4 composer fuzzing
 * is deferred (would need an Assembly-aware harness). This file
 * focuses on the half-edge-resident multi-shell stress that already
 * surfaced multi-shell bugs — and the inverse-winding void
 * shell, which exercises `reverseFaceWindingByComponent`.
 *
 * **F5 family — mix scenarios** (2026-05-11). Three compound ops were
 * added alongside the F5b / F5c admissions to exercise the new face /
 * edge kinds in COMBINATION with the existing planar / cuboid
 * topology:
 *
 *   - `prismPlusTangentDevelopable` — author a polygon prism + a
 *     tangent-developable face sharing one side-face boundary edge.
 *   - `cuboidWithDevelopableBezierWindow` — author a cuboid + a free-
 *     standing developable-bezier face with RATIONAL rails sitting
 *     near one of the cuboid's side faces (window-like adjacency).
 *   - `twoBicubicPatchesSharedEdge` — author two rational-bezier-
 *     bicubic-patch faces whose v=1 / v=0 boundaries share their
 *     boundary curve geometry (closest approximation to a multi-patch
 *     NURBS surface without an ingest builder).
 *
 * Each scenario is a single FuzzOp that performs multi-step authoring
 * atomically from the harness's perspective. Args parameterize the
 * geometric particulars (position, scale, weight pattern); the
 * structural topology is fixed.
 */
import * as fc from 'fast-check';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import type { FuzzOp } from '../FuzzOp';
import type {
    BezierCurve,
    RationalBezierCubic,
} from '../../../../../packages/kernel/src/core/half-edge/EdgeCurve';
import {
    addCuboidShell,
    addPolygonPrismShell,
} from '../../../../../packages/kernel/src/core/half-edge/CuboidBuilder';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import '../../../../../packages/kernel/src/core/half-edge/CurvedSurfaceBuilders';

const arbCoord = fc.float({ min: Math.fround(-50), max: Math.fround(50), noNaN: true, noDefaultInfinity: true });
const arbExtent = fc.float({ min: Math.fround(0.5), max: Math.fround(20), noNaN: true, noDefaultInfinity: true });

/**
 * `addVoidShell` — author a closed cuboid with INWARD-pointing normals,
 * the kernel-level shape of a `-1` Context's mesh per ADR-007. Twelve
 * faces (6 cuboid faces + 6 from any pre-existing shells), all with
 * normals pointing into the shell's interior.
 *
 * Hits `reverseFaceWindingByComponent`'s closed-manifold precondition
 * check; a regression in twin pairing or face-set membership shows up
 * as either an `apply-threw` (precondition refusal) or an invariant
 * violation (validator catches the malformed reversal).
 * @internal
 */
const addVoidShellOp: FuzzOp<{
    minX: number; minY: number; minZ: number;
    extX: number; extY: number; extZ: number;
}> = {
    name: 'addVoidShell',
    layer: 4,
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
        // Coincident-vertex pre-check: same rationale as L3 addCuboidShellOp.
        const corners: Vector3[] = [
            new Vector3(min.x, min.y, min.z),
            new Vector3(max.x, min.y, min.z),
            new Vector3(max.x, max.y, min.z),
            new Vector3(min.x, max.y, min.z),
            new Vector3(min.x, min.y, max.z),
            new Vector3(max.x, min.y, max.z),
            new Vector3(max.x, max.y, max.z),
            new Vector3(min.x, max.y, max.z),
        ];
        const COINCIDENT_TOL_SQ = 1e-2;
        for (const corner of corners) {
            for (const v of mesh.vertices.values()) {
                if (v.position.distanceToSquared(corner) <= COINCIDENT_TOL_SQ) {
                    return;
                }
            }
        }
        try {
            addCuboidShell(mesh, { min, max }, { reverseWinding: true });
        } catch {
            throw new Error(
                'addVoidShellOp: kernel rejected void-shell construction',
            );
        }
    },
};

// ─── F5 mix scenarios — new-kind + existing-topology combinations ────

const ARB_F5_TOL_SQ = 1e-2;

function f5_anyCoincidentVertex(
    mesh: import('../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh').HalfEdgeMesh,
    points: ReadonlyArray<Vector3>,
): boolean {
    if (mesh.vertices.size === 0) return false;
    for (const p of points) {
        for (const v of mesh.vertices.values()) {
            if (v.position.distanceToSquared(p) <= ARB_F5_TOL_SQ) return true;
        }
    }
    return false;
}

/**
 * `prismPlusTangentDevelopable` — author a triangular polygon prism
 * + a free-standing tangent-developable face positioned to share one
 * boundary point with one of the prism's side-face corners.
 *
 * Construction:
 *   1. Triangular prism in the XY plane, centered at `(cx, cy, cz)`,
 *      radius `r`, height `h`. Yields 5 faces (3 walls + 2 caps), all
 *      ruled-quad / planar.
 *   2. A tangent-developable face whose directrix is a cubic Bezier
 *      starting at the prism's first base corner and curving outward
 *      in (Y, Z). The directrix's `c(0)` coincides with the prism
 *      corner; `sRange` is `[0.1, 0.6]` so the resulting face's
 *      `c(0) + s_min·c'(0)` corner is OFFSET from the shared point —
 *      the two pieces touch in 3D space but aren't topologically
 *      glued (no shared half-edges). That's intentional: the kernel
 *      doesn't expose a "weld two free faces" primitive at this slice,
 *      so we exercise the adjacency-at-distance case the validator's
 *      cross-shell rules already handle.
 *
 * The two pieces sharing 3D space tests the FaceSurface ruling check
 * (rule 7.5 / 7.6) against the prism's adjacent ruled quads — the
 * `face-detection` pass walks both component boundaries independently.
 * @internal
 */
const prismPlusTangentDevelopableOp: FuzzOp<{
    cx: number; cy: number; cz: number;
    radius: number;
    height: number;
    bumpY: number;
    riseZ: number;
}> = {
    name: 'prismPlusTangentDevelopable',
    layer: 4,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        cx: arbCoord,
        cy: arbCoord,
        cz: arbCoord,
        radius: fc.float({ min: Math.fround(1), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
        height: fc.float({ min: Math.fround(1), max: Math.fround(10), noNaN: true, noDefaultInfinity: true }),
        bumpY: fc.float({ min: Math.fround(0.5), max: Math.fround(3), noNaN: true, noDefaultInfinity: true }),
        riseZ: fc.float({ min: Math.fround(0.5), max: Math.fround(3), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, { cx, cy, cz, radius, height, bumpY, riseZ }) => {
        // 1. Author the triangular prism corners.
        const baseCorners: Vector3[] = [];
        for (let i = 0; i < 3; i++) {
            const t = (i / 3) * Math.PI * 2;
            baseCorners.push(new Vector3(
                cx + radius * Math.cos(t),
                cy + radius * Math.sin(t),
                cz,
            ));
        }
        const topCorners = baseCorners.map(
            (c) => new Vector3(c.x, c.y, c.z + height),
        );
        if (f5_anyCoincidentVertex(mesh, [...baseCorners, ...topCorners])) {
            return;
        }
        try {
            addPolygonPrismShell(mesh, baseCorners, height);
        } catch {
            throw new Error('prismPlusTangentDevelopable: kernel rejected the prism authoring');
        }

        // 2. Author a tangent-developable face anchored near the
        //    first base corner. The directrix starts somewhat OFFSET
        //    in (+X, +Y, +Z) so the resulting face is a distinct
        //    component from the prism — the two share 3D space but no
        //    half-edges.
        const anchor = baseCorners[0];
        // Place the directrix starting at a small offset from the
        // anchor so we don't trigger the coincident-vertex skip.
        const directrixOrigin = new Vector3(
            anchor.x + radius * 1.2,
            anchor.y + radius * 0.6,
            anchor.z,
        );
        const directrix: BezierCurve = {
            type: 'bezier-cubic',
            controls: [
                directrixOrigin.clone(),
                directrixOrigin.clone().add(new Vector3(radius * 0.5, bumpY, 0.3 * riseZ)),
                directrixOrigin.clone().add(new Vector3(radius * 1.0, bumpY, 0.7 * riseZ)),
                directrixOrigin.clone().add(new Vector3(radius * 1.5, 0, riseZ)),
            ],
        };
        // Skip if the directrix controls collide with existing prism
        // vertices (rare but possible if extents wrap around).
        if (f5_anyCoincidentVertex(mesh, directrix.controls)) {
            return;
        }
        mesh.makeTangentDevelopableFace(directrix, [0.1, 0.6]);
    },
};

/**
 * `cuboidWithDevelopableBezierWindow` — author an axis-aligned cuboid
 * + a free-standing developable-bezier face with RATIONAL rails
 * positioned adjacent to (in 3D) one of the cuboid's side faces. The
 * "window" terminology reflects ADR-021 PromoteRegion intent — a hole
 * carved into a host face — but without an Assembly-aware harness we
 * can't invoke the PromoteRegion path. Instead the developable-bezier
 * face is a separate component that occupies a region near a cuboid
 * side, stressing the validator's cross-shell adjacency rules.
 *
 * The rational rails are quarter-circles (same construction as
 * `generateRationalCubicArcEdgeOp`), shifted so they fall WITHIN the
 * cuboid's plane region; the kernel's `makeDevelopableBezierFace` may
 * accept (with cylindrical k=1 weight proportionality) or reject
 * (Lang–Röschel ladder mismatch on float precision). Either outcome
 * is valid — the test asserts only that the resulting mesh validates.
 * @internal
 */
const cuboidWithDevelopableBezierWindowOp: FuzzOp<{
    minX: number; minY: number; minZ: number;
    extX: number; extY: number; extZ: number;
    windowR: number;
    windowOffY: number;
    windowOffZ: number;
}> = {
    name: 'cuboidWithDevelopableBezierWindow',
    layer: 4,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        minX: arbCoord,
        minY: arbCoord,
        minZ: arbCoord,
        extX: arbExtent,
        extY: arbExtent,
        extZ: arbExtent,
        windowR: fc.float({ min: Math.fround(0.3), max: Math.fround(3), noNaN: true, noDefaultInfinity: true }),
        windowOffY: fc.float({ min: Math.fround(0.5), max: Math.fround(3), noNaN: true, noDefaultInfinity: true }),
        windowOffZ: fc.float({ min: Math.fround(0.5), max: Math.fround(3), noNaN: true, noDefaultInfinity: true }),
    }),
    apply: (mesh, args) => {
        const min = new Vector3(args.minX, args.minY, args.minZ);
        const max = new Vector3(args.minX + args.extX, args.minY + args.extY, args.minZ + args.extZ);
        // 1. Author the cuboid.
        const cuboidCorners: Vector3[] = [
            new Vector3(min.x, min.y, min.z), new Vector3(max.x, min.y, min.z),
            new Vector3(max.x, max.y, min.z), new Vector3(min.x, max.y, min.z),
            new Vector3(min.x, min.y, max.z), new Vector3(max.x, min.y, max.z),
            new Vector3(max.x, max.y, max.z), new Vector3(min.x, max.y, max.z),
        ];
        if (f5_anyCoincidentVertex(mesh, cuboidCorners)) return;
        try {
            addCuboidShell(mesh, { min, max });
        } catch {
            throw new Error('cuboidWithDevelopableBezierWindow: kernel rejected the cuboid authoring');
        }

        // 2. Build a pair of rational-cubic quarter-arcs offset from
        //    one cuboid side face. The arcs lie OUTSIDE the cuboid
        //    along +X (so they don't share vertices), spaced apart by
        //    `windowOffY` so the two-rail topology mirrors a typical
        //    developable strip.
        const halfSweep = Math.PI / 4;
        const tanHalf = Math.tan(halfSweep);
        const cosHalf = Math.cos(halfSweep);

        // Build rail A — a quarter-arc on the +X side of the cuboid.
        const baseX = max.x + 0.5 + args.windowR;
        const baseY = (min.y + max.y) * 0.5;
        const baseZ = (min.z + max.z) * 0.5;
        const r = args.windowR;
        const P0_A = new Vector3(baseX + r, baseY, baseZ);
        const T_A = new Vector3(baseX + r, baseY + r * tanHalf, baseZ);
        const P2_A = new Vector3(baseX, baseY + r, baseZ);
        const w0 = 1, w1 = cosHalf, w2 = 1;
        const lift = (P: Vector3, w: number): number[] => [P.x * w, P.y * w, P.z * w, w];
        const lerp = (A: number[], B: number[], t: number): number[] => [
            (1 - t) * A[0] + t * B[0], (1 - t) * A[1] + t * B[1],
            (1 - t) * A[2] + t * B[2], (1 - t) * A[3] + t * B[3],
        ];
        const proj = (R: number[]): { P: Vector3; w: number } => ({
            P: new Vector3(R[0] / R[3], R[1] / R[3], R[2] / R[3]),
            w: R[3],
        });
        const buildArc = (basePts: { P0: Vector3; T: Vector3; P2: Vector3 }): RationalBezierCubic => {
            const H0 = lift(basePts.P0, w0);
            const H1 = lift(basePts.T, w1);
            const H2 = lift(basePts.P2, w2);
            const R0 = H0;
            const R1 = lerp(H0, H1, 2 / 3);
            const R2 = lerp(H1, H2, 1 / 3);
            const R3 = H2;
            const c0 = proj(R0), c1 = proj(R1), c2 = proj(R2), c3 = proj(R3);
            return {
                type: 'rational-bezier-cubic',
                controls: [c0.P, c1.P, c2.P, c3.P],
                weights: [c0.w, c1.w, c2.w, c3.w],
            };
        };
        const railA = buildArc({ P0: P0_A, T: T_A, P2: P2_A });

        // Rail B = rail A translated by (0, windowOffY, windowOffZ).
        const dy = args.windowOffY, dz = args.windowOffZ;
        const offset = new Vector3(0, dy, dz);
        const railB: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [
                railA.controls[0].clone().add(offset),
                railA.controls[1].clone().add(offset),
                railA.controls[2].clone().add(offset),
                railA.controls[3].clone().add(offset),
            ],
            weights: [...railA.weights] as RationalBezierCubic['weights'],
        };

        const cornerPositions = [
            railA.controls[0], railA.controls[3],
            railB.controls[0], railB.controls[3],
        ];
        if (f5_anyCoincidentVertex(mesh, cornerPositions)) return;

        const va0 = mesh.addVertex(railA.controls[0].clone());
        const va3 = mesh.addVertex(railA.controls[3].clone());
        const vb0 = mesh.addVertex(railB.controls[3].clone());
        const vb3 = mesh.addVertex(railB.controls[0].clone());
        let railAEdge, railBEdge;
        try {
            railAEdge = mesh.makeRationalBezierEdge(va0, va3, railA);
            const railBReversed: RationalBezierCubic = {
                type: 'rational-bezier-cubic',
                controls: [
                    railB.controls[3].clone(), railB.controls[2].clone(),
                    railB.controls[1].clone(), railB.controls[0].clone(),
                ],
                weights: [
                    railB.weights[3], railB.weights[2],
                    railB.weights[1], railB.weights[0],
                ],
            };
            railBEdge = mesh.makeRationalBezierEdge(vb0, vb3, railBReversed);
        } catch {
            // shared-face precondition not reachable from free
            // vertices; if the kernel still rejects, skip.
            return;
        }
        // null is fine — kernel rejects on weight-proportionality
        // tolerance miss; both outcomes leave the mesh valid.
        mesh.makeDevelopableBezierFace(railAEdge, railBEdge);
    },
};

/**
 * `twoBicubicPatchesSharedEdge` — author two adjacent
 * `rational-bezier-bicubic-patch` faces whose v=1 boundary on patch A
 * and v=0 boundary on patch B share their boundary CURVE geometry
 * (controls + weights). The two faces are topologically distinct
 * components (the kernel doesn't expose a "fuse two free patch faces"
 * primitive), but their boundary loops trace identical curves in 3D
 * space — the closest approximation to a multi-patch NURBS surface
 * representation without an ingest builder.
 *
 * Construction:
 *   1. Patch A — saddle with corners at `(0..1)^2 * span` in the XY
 *      plane, peak `peak` along Z.
 *   2. Patch B — translated by `(span, 0, 0)` in the +X direction,
 *      with its `i = 0` column controls copied from patch A's `i = 3`
 *      column. The shared column means the v=0 boundary of B traces
 *      the same rational-cubic Bezier as the v=1 boundary of A.
 *
 * Even without a shared-half-edge weld, the validator must accept
 * both patches and the surrounding mesh state (face IDs, twin
 * pairings, surface descriptors) must stay clean.
 * @internal
 */
const twoBicubicPatchesSharedEdgeOp: FuzzOp<{
    originX: number; originY: number; originZ: number;
    span: number;
    peak: number;
    useWeights: boolean;
}> = {
    name: 'twoBicubicPatchesSharedEdge',
    layer: 4,
    weight: 1,
    canApply: () => true,
    arbArgs: fc.record({
        originX: arbCoord,
        originY: arbCoord,
        originZ: arbCoord,
        span: fc.float({ min: Math.fround(1), max: Math.fround(15), noNaN: true, noDefaultInfinity: true }),
        peak: fc.float({ min: Math.fround(0.1), max: Math.fround(3), noNaN: true, noDefaultInfinity: true }),
        useWeights: fc.boolean(),
    }),
    apply: (mesh, { originX, originY, originZ, span, peak, useWeights }) => {
        // Build patch A's 4x4 net.
        const controlsA: Vector3[] = [];
        const weightsA: number[] = [];
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                const x = originX + (i / 3) * span;
                const y = originY + (j / 3) * span;
                const di = (i - 1.5) / 1.5;
                const dj = (j - 1.5) / 1.5;
                const z = originZ + peak * di * dj;
                controlsA.push(new Vector3(x, y, z));
                weightsA.push(useWeights && ((i + j) % 2 === 1) ? 1.5 : 1);
            }
        }

        // Pre-check the four corners of patch A.
        const cornerIdx = [0, 12, 3, 15];
        const cornersA = cornerIdx.map((i) => controlsA[i]);
        if (f5_anyCoincidentVertex(mesh, cornersA)) return;
        const faceA = mesh.makeRationalBezierBicubicPatchFace(controlsA, weightsA);
        if (!faceA) return;

        // Build patch B's net — translated +X by span. Patch B's i=0
        // column COPIES patch A's i=3 column (positions and weights),
        // so the v=0 boundary curve of B coincides with the v=1
        // boundary curve of A in 3D space.
        //
        // Patch A's i=3 column is controls[12..15]; patch B's i=0
        // column should match.
        const controlsB: Vector3[] = [];
        const weightsB: number[] = [];
        for (let i = 0; i < 4; i++) {
            for (let j = 0; j < 4; j++) {
                if (i === 0) {
                    // Copy patch A's i=3 row directly.
                    const sharedIdx = 3 * 4 + j;
                    controlsB.push(controlsA[sharedIdx].clone());
                    weightsB.push(weightsA[sharedIdx]);
                } else {
                    // Translated grid for the remaining columns.
                    const x = originX + span + (i / 3) * span;
                    const y = originY + (j / 3) * span;
                    const di = (i - 1.5) / 1.5;
                    const dj = (j - 1.5) / 1.5;
                    const z = originZ + peak * di * dj * 0.5;
                    controlsB.push(new Vector3(x, y, z));
                    weightsB.push(useWeights && ((i + j) % 2 === 1) ? 1.5 : 1);
                }
            }
        }
        const cornersB = cornerIdx.map((i) => controlsB[i]);
        // Note: cornersB[0] (i=0,j=0) coincides with cornersA[1]
        // (i=3,j=0) by construction (the shared edge). The
        // anyCornerCoincidesWithExistingVertex pre-check would reject
        // this — instead we skip the cornersB[0] and [2] (which are
        // the shared-edge endpoints) and only check the OTHER patch B
        // corners (cornersB[1] at i=3,j=0 and cornersB[3] at i=3,j=3).
        const cornersBNotShared = [cornersB[1], cornersB[3]];
        if (f5_anyCoincidentVertex(mesh, cornersBNotShared)) return;
        mesh.makeRationalBezierBicubicPatchFace(controlsB, weightsB);
    },
};

// Re-export the coord / extent helpers used by the mix scenarios.
// `arbCoord` is locally defined above; the F5 scenarios use the same
// bounded range as the rest of the L4 alphabet.

/** @internal */
export const L4_OPS: FuzzOp[] = [
    addVoidShellOp as FuzzOp,
];

/**
 * F5 mix scenarios — exported separately so the default L4_OPS
 * alphabet stays backward-compatible. The MIX_NEW_KINDS_BIAS sequence
 * generator + smoke-run test include these explicitly.
 * @internal
 */
export const F5_MIX_OPS: FuzzOp[] = [
    prismPlusTangentDevelopableOp as FuzzOp,
    cuboidWithDevelopableBezierWindowOp as FuzzOp,
    twoBicubicPatchesSharedEdgeOp as FuzzOp,
];
