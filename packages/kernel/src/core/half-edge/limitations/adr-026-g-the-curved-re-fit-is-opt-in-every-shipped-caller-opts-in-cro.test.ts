// Regression for docs/limitations/retired/adr-026-g-a-bsp-boolean-s-curved-walls-come-back-on-their-surface-only.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { loadExactBooleanEngine, meshDifference, meshIntersection, meshUnion } from '../../bsp/MeshBoolean';
import { momentSignedVolume } from '../ShellVolume';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../../math/FaceIntersection';
import type { TrimmedRailRefitReport } from '../../bsp/TrimmedRailRefit';
import { monogonHost, localBox, refit } from '../../bsp/TrimmedRailRefit.testutil';
import { buildBrepShell, isBrepShellRefusal } from '../BrepShellBuilder';
import { computeSignedVolume } from '../MeshValidator';
import { meshVerbContext } from '../../commands/MeshHistory';
import { intersect, subtract, unite } from '../../verbs/combineVerb';
import { loadKernel } from '../../kernelLoad';

// ---------------------------------------------------------------------------
// ADR-026 §G — the general re-fit of trimmed curved faces after a Boolean
// ---------------------------------------------------------------------------
//
// The limitations list: "ADR-026 §G — a Boolean's curved walls come back on their
// surface only when asked (`refitCurvedFaces`), and only where every cut
// vertex can slide in a plane".
describe('regression: ADR-026 §G — the curved re-fit is opt-in (every shipped caller opts in); crossed curved walls stay faceted, and the report says so', () => {
    beforeAll(async () => {
        await loadDevelopedArcEvaluator();
    });

    const cylinder = () => monogonHost('cylinder', { radius: 5, height: 8 });
    const notch = (host: ReturnType<typeof cylinder>, zMin: number, zMax: number) =>
        localBox(host, new Vector3(-1.5, 3, zMin), new Vector3(1.5, 7, zMax));

    it('default (the gate): without the option the Boolean still returns the faceted band — Solidify, the Bake tools and Intersect pass it', () => {
        const host = cylinder();
        const r = meshDifference(host.mesh, notch(host, 2, 6));
        if (!r.ok) throw new Error('Boolean failed');
        expect(r.mesh.faces.size).toBeGreaterThan(50);
        expect([...r.mesh.faces.values()].some((f) => f.surface.kind === 'trimmed-rail')).toBe(false);
    });

    it('opt-in: a notch in the wall gives the wall back as one ruled face with a hole', () => {
        const host = cylinder();
        const { mesh, report } = refit(host, notch(host, 2, 6));
        expect(report.refitted.map((x) => x.kind)).toEqual(['ruled']);
        expect(mesh.faces.size).toBe(8);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('opt-in: a notch through the rim gives a trimmed-rail face (validator rule 21 passes it)', () => {
        const host = cylinder();
        const { mesh, report } = refit(host, notch(host, 4.8, 10.4));
        expect(report.refitted.map((x) => x.kind)).toEqual(['trimmed-rail']);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // Nothing curved was left faceted: the one number Solidify reads.
        expect(report.stillFacetedCount).toBe(0);
        expect(report.curvedFacetCount).toBeGreaterThan(50);
    });

    it('CLOSED 2026-10-03 (ADR-106 Phase 3): two curved walls that cut each other keep the curve they share', () => {
        const a = cylinder();
        const b = monogonHost('crossing', { radius: 3, height: 16, center: new Vector3(0, -8, 4), axis: new Vector3(0, 1, 0) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshUnion(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect([...r.mesh.halfEdges.values()].some((h) => h.curve.type === 'surface-intersection')).toBe(true);
        expect(r.mesh.faces.size).toBeLessThan(12);
    }, 120_000);

    it('CLOSED 2026-11-14: equal cylinders on crossing axes keep both walls curved (the corners go where the walls touch)', () => {
        const a = monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
        const b = monogonHost('crossing', { radius: 5, height: 16, center: new Vector3(0, -8, 0), axis: new Vector3(0, 1, 0) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshUnion(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        expect(report.bailed).toEqual([]);
        expect(report.stillFacetedCount).toBe(0);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.mesh.faces.size).toBeLessThan(12);
    }, 120_000);

    it('CLOSED 2026-11-14 through the exact engine: it cuts the equal crossing cylinders on their two plane ellipses, and keeps them curved', async () => {
        await Promise.all([loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
        const a = monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
        const b = monogonHost('crossing', { radius: 5, height: 16, center: new Vector3(0, -8, 0), axis: new Vector3(0, 1, 0) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        // The exact path, asked for explicitly: what Solidify and the Bake
        // tools pass with the `exactBooleanFirst` gate on (on by default).
        const r = meshUnion(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report, exactFirst: true });
        if (!r.ok) throw new Error('Boolean failed');
        // The exact engine refused them at the imprint until the
        // equal-cylinder ellipses (`EqualCylinders.ts`); the soup's re-fit
        // also kept them curved.
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.mesh.faces.size).toBeLessThan(12);
        expect(report.stillFacetedCount).toBe(0);
    }, 240_000);

    it('CLOSED 2026-11-28: walls that nearly touch (radii 5 and 4.99, or equal radii 0.01 off axis) re-fit on a finer soup', () => {
        // The soup at the density cap cannot tell the two crossing curves
        // apart across the narrow neck between them, so a cut vertex lands
        // between the branches and the re-fit bailed (cut-vertex-not-on-
        // shared-curve), leaving every wall faceted. The Boolean is now cut
        // again on a soup twice as fine and that result kept.
        const quad = (f: (x: number) => number, a: number, b: number, n = 20000) => {
            let s = 0;
            for (let i = 0; i < n; i++) s += f(a + (b - a) * (i + 0.5) / n);
            return s * (b - a) / n;
        };
        for (const { R2, dx } of [{ R2: 4.99, dx: 0 }, { R2: 5, dx: 0.01 }]) {
            const a = monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
            const b = monogonHost('crossing', { radius: R2, height: 16, center: new Vector3(dx, -8, 0), axis: new Vector3(0, 1, 0) });
            const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
            const r = meshIntersection(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
            if (!r.ok) throw new Error('Boolean failed');
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            // The common volume: over the crossing disc (x, z), the chord of
            // the upright at x, |y| ≤ √(25 − x²).
            const want = quad((x) => 2 * Math.sqrt(Math.max(0, 25 - x * x)) * 2 * Math.sqrt(Math.max(0, R2 * R2 - (x - dx) ** 2)), dx - R2, dx + R2);
            expect(Math.abs(momentSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-4);
        }
    }, 240_000);

    it('a polyhedral Boolean asked for the re-fit reports nothing left faceted', () => {
        const box = (min: [number, number, number], max: [number, number, number]) => {
            const m = new HalfEdgeMesh();
            addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
            return m;
        };
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 7 };
        const r = meshDifference(box([0, 0, 0], [4, 4, 4]), box([1, 1, -1], [2, 2, 5]), { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        expect([report.refitted, report.bailed, report.curvedFacetCount, report.stillFacetedCount]).toEqual([[], [], 0, 0]);
    });

    // ------------------------------------------------------------------
    // Retired 2026-12-06. Every shipped Boolean (the public unite /
    // subtract / intersect verbs, Solidify and the Bake tools) runs the
    // exact engine first (`exactBooleanFirst`, on by default), so the BSP
    // soup and this re-fit run only where the exact engine refuses. Each
    // case the entry listed as "still comes back faceted" comes back from
    // the exact engine with no facet: a wall touching another where they
    // cut (the soup's re-fit fails validation, or the soup fails), and a
    // cone running to its apex (`unsupported-band-topology`).
    // ------------------------------------------------------------------
    it('FIXED 2026-12-06: the soup\'s re-fit is held to the soup\'s volume (a cylinder touching another from inside)', () => {
        // The re-fit passed the validator with the soup's topology and
        // bounded a third of the volume (351.7 of 1055.6): one region on the
        // wrong side of the wall the two cylinders share along a ruling.
        // It is now held to the soup's volume too, and the faceted result
        // goes back, counted, instead.
        const a = monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
        const b = monogonHost('inner', { radius: 2, height: 20, center: new Vector3(3, 0, -10) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshDifference(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        expect(Math.abs(momentSignedVolume(r.mesh) - 336 * Math.PI) / (336 * Math.PI)).toBeLessThan(5e-3);
        expect(report.stillFacetedCount).toBeGreaterThan(0);
        expect(report.bailed.length).toBeGreaterThan(0);
    }, 120_000);

    describe('CLOSED 2026-12-06: through the shipped verbs the listed faceted cases come back exact', () => {
        /** A cone of radius 5 and height 8 on +z, its tip a seamed face. */
        const cone = (): HalfEdgeMesh => {
            const rim = { type: 'arc' as const, center: new Vector3(), normal: new Vector3(0, 0, 1), radius: 5, startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0) };
            for (const flip of [false, true]) {
                const m = new HalfEdgeMesh();
                const r = buildBrepShell(m, {
                    vertices: [new Vector3(5, 0, 0), new Vector3(0, 0, 8)],
                    edges: [{ from: 0, to: 0, curve: rim }, { from: 0, to: 1 }],
                    faces: [
                        { surface: { kind: 'planar' }, tip: true, loops: [[{ edge: 0, reversed: flip }, { edge: 1, reversed: false }, { edge: 1, reversed: true }]] },
                        { surface: { kind: 'planar' }, loops: [[{ edge: 0, reversed: !flip }]] },
                    ],
                });
                if (!isBrepShellRefusal(r) && computeSignedVolume(m) > 0) return m;
            }
            throw new Error('no cone');
        };
        const box = (min: [number, number, number], max: [number, number, number]) => {
            const m = new HalfEdgeMesh();
            addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
            return m;
        };
        const upright = () => monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) }).mesh;
        const crossing = (r: number, x: number) => monogonHost('crossing', { radius: r, height: 20, center: new Vector3(x, -10, 0), axis: new Vector3(0, 1, 0) }).mesh;
        const quad = (f: (x: number) => number, a: number, b: number, n = 20000) => {
            let s = 0;
            for (let i = 0; i < n; i++) s += f(a + (b - a) * (i + 0.5) / n);
            return s * (b - a) / n;
        };
        const coneV = (Math.PI * 25 * 8) / 3;
        const cases: [string, typeof unite, () => HalfEdgeMesh, () => HalfEdgeMesh, number][] = [
            // Inside the upright and touching it along x = 5: the soup's re-fit fails validation (164 facets).
            ['a crossing cylinder touching the wall from inside, subtracted', subtract, upright, () => crossing(3, 2),
                400 * Math.PI - quad((x) => 2 * Math.sqrt(Math.max(0, 25 - x * x)) * 2 * Math.sqrt(Math.max(0, 9 - (x - 2) ** 2)), -1, 5)],
            // Touching the wall from outside at one point: the soup fails (numerical-failure).
            ['a crossing cylinder touching the wall from outside, united', unite, upright, () => crossing(3, 8), 400 * Math.PI + 180 * Math.PI],
            // A parallel cylinder touching the wall from inside along a ruling.
            ['a parallel cylinder touching the wall from inside, subtracted', subtract, upright,
                () => monogonHost('inner', { radius: 2, height: 20, center: new Vector3(3, 0, -10) }).mesh, 400 * Math.PI - 64 * Math.PI],
            // A cone to its apex: the soup's re-fit bails unsupported-band-topology.
            ['a cone with its apex cut off', intersect, cone, () => box([-6, -6, -1], [6, 6, 4]), coneV * (1 - 1 / 8)],
            ['a cone with a box notch in its side', subtract, cone, () => box([1, -1, 2], [6, 1, 5]), NaN],
            ['a cone drilled across by a cylinder', subtract, cone,
                () => monogonHost('drill', { radius: 0.7, height: 12, center: new Vector3(0, -6, 3), axis: new Vector3(0, 1, 0) }).mesh, NaN],
        ];
        it.each(cases)('%s', async (_name, verb, a, b, want) => {
            await loadKernel();
            await Promise.all([loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
            const mesh = a();
            const other = b();
            const faceted = verb === unite ? meshUnion(a(), b()) : verb === subtract ? meshDifference(a(), b()) : meshIntersection(a(), b());
            const result = await verb(meshVerbContext(mesh), { other });
            if (!result.ok) throw new Error(`refused: ${JSON.stringify(result.error)}`);
            expect(result.value).toEqual({ engine: 'exact', faceted: 0 });
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(mesh.faces.size).toBeLessThan(10);
            const v = momentSignedVolume(mesh);
            if (Number.isFinite(want)) expect(Math.abs(v - want) / want).toBeLessThan(1e-4);
            // The faceted soup's volume, where it closes, is the exact one less its chords.
            if (faceted.ok) expect(Math.abs(v - momentSignedVolume(faceted.mesh)) / v).toBeLessThan(5e-3);
        }, 120_000);
    });
});
