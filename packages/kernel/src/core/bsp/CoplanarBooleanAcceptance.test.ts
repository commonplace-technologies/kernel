/**
 * ADR-036 — Acceptance corpus for the partial / adjacent-coplanar
 * Boolean fix.
 *
 * **What this file is.** The forcing-function gate for this fix *and*
 * for the Phase-7 Boolean UI. It pins, as deliberate **expected
 * failures**, the geometrically-correct results of Boolean operations on
 * the abutting / stacked / partially-overlapping box family — the
 * single most common architectural massing configuration. Every
 * correctness assertion here fails **today** (the Phase-4 limitation
 * over-drops coplanar portions, leaving holes on the shared plane) and
 * is therefore wrapped in `it.fails(...)` so the suite stays green. When
 * the coplanar-resolution slice lands, each `it.fails` flips to
 * `it` and the corpus becomes the acceptance gate that proves the fix.
 *
 * **The bug pinned.** Phase 3 emits `'on'` for any polygon coplanar with
 * a tree splitter — it cannot distinguish "on the *actual* shared face"
 * from "on the *extended* face-plane but outside the face". The simple
 * Phase-4 recombination rule then drops the non-overlapping coplanar
 * portions of the shared plane, so the merged solid comes out with holes
 * (boundary half-edges with `null` twins) over the non-overlapping
 * extent. `validateMesh` reports those holes; the Euler characteristic
 * is wrong; faces are missing over part of the shared plane.
 *
 * **The fix (NOT yet landed).** An additive 2D-overlap
 * resolver (option (b) in the plan): for each shared plane, project
 * coplanar A/B faces to 2D and clip into A∩B (coincident region, kept
 * once per the existing tables) and A∖B / B∖A (re-classified by ordinary
 * point-in-solid). The correctness gates the corpus encodes:
 *
 *   1. **Holed host → inner loop (H+1).** When the coincident region is
 *      interior to a larger host face, the trimmed host becomes a holed
 *      face (an annular frame with an inner loop). Euler balances only if
 *      H increments for the ring. Asserted directly in the stacked
 *      box-on-slab case (the seam / holed-face case).
 *   2. **Shared seam vertices → manifold.** Distinct-but-close seam
 *      vertices would be a T-junction = non-manifold edge. A correct
 *      result is `validateMesh`-clean (no `null` twins, no figure-eight
 *      loops), which the corpus asserts everywhere.
 *   3. **Measure-zero (edge-adjacent / face-flush) contact contributes
 *      no coincident region.** Two solids that touch only on a plane
 *      (zero interior overlap) leave both operands intact; difference of
 *      a flush-stacked box is the host unchanged. Asserted in the
 *      stacked-difference case.
 *
 * **Assertion level.** Where this corpus asserts end-to-end it goes
 * through the assembled `HalfEdgeMesh` (so `validateMesh` and the
 * Euler–Poincaré counts apply), consistent with
 * a host test. The properties asserted are
 * exactly what the fix must satisfy: no holes on shared planes,
 * `validateMesh` clean, correct Euler characteristic
 * (χ = V − E + F − H = 2(C − G)), and faces present over the full
 * shared extent.
 *
 * **`it.fails` discipline.** Per the project's live-bug-list convention
 * (`packages/kernel/src/core/half-edge/limitations/`, docs/limitations/README.md): a known-broken case is
 * pinned with `it.fails(...)` so the suite stays GREEN — the assertion
 * is *expected to fail today*. Vitest reports an `it.fails` test as
 * passing when its body throws (an assertion failure counts), and as a
 * hard FAILURE if the body unexpectedly passes — which is exactly the
 * signal we want when the fix lands. The control cases (fully-coincident
 * boxes, flush-abutting difference) that already work are plain `it(...)`
 * and confirm the harness is not asserting vacuously.
 *
 * Companion: the `KNOWN LIMITATION: partial/adjacent-coplanar faces are
 * over-dropped (deferred)` test in `Recombine.test.ts` pins the same bug
 * at the raw-triangle-count level. This file pins it at the assembled-
 * mesh / topology level — the level the fix and the Phase-7 UI must
 * satisfy.
 *
 * @see ./Recombine.ts
 * @see ADR-036  (Phase 4 KNOWN LIMITATION)
 * @see the host tests (end-to-end convention)
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree } from './BspTree';
import { recombine, type BooleanOp } from './Recombine';
import { assembleBrep } from './AssembleBrep';
import {
    validateMesh,
    computeEulerPoincareCounts,
} from '../half-edge/MeshValidator';
import type { BspPolygon, BspNode } from './BspTree';

// ─── Helpers ────────────────────────────────────────────────────────

interface PreppedOperand {
    polys: BspPolygon[];
    tree: BspNode;
}

/** Build a cuboid HalfEdgeMesh, tessellate it for the BSP, and build its tree. */
function prepCuboid(min: Vector3, max: Vector3, meshId: string): PreppedOperand {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    const polys = tessellateMeshForBsp(mesh, meshId);
    const tree = buildBspTree(polys);
    if (!tree) throw new Error(`expected non-null BSP tree for operand ${meshId}`);
    return { polys, tree };
}

