// Regression for docs/limitations/live/bsp-boolean-inner-loops-on-curved-faces-ruled-strips-trim-h.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh, type Face } from '../HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../MeshValidator';
import { addCuboidShell, closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import type { ArcCurve } from '../EdgeCurve';
import { tessellateMeshForBsp } from '../../bsp/TessellationGateway';
import { emptyRefitReport, loadExactBooleanEngine, meshDifference, meshIntersection } from '../../bsp/MeshBoolean';
import { momentSignedVolume } from '../ShellVolume';
import { exactBoolean } from '../../bsp/ExactBoolean';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadHostPatchImpl } from '../HostPatchCore';
import { buildMonogonSolid } from '../DevelopedArcTrim.testutil';
import { addWindowOnWall } from '../GeodesicCircleCrossing.testutil';
import { loadCurveIntersectionSolver } from '../../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../../math/FaceIntersection';

// =====================================================================
// Limitation (NARROWED): BSP Boolean on a holed CURVED face — the
// ruled strip now trims honestly; the residual sub-cases are rejected
// =====================================================================
//
// The limitations list: "BSP Boolean trims inner loops on ruled curved faces; the
// residual holed-curved sub-cases are policy-rejected".
//
// Original limitation: every curved tessellator in
// `TessellationGateway.ts` sampled the face's FULL parameter domain and
// never read `face.innerLoops`, so a holed curved wall — a cylinder
// side face carrying an inscribed window — entered `meshUnion` /
// `meshDifference` as a SOLID strip: the hole was silently filled in
// before the Boolean started, wrong geometry with no error. Found by
// the 2026-07-25 review; mitigated by the policy
// rejection (ADR-034 precedent).
//
// NARROWED by the structural close: `pushRuledStripFace` now
// triangulates a holed `ruled` / `developable-bezier` strip in `(u, v)`
// with each inner loop as an `earcut` hole ring, re-densified against
// the untrimmed strip's `u`-grid so the chord budget is unchanged
// (`packages/kernel/src/core/math/RuledStripTrim.ts`; full coverage in
// `RuledStripTrim.test.ts` + `TessellationGateway.holedRuled.test.ts`).
// What REMAINS rejected — typed `BooleanTessellationRejection`, tag
// `bsp-holed-curved-face` (unchanged), now carrying a `reason`:
//
//   - `closed-band-wall` — NARROWED AGAIN (2026-07-26) to the case where
//     the openings leave NO usable seam. A holed MONOGON (full-circle)
//     wall's `u` domain wraps, so a ring straddling the seam has a
//     disconnected `(u, v)` pre-image; the close is to move the SEAM
//     rather than the hole (`packages/kernel/src/core/math/ClosedBandSeam.ts` picks a
//     ruling that misses every ring, quantized to whole grid columns so
//     the rotation is a cyclic permutation of the rail's own sample
//     array and stays bitwise-crack-free against the caps). It now fires
//     only when the openings run nearly the whole way round (no gap a
//     full `u` column wide), when a ring WINDS around the band, or when
//     only ONE rail is a self-loop. Full matrix in
//     `packages/kernel/src/core/bsp/TessellationGateway.closedBand.test.ts`.
//   - `curved-kind-unsupported` — RETIRED 2026-10-14 (ADR-108 K4): the
//     tangent-developable, rational-bezier bicubic patch and NURBS kinds
//     are emitted on their own cells with every hole ring trimmed
//     (`packages/kernel/src/core/math/GridRegionTrim.ts`).
//   - `inner-loop-off-surface` / `inner-loop-uv-inverse-failed` — the
//     hole outline cannot be placed on the surface honestly. Probed
//     2026-07-26 and confirmed GENUINE unsupported input, not an inverse
//     gap: `projectPointToRuledUV` resolves an on-wall point to a
//     residual of ~1e-9 on a monogon cylinder at every axis orientation
//     (Z / X / Y / tilted / near-degenerate), seven orders inside the
//     scale-relative 1e-3·extent budget.
//
// The PLANAR path was never rejected — it already excludes hole
// interiors via earcut hole rings; the boundary control below stays.
//
// The adjacent arc-bounded-boundary gap (a closed solid with a curved
// wall could not pass `MeshBoolean`'s watertight postcondition, because
// `pushPlanarFace` never densified an arc boundary, so a cylinder's caps
// chorded it or — at 2 or 1 corner vertices — emitted nothing) is the
// OTHER half of the per-triangle-normals fix, and is CLOSED: see
// `packages/kernel/src/core/bsp/TessellationGateway.arcBounded.test.ts`.
// =====================================================================
describe('regression: holed curved faces — ruled strips trim, residual sub-cases policy-rejected', () => {
    /** Closed monogon cylinder (axis +Z); returns its single ruled side face. */
    function buildCylinder(radius: number, height: number): {
        mesh: HalfEdgeMesh;
        sideFace: Face;
    } {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1),
        );
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, height);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        let sideFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            let ec = 0;
            let h = f.outerLoop!;
            const s = h;
            do { ec++; h = h.next!; if (ec > 20) break; } while (h !== s);
            if (ec === 4 && f.surface.kind === 'ruled') sideFace = f;
        }
        if (!sideFace) throw new Error('buildCylinder: no ruled side face');
        return { mesh, sideFace };
    }

    /** Author an inscribed 4-corner window ON the cylinder's curved wall. */
    function authorCylinderWindow(
        mesh: HalfEdgeMesh,
        sideFace: Face,
        radius: number,
        t0: number,
        t1: number,
        z0: number,
        z1: number,
    ): void {
        const oc = (t: number, z: number) =>
            new Vector3(radius * Math.cos(t), radius * Math.sin(t), z);
        const p = [oc(t0, z0), oc(t1, z0), oc(t1, z1), oc(t0, z1)];
        const before = mesh.faces.get(sideFace.id)!.innerLoops.length;
        const v0 = mesh.addVertex(p[0]);
        const v1 = mesh.makeEdgeVertex(v0, p[1]).vertex;
        const v2 = mesh.makeEdgeVertex(v1, p[2]).vertex;
        const v3 = mesh.makeEdgeVertex(v2, p[3]).vertex;
        mesh.makeFaceEdge(v3, v0);
        const sf = mesh.faces.get(sideFace.id)!;
        if (sf.innerLoops.length !== before + 1) {
            throw new Error(
                `authorCylinderWindow: expected ${before + 1} inner loops`,
            );
        }
    }

    /** Holed curved host: cylinder wall carrying an inscribed window. */
    function buildHoledCylinder(): { mesh: HalfEdgeMesh; sideFace: Face } {
        const radius = 5;
        const { mesh, sideFace } = buildCylinder(radius, 8);
        authorCylinderWindow(
            mesh, sideFace, radius, Math.PI / 4, Math.PI / 2, 3, 5,
        );
        return { mesh, sideFace };
    }

    /**
     * The same wall, but with EIGHT windows separated by ~2.3° — under
     * one `u` column at the strip's density, so no ruling is left free
     * to serve as the seam. This is what `closed-band-wall` narrowed to.
     */
    function buildWrappedCylinder(): { mesh: HalfEdgeMesh; sideFace: Face } {
        const radius = 5;
        const { mesh, sideFace } = buildCylinder(radius, 8);
        const step = (2 * Math.PI) / 8;
        for (let i = 0; i < 8; i++) {
            authorCylinderWindow(
                mesh, sideFace, radius,
                i * step + 0.02, (i + 1) * step - 0.02, 3, 5,
            );
        }
        return { mesh, sideFace };
    }

    it('NARROWED: a holed CLOSED band (monogon wall) now TRIMS — the seam rotates off the hole', () => {
        // This assertion is the inverted form of the one that locked the
        // blanket `closed-band-wall` rejection: it used to demand a
        // thrown `BooleanTessellationRejection`. Deep coverage (hole
        // straddling the seam, two holes, rail point-set equality across
        // the rotation, the Boolean acceptance numbers) lives in
        // `packages/kernel/src/core/bsp/TessellationGateway.closedBand.test.ts`.
        const { mesh, sideFace } = buildHoledCylinder();
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        const band = polys.filter((p) => p.sourceFace?.faceId === sideFace.id);
        expect(band.length).toBeGreaterThan(64);
        // The hole is really excluded, not filled: no band triangle has
        // its centroid inside the window's (θ, z) box.
        for (const p of band) {
            const c = new Vector3()
                .add(p.vertices[0]).add(p.vertices[1]).add(p.vertices[2])
                .divideScalar(3);
            const t = Math.atan2(c.y, c.x);
            const inWindow = t > Math.PI / 4 + 1e-6 && t < Math.PI / 2 - 1e-6
                && c.z > 3 + 1e-6 && c.z < 5 - 1e-6;
            expect(inWindow).toBe(false);
        }
    });

    it('NARROWED 2026-11-28: openings running nearly the whole way round — the seam runs through one of them', () => {
        const { mesh, sideFace } = buildWrappedCylinder();
        expect(validateMesh(mesh)).toEqual([]);
        const polys = tessellateMeshForBsp(mesh, 'A');
        const band = polys.filter((p) => p.sourceFace?.faceId === sideFace.id);
        // The band is the wall less its eight windows (to its chords).
        let area = 0;
        for (const p of band) {
            area += new Vector3().subVectors(p.vertices[1], p.vertices[0])
                .cross(new Vector3().subVectors(p.vertices[2], p.vertices[0])).length() / 2;
        }
        const want = 2 * Math.PI * 5 * 8 - 8 * 5 * (Math.PI / 4 - 0.04) * 2;
        expect(Math.abs(area - want) / want).toBeLessThan(1e-3);
        for (const p of band) {
            const c = new Vector3().add(p.vertices[0]).add(p.vertices[1]).add(p.vertices[2]).divideScalar(3);
            const t = Math.atan2(c.y, c.x);
            const tt = t < 0 ? t + 2 * Math.PI : t;
            const k = Math.floor(tt / (Math.PI / 4));
            const inWindow = tt > k * Math.PI / 4 + 0.02 + 1e-6 && tt < (k + 1) * Math.PI / 4 - 0.02 - 1e-6
                && c.z > 3 + 1e-6 && c.z < 5 - 1e-6;
            expect(inWindow).toBe(false);
        }
    });

    it('CLOSED 2026-11-28: two staggered rows of openings Boolean through the soup, and the re-fit runs the wall\'s seam through openings of both rows', async () => {
        // Every ruling crosses an opening of one row or the other, so no
        // ruling runs clear from rim to rim. The re-fit's seam runs along a
        // ruling through openings of both rows (`RefitSeamThroughOpenings`),
        // and the result's wall comes back as its source kind, the openings
        // it crosses taken into its outer loop. The panes lie on the wall,
        // so the cut takes the box's part of the cylinder: a closed form.
        await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]);
        const R = 5, H = 8;
        const { mesh, wall } = buildMonogonSolid({ radius: R, height: H });
        const add = (u0: number, u1: number, v0: number, v1: number) => addWindowOnWall({ mesh, host: mesh.faces.get(wall.id)! }, { u0, u1, v0, v1 });
        for (let i = 0; i < 8; i++) add(i / 8 + 0.003, (i + 1) / 8 - 0.003, 1 / 8, 3 / 8);
        for (let i = 0; i < 8; i++) add((i + 0.5) / 8 + 0.003, (i + 1.5) / 8 - 0.003, 5 / 8, 7 / 8);
        expect(validateMesh(mesh)).toEqual([]);
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(3, -1, 2), max: new Vector3(7, 1, 6) });
        const report = emptyRefitReport();
        const result = meshDifference(mesh, cutter, { refitCurvedFaces: true, refitReport: report });
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        // The box's part: x from 3 to the wall, |y| ≤ 1, 4 tall.
        const bite = 4 * (Math.sqrt(R * R - 1) + R * R * Math.asin(1 / R) - 6);
        expect(Math.abs(momentSignedVolume(result.mesh) - (Math.PI * R * R * H - bite)) / bite).toBeLessThan(1e-6);
    }, 240_000);

    it('NARROWED: an OPEN holed curved ruled strip now tessellates with the hole excluded', () => {
        // The same authoring gesture on a genuinely curved ruled sheet
        // (non-coplanar corners, `S(u, v) = (10u, 10v, 5uv)`) — the
        // kernel routes the inscribed loop as an inner loop and the
        // gateway now trims it in `(u, v)` instead of rejecting or
        // silently filling it. Deep coverage (area conservation, chord
        // budget, crack-freeness, multiple holes, rail-grazing holes)
        // lives in `packages/kernel/src/core/bsp/TessellationGateway.holedRuled.test.ts`
        // and `packages/kernel/src/core/math/RuledStripTrim.test.ts`.
        const mesh = new HalfEdgeMesh();
        const onPatch = (u: number, v: number) =>
            new Vector3(10 * u, 10 * v, 5 * u * v);
        const c1 = mesh.addVertex(new Vector3(0, 0, 0));
        const c2 = mesh.makeEdgeVertex(c1, new Vector3(10, 0, 0)).vertex;
        const c3 = mesh.makeEdgeVertex(c2, new Vector3(10, 10, 5)).vertex;
        const c4 = mesh.makeEdgeVertex(c3, new Vector3(0, 10, 0)).vertex;
        mesh.makeFaceEdge(c4, c1);
        const face = Array.from(mesh.faces.values())[0];
        expect(face.surface.kind).toBe('ruled');

        const w0 = mesh.addVertex(onPatch(0.4, 0.4));
        const w1 = mesh.makeEdgeVertex(w0, onPatch(0.6, 0.4)).vertex;
        const w2 = mesh.makeEdgeVertex(w1, onPatch(0.6, 0.6)).vertex;
        const w3 = mesh.makeEdgeVertex(w2, onPatch(0.4, 0.6)).vertex;
        mesh.makeFaceEdge(w3, w0);
        expect(face.innerLoops.length).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);

        // No throw, triangles emitted, hole interior excluded.
        const polys = tessellateMeshForBsp(mesh, 'A');
        const strip = polys.filter((p) => p.sourceFace?.faceId === face.id);
        expect(strip.length).toBeGreaterThan(0);
        expect(strip.every((p) => p.sourceFace?.sourceKind === 'ruled')).toBe(true);
        for (const p of strip) {
            const cx = (p.vertices[0].x + p.vertices[1].x + p.vertices[2].x) / 3;
            const cy = (p.vertices[0].y + p.vertices[1].y + p.vertices[2].y) / 3;
            const inHole =
                cx > 4 + 1e-9 && cx < 6 - 1e-9 && cy > 4 + 1e-9 && cy < 6 - 1e-9;
            expect(inHole).toBe(false);
        }
    });

    /** `a − box`, re-fitted, and the volume of the soup's `a − box` plus `a ∩ box`: the volume of `a` whatever the box, if both are right. */
    function partitionVolume(box: { min: Vector3; max: Vector3 }): { diff: HalfEdgeMesh; sum: number } {
        const cut = () => { const m = new HalfEdgeMesh(); addCuboidShell(m, box); return m; };
        const diff = meshDifference(buildWrappedCylinder().mesh, cut(), { refitCurvedFaces: true });
        const soupDiff = meshDifference(buildWrappedCylinder().mesh, cut());
        const common = meshIntersection(buildWrappedCylinder().mesh, cut());
        if (!diff.ok) throw new Error(diff.detail);
        if (!soupDiff.ok) throw new Error(soupDiff.detail);
        if (!common.ok) throw new Error(common.detail);
        return { diff: diff.mesh, sum: momentSignedVolume(soupDiff.mesh) + momentSignedVolume(common.mesh) };
    }

    it('CLOSED 2026-11-28: the wrapped band Booleans through the soup, re-fitted, its wall one face on its surface', () => {
        const boxes = [
            { min: new Vector3(3, -1, 2), max: new Vector3(7, 1, 6) }, // through a window and the wall beside it
            { min: new Vector3(-1, -1, 6), max: new Vector3(1, 1, 9) }, // a skylight that misses the wall
            { min: new Vector3(-7, -0.5, 3.5), max: new Vector3(7, 0.5, 4.5) }, // a bar through two windows
        ];
        const sums: number[] = [];
        for (const box of boxes) {
            const { diff, sum } = partitionVolume(box);
            expect(validateMesh(diff, '+1', { expectClosed: true })).toEqual([]);
            const walls = [...diff.faces.values()].filter((f) => f.surface.kind === 'ruled' && f.innerLoops.length > 0);
            expect(walls.length).toBeGreaterThan(0);
            sums.push(sum);
        }
        // Each box splits the same solid: the two halves always add up.
        for (const v of sums) expect(Math.abs(v - sums[0]) / sums[0]).toBeLessThan(1e-9);
        // Non-destructive on the operand.
        const { mesh, sideFace } = buildWrappedCylinder();
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, boxes[0]);
        expect(meshDifference(mesh, cutter).ok).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.get(sideFace.id)!.innerLoops.length).toBe(8);
    }, 240_000);

    /**
     * The wrapped band as the app draws it: eight windows on the wall of a
     * solid cylinder, each edge a `surface-trim` on the wall and each pane
     * a `host-patch` (`addWindowOnWall`), so every window edge lies on the
     * wall. `buildWrappedCylinder`'s windows are joined by straight chords
     * up to 0.34 off the wall, which no drawing gesture makes.
     */
    function buildDrawnWrappedCylinder(n = 8): HalfEdgeMesh {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 8 });
        const gap = 0.02 / (2 * Math.PI);
        for (let i = 0; i < n; i++) addWindowOnWall({ mesh, host: mesh.faces.get(wall.id)! }, { u0: i / 8 + gap, u1: (i + 1) / 8 - gap, v0: 3 / 8, v1: 5 / 8 });
        expect(validateMesh(mesh)).toEqual([]);
        return mesh;
    }

    // ∫ √(R² − x²) dx = (x √(R² − x²) + R² asin(x / R)) / 2, for R = 5.
    const F = (x: number) => (x * Math.sqrt(25 - x * x) + 25 * Math.asin(x / 5)) / 2;
    it.each([
        // The box [3, 7] × [-1, 1] × [2, 6] takes the part of the disc with x ≥ 3 and |y| ≤ 1, 4 high.
        ['a box through a window and the wall beside it', [3, -1, 2], [7, 1, 6], 4 * (2 * (Math.sqrt(24) - 3) + 2 * (F(5) - F(Math.sqrt(24))))],
    ] as const)('CLOSED 2026-12-22 (drawn windows): the exact engine cuts %s on the wrapped band, its windows drawn as the app draws them', async (_, lo, hi, taken) => {
        await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
        const mesh = buildDrawnWrappedCylinder();
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(...lo), max: new Vector3(...hi) });
        const result = meshDifference(mesh, cutter, { refitCurvedFaces: true, exactFirst: true });
        if (!result.ok) throw new Error(result.detail);
        expect(result.engine?.used).toBe('exact');
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(momentSignedVolume(result.mesh) - (Math.PI * 25 * 8 - taken)) / taken).toBeLessThan(1e-6);
    }, 240_000);

    // CLOSED 2026-12-23 (found the same day with the drawn model): a
    // cutter whose top and bottom lie within the windows' height crosses
    // the panes. Each pane is cut by its own curves, which already run
    // across it; they were carried on round the band as a band's curve
    // stopping at a window's rim is (`BandFeatureCut.wholeTurn`), so a
    // bar's top cut the pane all the way across and its side not at all
    // (`imprint:invalid`, `sew:unbalanced-seam`, or with one window
    // `classify:seams-do-not-divide`).
    it.each([
        // The bar takes the part of the disc with |y| <= 0.5, 1 high.
        ['a bar through two windows and the wall between them', 8, [-7, -0.5, 3.5], [7, 0.5, 4.5], 2 * (F(0.5) - F(-0.5))],
        ['a box into one window and the wall beside it', 8, [3, -1, 3.5], [7, 1, 4.5], 2 * (Math.sqrt(24) - 3) + 2 * (F(5) - F(Math.sqrt(24)))],
        ['a bar off the axis through windows on both sides', 8, [-7, 2, 3.5], [7, 3, 4.5], 2 * (F(3) - F(2))],
        ['a bar through one window and the wall opposite', 1, [-7, -0.5, 3.5], [7, 0.5, 4.5], 2 * (F(0.5) - F(-0.5))],
    ] as const)('CLOSED 2026-12-23 (drawn windows): the exact engine cuts %s, crossing the panes', async (_, n, lo, hi, taken) => {
        await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
        const mesh = buildDrawnWrappedCylinder(n);
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, { min: new Vector3(...lo), max: new Vector3(...hi) });
        const result = meshDifference(mesh, cutter, { refitCurvedFaces: true, exactFirst: true });
        if (!result.ok) throw new Error(result.detail);
        expect(result.engine?.used).toBe('exact');
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(Math.abs(momentSignedVolume(result.mesh) - (Math.PI * 25 * 8 - taken)) / taken).toBeLessThan(1e-6);
    }, 240_000);

    it('BAD INPUT: window edges built as straight chords off the wall — the exact engine refuses, and so does the Boolean', async () => {
        // Hand-built, not drawn: each window edge is a straight line up to
        // 0.34 off the wall it bounds, so the cut on the wall and the cut on
        // the pane end apart and the imprinted cutter keeps a wire.
        await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
        const { mesh: wrappedCyl } = buildWrappedCylinder();
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, {
            min: new Vector3(3, -1, 2),
            max: new Vector3(7, 1, 6),
        });
        const exact = exactBoolean(wrappedCyl, cutter, 'difference');
        expect(exact.kind === 'refused' && `${exact.stage}:${exact.reason}`).toBe('classify:seams-do-not-divide');
        // The soup's answer leaves the wrapped wall faceted, so since
        // 2026-12-18 it is refused (no faceted answer), the mesh unchanged.
        const before = JSON.stringify(wrappedCyl.toJSON());
        const result = meshDifference(wrappedCyl, cutter, { refitCurvedFaces: true, exactFirst: true });
        expect(result.ok ? 'ok' : result.reason).toBe('exact-refused');
        expect(JSON.stringify(wrappedCyl.toJSON())).toBe(before);
    }, 240_000);

    it('NARROWED (ADR-118 slice 4): a cut that misses the wrapped wall goes through the exact engine, which never tessellates the wall', async () => {
        await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
        const { mesh: wrappedCyl, sideFace } = buildWrappedCylinder();
        const skylight = () => {
            const m = new HalfEdgeMesh();
            addCuboidShell(m, { min: new Vector3(-1, -1, 6), max: new Vector3(1, 1, 9) });
            return m;
        };
        const result = meshDifference(wrappedCyl, skylight(), { refitCurvedFaces: true, exactFirst: true });
        if (!result.ok) throw new Error(result.detail);
        expect(result.engine?.used).toBe('exact');
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect([...result.mesh.faces.values()].some((f) => f.surface.kind === 'ruled' && f.innerLoops.length === 8)).toBe(true);
        expect(wrappedCyl.faces.get(sideFace.id)!.innerLoops.length).toBe(8);
    }, 240_000);

    it('NARROWED: the holed CLOSED band now Booleans end to end — a clean genus-1 tunnel', () => {
        const { mesh: holedCyl, sideFace } = buildHoledCylinder();
        const cutter = new HalfEdgeMesh();
        addCuboidShell(cutter, {
            min: new Vector3(-9, 1, 0.5),
            max: new Vector3(9, 3, 1.5),
        });

        const result = meshDifference(holedCyl, cutter);
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(result.mesh);
        expect(C).toBe(1);
        expect(G).toBe(1);
        expect(V - E + F - H).toBe(0);
        // Non-destructive on the operand.
        expect(validateMesh(holedCyl)).toEqual([]);
        expect(holedCyl.faces.get(sideFace.id)!.innerLoops.length).toBe(1);
    });

    it('BOUNDARY: an unholed curved ruled face still tessellates (no rejection without inner loops)', () => {
        // Half-cylinder via half-disk digon extrude — the proven ruled
        // host of `TessellationGateway.test.ts`. (A MONOGON cylinder
        // also works since an earlier change gave every curved facet its own plane
        // normal; before that its degenerate two-vertex corner loop had
        // no Newell normal and the gateway skipped the face outright.
        // The monogon path is covered in
        // `packages/kernel/src/core/bsp/TessellationGateway.closedBand.test.ts`.)
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(-1, 0, 0));
        const v2 = mesh.addVertex(new Vector3(1, 0, 0));
        mesh.makeFaceEdge(v1, v2);
        const arc: ArcCurve = {
            type: 'arc',
            center: new Vector3(0, 0, 0),
            normal: new Vector3(0, 0, 1),
            radius: 1,
            startAngle: Math.PI,
            sweepAngle: -Math.PI,
            refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(v1, v2, arc, false, true);
        let digon: Face | null = null;
        for (const f of mesh.faces.values()) {
            if (mesh.getFaceHalfEdges(f).length === 2) digon = f;
        }
        expect(digon).not.toBeNull();
        mesh.extrudeFace(digon!, 2.0);

        const polys = tessellateMeshForBsp(mesh, 'A');
        expect(polys.length).toBeGreaterThan(0);
        expect(polys.some((p) => p.sourceFace?.sourceKind === 'ruled')).toBe(true);
    });

    it('BOUNDARY: a holed PLANAR face is NOT rejected — earcut excludes the hole interior', () => {
        // Cuboid with an inscribed square window on its (planar) top
        // face: the planar path handles inner loops via earcut hole
        // rings, so the gateway must tessellate it (this is the
        // comparison point for an earlier (u, v) structural close).
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(10, 10, 5),
        });
        let topFace: Face | null = null;
        for (const f of mesh.faces.values()) {
            const verts = mesh.getFaceVertices(f, 'outer');
            if (verts.length === 4 && verts.every((v) => v.position.z === 5)) {
                topFace = f;
            }
        }
        expect(topFace).not.toBeNull();
        const p = [
            new Vector3(4, 4, 5),
            new Vector3(6, 4, 5),
            new Vector3(6, 6, 5),
            new Vector3(4, 6, 5),
        ];
        const v0 = mesh.addVertex(p[0]);
        const v1 = mesh.makeEdgeVertex(v0, p[1]).vertex;
        const v2 = mesh.makeEdgeVertex(v1, p[2]).vertex;
        const v3 = mesh.makeEdgeVertex(v2, p[3]).vertex;
        mesh.makeFaceEdge(v3, v0);
        const topFresh = mesh.faces.get(topFace!.id)!;
        expect(topFresh.innerLoops.length).toBe(1);

        const polys = tessellateMeshForBsp(mesh, 'A');
        expect(polys.length).toBeGreaterThan(0);
        // The hole interior is excluded: no emitted triangle of the
        // HOLED face has its centroid strictly inside the window square
        // (the pane face itself covers the window region, so restrict
        // to the top face's triangles).
        const topTris = polys.filter((t) => t.sourceFace?.faceId === topFresh.id);
        expect(topTris.length).toBeGreaterThan(0);
        for (const t of topTris) {
            const cx = (t.vertices[0].x + t.vertices[1].x + t.vertices[2].x) / 3;
            const cy = (t.vertices[0].y + t.vertices[1].y + t.vertices[2].y) / 3;
            const inside =
                cx > 4 + 1e-9 && cx < 6 - 1e-9 &&
                cy > 4 + 1e-9 && cy < 6 - 1e-9;
            expect(inside).toBe(false);
        }
    });
});