/**
 * Run a Boolean on two axis-aligned cuboids and assemble the recombined
 * triangle list back into a `HalfEdgeMesh`.
 *
 * `mergeCoplanar` defaults `true` so the assembled mesh reports its
 * faces at the parametric level — adjacent coplanar triangles coalesce
 * into n-gon faces and holed hosts surface as a single annular face with
 * an inner loop (H counts the ring). This is the level at which the
 * holed-face / inner-loop correctness gate is meaningful.
 */
function booleanMesh(
    a: PreppedOperand,
    b: PreppedOperand,
    op: BooleanOp,
    mergeCoplanar = true,
): HalfEdgeMesh {
    const tris = recombine(a.polys, b.polys, a.tree, b.tree, op);
    return assembleBrep(tris, { mergeCoplanar });
}

/**
 * Assert a mesh is a hole-free, `validateMesh`-clean closed solid with
 * the given topological invariants. This is the core "the Boolean
 * produced a watertight result" gate.
 *
 *  - `validateMesh` clean ⇒ no `null` twins (no holes on shared planes),
 *    no broken / figure-eight loops, no T-junctions.
 *  - χ = V − E + F − H = 2(C − G) is the Euler–Poincaré invariant every
 *    valid B-rep satisfies (Mantyla 1988 §4.4).
 */
function expectClosedSolid(
    mesh: HalfEdgeMesh,
    expected: { C: number; G: number; H?: number },
): void {
    // No holes / no non-manifold artifacts on the shared plane.
    expect(validateMesh(mesh)).toEqual([]);

    const counts = computeEulerPoincareCounts(mesh);
    expect(counts.C).toBe(expected.C);
    expect(counts.G).toBe(expected.G);
    if (expected.H !== undefined) expect(counts.H).toBe(expected.H);

    // Euler–Poincaré balance: χ = 2(C − G).
    const chi = counts.V - counts.E + counts.F - counts.H;
    expect(chi).toBe(2 * (expected.C - expected.G));
}

/**
 * Assert a mesh is a single, simple (genus-0, hole-free) closed solid —
 * the common "one watertight blob, no handles, no inner rings" shape.
 * χ must be exactly 2.
 */
function expectSingleSimpleSolid(mesh: HalfEdgeMesh): void {
    expectClosedSolid(mesh, { C: 1, G: 0, H: 0 });
}

/** The signed bounding box of every vertex actually present in the mesh. */
function meshBounds(mesh: HalfEdgeMesh): { min: Vector3; max: Vector3 } {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) {
        min.min(v.position);
        max.max(v.position);
    }
    return { min, max };
}

// ════════════════════════════════════════════════════════════════════
// Case 1 — Abutting unit cubes
// ════════════════════════════════════════════════════════════════════
//
//   A = [0,1]^3,  B = [1,2] × [0,1]^2.
//
// The boxes are aligned in y and z and adjacent in x. B's ±y / ±z faces
// share A's ±y / ±z face *planes* but cover x ∈ [1,2] instead of [0,1];
// the shared x = 1 plane is interior to the union and dissolves. The
// correct union is a single hole-free [0,2] × [0,1]^2 box (χ = 2).
//
// CURRENT (buggy) behavior: recombination over-drops B's coplanar
// side-faces, so the assembled mesh has holes (null twins) on its ±y/±z
// faces over x ∈ [1,2]; `validateMesh` reports errors and χ ≠ 2.
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 acceptance — abutting unit cubes (union)', () => {
    const A = () => prepCuboid(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
    const B = () => prepCuboid(new Vector3(1, 0, 0), new Vector3(2, 1, 1), 'B');

    it(
        'union is a hole-free, validateMesh-clean [0,2]×[0,1]^2 solid (χ = 2)',
        () => {
            const mesh = booleanMesh(A(), B(), 'union');
            // The single merged box: one shell, genus 0, no inner rings.
            expectSingleSimpleSolid(mesh);
        },
    );

    it(
        'union covers the full merged x-extent [0,2] — no missing faces past x = 1',
        () => {
            const mesh = booleanMesh(A(), B(), 'union');
            // First the watertight gate — the bound check below is only
            // meaningful once the surface is actually closed.
            expect(validateMesh(mesh)).toEqual([]);
            const { min, max } = meshBounds(mesh);
            expect(min.x).toBeCloseTo(0);
            expect(max.x).toBeCloseTo(2);
            expect(min.y).toBeCloseTo(0);
            expect(max.y).toBeCloseTo(1);
            expect(min.z).toBeCloseTo(0);
            expect(max.z).toBeCloseTo(1);
        },
    );

    it(
        'union assembles to the canonical 6-face box after coplanar merge',
        () => {
            const mesh = booleanMesh(A(), B(), 'union', /* mergeCoplanar */ true);
            expect(validateMesh(mesh)).toEqual([]);
            const { F } = computeEulerPoincareCounts(mesh);
            // A merged [0,2]×[0,1]^2 box has exactly 6 planar faces — the
            // shared x = 1 wall is gone and the two halves of each side
            // face fuse into one rectangle.
            expect(F).toBe(6);
        },
    );
});

// ════════════════════════════════════════════════════════════════════
// Case 2 — Stacked box-on-slab with partial coplanar overlap
//          (the seam / holed-face case)
// ════════════════════════════════════════════════════════════════════
//
//   A = [0,3]^2 × [0,1]  (a slab),  B = [1,2]^2 × [1,2]  (a box on top).
//
// A's top face (z = 1) and B's bottom face (z = 1) are coplanar. B's
// footprint [1,2]^2 is interior to A's top [0,3]^2, so:
//
//   - UNION: A's top becomes a *holed frame* — the [0,3]^2 square minus
//     the [1,2]^2 hole where B rises (a single annular face, H += 1).
//     B's bottom is interior to the union and dissolves. The result is a
//     single closed shell, genus 0, with one inner loop. Euler balances
//     only if H increments for that ring.
//   - DIFFERENCE A − B: B's interior is disjoint from A's interior (they
//     meet only on the z = 1 plane — a measure-zero contact). So
//     A − B = A unchanged: the clean [0,3]^2 × [0,1] slab.
//
// CURRENT (buggy) behavior: the over-drop leaves holes on the z = 1
// seam; `validateMesh` reports errors and the topology is corrupt
// (χ wrong; multiple spurious shells after merge).
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 acceptance — stacked box-on-slab (seam / holed-face case)', () => {
    const A = () => prepCuboid(new Vector3(0, 0, 0), new Vector3(3, 3, 1), 'A');
    const B = () => prepCuboid(new Vector3(1, 1, 1), new Vector3(2, 2, 2), 'B');

    it(
        'union is one closed shell with a holed top frame (inner loop, H ≥ 1, χ = 2)',
        () => {
            const mesh = booleanMesh(A(), B(), 'union');
            // Watertight + correct single-shell topology. The top-of-slab
            // frame carries an inner loop, so H ≥ 1 and the Euler balance
            // must account for the ring: χ = V − E + F − H = 2 (C=1, G=0).
            expect(validateMesh(mesh)).toEqual([]);
            const counts = computeEulerPoincareCounts(mesh);
            expect(counts.C).toBe(1); // single fused shell, not the buggy multi-shell
            expect(counts.G).toBe(0); // a box-on-slab has no handle
            expect(counts.H).toBeGreaterThanOrEqual(1); // the holed frame's ring
            const chi = counts.V - counts.E + counts.F - counts.H;
            expect(chi).toBe(2); // 2(C − G) = 2 — balances ONLY if H counts the ring
        },
    );

    it(
        'union top frame is a single annular face with exactly one inner loop',
        () => {
            const mesh = booleanMesh(A(), B(), 'union');
            expect(validateMesh(mesh)).toEqual([]);
            // Gate 1: the trimmed host must be ONE holed face
            // routed through the inner-loop path — never a single corrupted
            // boundary loop and never split into spurious extra shells. The
            // whole solid has exactly one ring (the top frame's hole).
            const { H, C } = computeEulerPoincareCounts(mesh);
            expect(C).toBe(1);
            expect(H).toBe(1);
        },
    );

    it(
        'difference A − B equals A: B only touches the z = 1 plane (measure-zero overlap)',
        () => {
            const mesh = booleanMesh(A(), B(), 'difference');
            // Gate 3: a flush, measure-zero contact contributes no
            // coincident solid region, so A is returned unchanged — the
            // clean [0,3]^2 × [0,1] slab (single simple solid).
            expectSingleSimpleSolid(mesh);

            // And the result must occupy exactly A's extent: nothing of B
            // (which lived in z ∈ [1,2]) survives, no hole is punched.
            expect(validateMesh(mesh)).toEqual([]);
            const { min, max } = meshBounds(mesh);
            expect(min.x).toBeCloseTo(0);
            expect(min.y).toBeCloseTo(0);
            expect(min.z).toBeCloseTo(0);
            expect(max.x).toBeCloseTo(3);
            expect(max.y).toBeCloseTo(3);
            expect(max.z).toBeCloseTo(1); // nothing reaches up into B's z ∈ (1,2]
        },
    );

    // ──────────────────────────────────────────────────────────────
    // Stacked-box confirmation — the holed host top face, end to end.
    //
    // The two `union …` cases above assert the *whole-solid* invariants
    // (single shell, χ = 2, exactly one ring). This case pins the ring
    // to the RIGHT face: the host slab's top (z = 1) is the annular
    // frame, its inner loop is the [1,2]^2 footprint where B rises, and
    // the Euler–Poincaré balance V − E + F − H = 2(C − G) holds with that
    // ring counted. It is the direct forcing-function for the ADR-036
    // T-junction reconciliation: the host top only becomes
    // a watertight holed face once the wall-plane T-junctions on A's far
    // faces are reconciled at assembly (`ResolveTJunctions`) and the
    // merge's orphaned interior vertices are pruned.
    // ──────────────────────────────────────────────────────────────
    it(
        'union: the holed face is the host top (z = 1) with exactly one [1,2]^2 inner loop, Euler balances',
        () => {
            const mesh = booleanMesh(A(), B(), 'union');

            // Watertight, and the Euler–Poincaré invariant balances with
            // the ring counted (Mantyla 1988 §4.4).
            expect(validateMesh(mesh)).toEqual([]);
            const counts = computeEulerPoincareCounts(mesh);
            expect(counts.V - counts.E + counts.F - counts.H).toBe(
                2 * (counts.C - counts.G),
            );

            // Exactly one inner loop in the whole solid, and it lives on a
            // single face.
            const holedFaces = [...mesh.faces.values()].filter(
                (f) => f.innerLoops.length > 0,
            );
            expect(holedFaces.length).toBe(1);
            const hostTop = holedFaces[0];
            expect(hostTop.innerLoops.length).toBe(1);

            // That holed face is the host slab's top: it lies in the
            // z = 1 plane and its outer loop spans A's full [0,3]^2 footprint.
            const outer = mesh.getFaceVertices(hostTop);
            for (const v of outer) expect(v.position.z).toBeCloseTo(1);
            const ox = outer.map((v) => v.position.x);
            const oy = outer.map((v) => v.position.y);
            expect(Math.min(...ox)).toBeCloseTo(0);
            expect(Math.max(...ox)).toBeCloseTo(3);
            expect(Math.min(...oy)).toBeCloseTo(0);
            expect(Math.max(...oy)).toBeCloseTo(3);

            // The inner loop is exactly B's [1,2]^2 footprint at z = 1.
            const innerHe = hostTop.innerLoops[0];
            const inner = mesh.getFaceVertices(hostTop, 0);
            expect(inner.length).toBeGreaterThanOrEqual(4);
            for (const v of inner) expect(v.position.z).toBeCloseTo(1);
            const ix = inner.map((v) => v.position.x);
            const iy = inner.map((v) => v.position.y);
            expect(Math.min(...ix)).toBeCloseTo(1);
            expect(Math.max(...ix)).toBeCloseTo(2);
            expect(Math.min(...iy)).toBeCloseTo(1);
            expect(Math.max(...iy)).toBeCloseTo(2);
            // The inner-loop half-edge belongs to the host top face — the
            // ring is routed through the inner-loop path, not a stray loop.
            expect(innerHe.face).toBe(hostTop);
        },
    );
});

// ════════════════════════════════════════════════════════════════════
// Case 3 — Parametric sweep over the shared-plane family
// ════════════════════════════════════════════════════════════════════
//
// Vary B's offset along the two in-plane axes of the shared x = 1 plane
// (and add a small footprint shrink that introduces a rotation-like
// asymmetry of the coincident sub-rectangle). For every member of the
// family the union must be hole-free + `validateMesh`-clean. The shape
// of the overlap region differs (full-face, partial-strip, interior
// patch, corner patch), exercising every topological sub-case the
// 2D-overlap resolver must get right:
//
//   - full coincident face  → the wall dissolves entirely (no ring);
//   - partial coincident rect flush to one edge → trimmed host is still
//     simply connected (no ring), seam runs edge-to-edge;
//   - coincident rect interior to the host face → trimmed host is a
//     holed frame (a ring, H += 1).
//
// The full-face member flipped. The four partial-
// overlap *edge-flush* members (+y / +z / diagonal / corner) flipped with
// the partial-coplanar clip (`CoplanarResolve.clipFragmentByExtent`),
// which splits a straddling host face into its coincident region and its
// overhang residual. The *interior-patch* member (holed host) flipped with
// the holed-host windowpane (`CoplanarResolve.tryResolveHoledHost`),
// which emits the host residual as four conformal frame trapezoids that
// merge to a single clean bridge → splitAnnularFaces (KEMR) → H = 1. All
// six members now pass. This clip is a SELECTION fix, distinct from the
// interior-overlap holed-face ASSEMBLY fix above.
// ════════════════════════════════════════════════════════════════════

interface SweepMember {
    readonly label: string;
    /** B's AABB; A is fixed at [0,1]^3 and B abuts on the x = 1 plane. */
    readonly bMin: Vector3;
    readonly bMax: Vector3;
    /** Whether B's y/z footprint is fully contained inside A's [0,1]^2. */
    readonly bFootprintInteriorToA: boolean;
    /**
     * True once the resolver makes this member watertight + correct.
     *
     * These members are a DIFFERENT family from the fix: here B abuts
     * A on the shared **x = 1 plane** with a partial y/z overlap, so the
     * coplanar `'on'` *selection* is itself incomplete — the host's whole
     * x = 1 face classifies `'on'` as one straddling fragment (the frozen
     * Phase-3 `'on'` path does not split it against B's bounding planes).
     * The clip (`CoplanarResolve.clipFragmentByExtent`) splits that
     * straddling fragment into its coincident region (∩ B's extent) and its
     * overhang residual (∖ extent), applying the coincident rule to the
     * former and the in/out rule to the latter. This is a SELECTION fix,
     * distinct from the assembly-only T-junction reconciliation.
     *
     * The four *edge-flush* partial members (+y / +z / diagonal / corner)
     * are resolved by the clip; the *interior-patch* member (holed host) is
     * resolved by the holed-host windowpane (`tryResolveHoledHost`), which
     * emits a conformal frame that merges to a clean bridge → KEMR → H = 1.
     * All members now pass.
     *
     * Contrast the *interior-overlap holed-face* case the T-junction reconciliation fixes — the
     * "stacked box-on-slab" describe block above, where B sits ON TOP of
     * A's z = 1 face with a fully-interior footprint: there the host top is
     * conformally grid-split by B's walls (no straddling fragment), so the
     * selection was already correct and only the wall-plane T-junctions
     * blocked watertight assembly. That conformal path is unchanged by the
     * clip (a non-straddling fragment never enters it).
     */
    readonly currentlyResolved: boolean;
}

const A_UNIT = () => prepCuboid(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');

const SWEEP: readonly SweepMember[] = [
    {
        label: 'flush full-face (B footprint = A footprint)',
        bMin: new Vector3(1, 0, 0),
        bMax: new Vector3(2, 1, 1),
        bFootprintInteriorToA: false,
        // Disjoint-extent / full-face coincidence — resolved.
        currentlyResolved: true,
    },
    {
        label: '+y half-offset (coincident strip flush to the y/z edges)',
        bMin: new Vector3(1, 0.5, 0),
        bMax: new Vector3(2, 1.5, 1),
        bFootprintInteriorToA: false,
        // Resolved by the partial-coplanar clip (CoplanarResolve.
        // clipFragmentByExtent): the straddling host face is split into its
        // coincident strip (dissolved) and its overhang residual (kept).
        currentlyResolved: true,
    },
    {
        label: '+z half-offset on the other in-plane axis',
        bMin: new Vector3(1, 0, 0.5),
        bMax: new Vector3(2, 1, 1.5),
        bFootprintInteriorToA: false,
        currentlyResolved: true, // the clip — same as +y, other in-plane axis
    },
    {
        label: 'diagonal offset on both in-plane axes (corner-patch overlap)',
        bMin: new Vector3(1, 0.5, 0.5),
        bMax: new Vector3(2, 1.5, 1.5),
        bFootprintInteriorToA: false,
        currentlyResolved: true, // the clip — corner-patch coincident region
    },
    {
        label: 'shrunk + centered footprint (coincident patch interior to A — holed host)',
        bMin: new Vector3(1, 0.25, 0.25),
        bMax: new Vector3(2, 0.75, 0.75),
        bFootprintInteriorToA: true,
        // Resolved by the holed-host windowpane (CoplanarResolve.
        // tryResolveHoledHost): the host residual is emitted as four conformal
        // frame trapezoids that merge to a single clean bridge edge, which
        // splitAnnularFaces promotes (KEMR) to a proper inner loop — H = 1.
        // (Pre-windowpane the per-fragment clip left a collinear-overlap
        // bridge that could not be promoted, stranding it at H = 0.)
        currentlyResolved: true,
    },
    {
        label: 'shrunk + corner footprint (coincident patch flush to two edges)',
        bMin: new Vector3(1, 0, 0),
        bMax: new Vector3(2, 0.5, 0.5),
        bFootprintInteriorToA: false,
        currentlyResolved: true, // the clip — coincident patch flush to two edges
    },
];

describe('ADR-036 acceptance — parametric sweep over the shared x = 1 plane (union)', () => {
    for (const member of SWEEP) {
        // Every member of the family is now resolved: the full-face member,
        // the four edge-flush partial members (the
        // clip), and the interior-patch holed host (the windowpane).
        const runner = member.currentlyResolved ? it : it.fails;
        runner(
            `union is hole-free + validateMesh-clean — ${member.label}`,
            () => {
                const a = A_UNIT();
                const b = prepCuboid(member.bMin, member.bMax, 'B');
                const mesh = booleanMesh(a, b, 'union');

                // The invariant that must hold for EVERY member of the
                // family: a watertight closed solid (no holes on the
                // shared plane), single shell, genus 0.
                expect(validateMesh(mesh)).toEqual([]);
                const counts = computeEulerPoincareCounts(mesh);
                expect(counts.C).toBe(1);
                expect(counts.G).toBe(0);

                // χ = 2(C − G) = 2 regardless of whether the trimmed host
                // gained a ring — H is whatever the geometry dictates, but
                // the balance must hold.
                const chi = counts.V - counts.E + counts.F - counts.H;
                expect(chi).toBe(2);

                // When B's footprint is strictly interior to A's shared
                // face, the trimmed host MUST be a holed frame (a ring).
                // When it is flush to an edge, it must NOT spuriously add
                // a ring. This is the discriminating topological gate the
                // 2D-overlap resolver has to get right.
                if (member.bFootprintInteriorToA) {
                    expect(counts.H).toBeGreaterThanOrEqual(1);
                } else {
                    expect(counts.H).toBe(0);
                }
            },
        );
    }

    // Holed-host confirmation — pin the ring to the RIGHT face and shape,
    // mirroring the stacked-box confirmation. The shrunk+centered union's
    // host x = 1 face must be a single holed face whose one inner loop is
    // exactly B's [0.25,0.75]^2 footprint, with the Euler–Poincaré balance held.
    it('holed host: the x = 1 face has exactly one [0.25,0.75]^2 inner loop', () => {
        const a = A_UNIT();
        const b = prepCuboid(new Vector3(1, 0.25, 0.25), new Vector3(2, 0.75, 0.75), 'B');
        const mesh = booleanMesh(a, b, 'union');

        expect(validateMesh(mesh)).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(2 * (counts.C - counts.G));

        // Exactly one inner loop in the whole solid, on a single face.
        const holed = [...mesh.faces.values()].filter((f) => f.innerLoops.length > 0);
        expect(holed.length).toBe(1);
        const host = holed[0];
        expect(host.innerLoops.length).toBe(1);

        // That face is A's +x face (x = 1), and its inner loop is B's footprint.
        const outer = mesh.getFaceVertices(host);
        for (const v of outer) expect(v.position.x).toBeCloseTo(1);
        const inner = mesh.getFaceVertices(host, 0);
        expect(inner.length).toBeGreaterThanOrEqual(4);
        for (const v of inner) expect(v.position.x).toBeCloseTo(1);
        const iy = inner.map((v) => v.position.y);
        const iz = inner.map((v) => v.position.z);
        expect(Math.min(...iy)).toBeCloseTo(0.25);
        expect(Math.max(...iy)).toBeCloseTo(0.75);
        expect(Math.min(...iz)).toBeCloseTo(0.25);
        expect(Math.max(...iz)).toBeCloseTo(0.75);
        expect(host.innerLoops[0].face).toBe(host);
    });
});

// ════════════════════════════════════════════════════════════════════
// Controls — already-correct cases (plain `it`, must PASS today)
// ════════════════════════════════════════════════════════════════════
//
// These guard against the corpus asserting vacuously: the same helpers
// and the same assembled-mesh path applied to configurations Phase 4
// ALREADY handles correctly must pass right now. If one of these ever
// regresses, the coplanar fix broke a working case.
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 acceptance — controls (already correct; must pass)', () => {
    it('fully-coincident cubes (A = B): union is the single clean box (χ = 2)', () => {
        // Identical extents → every shared face is fully coincident, the
        // case Phase 4 handles correctly. This proves the watertight gate
        // and the helpers fire on a genuinely-closed result.
        const a = prepCuboid(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const b = prepCuboid(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'B');
        const mesh = booleanMesh(a, b, 'union');
        expectSingleSimpleSolid(mesh);
    });

    it('flush-abutting difference A − B (B fully on the far side): A is unchanged (χ = 2)', () => {
        // A = [0,1]^3, B = [1,2]×[0,1]^2. B's interior is disjoint from
        // A's; A − B = A. The shared x = 1 face is coplanar-opposed and
        // kept from A's side — Phase 4 already gets this right, so it is a
        // PASS today and a regression guard for the fix.
        const a = prepCuboid(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const b = prepCuboid(new Vector3(1, 0, 0), new Vector3(2, 1, 1), 'B');
        const mesh = booleanMesh(a, b, 'difference');
        expectSingleSimpleSolid(mesh);
        const { max } = meshBounds(mesh);
        expect(max.x).toBeCloseTo(1); // nothing of B survives
    });

    it('disjoint cubes: union assembles to a valid two-shell mesh (χ = 4)', () => {
        // No coplanarity at all — the simplest watertight check. Two
        // separate shells: V−E+F−H = 2(C−G) = 4 for C=2, G=0.
        const a = prepCuboid(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
        const b = prepCuboid(new Vector3(5, 5, 5), new Vector3(6, 6, 6), 'B');
        const mesh = booleanMesh(a, b, 'union');
        expectClosedSolid(mesh, { C: 2, G: 0, H: 0 });
    });
});
