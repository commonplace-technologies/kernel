// Regression for docs/limitations/live/adr-026-g-a-bsp-boolean-s-curved-walls-come-back-on-their-surface-only.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from 'three';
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
        expect(report.leftFaceted).toBe(0);
        expect(report.curvedFacets).toBeGreaterThan(50);
    });

    it('CLOSED 2026-10-03 (ADR-106 Phase 3): two curved walls that cut each other keep the curve they share', () => {
        const a = cylinder();
        const b = monogonHost('crossing', { radius: 3, height: 16, center: new Vector3(0, -8, 4), axis: new Vector3(0, 1, 0) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 0 };
        const r = meshUnion(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(report.bailed).toEqual([]);
        expect(report.leftFaceted).toBe(0);
        expect([...r.mesh.halfEdges.values()].some((h) => h.curve.type === 'surface-intersection')).toBe(true);
        expect(r.mesh.faces.size).toBeLessThan(12);
    }, 120_000);

    it('CLOSED 2026-11-14: equal cylinders on crossing axes keep both walls curved (the corners go where the walls touch)', () => {
        const a = monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
        const b = monogonHost('crossing', { radius: 5, height: 16, center: new Vector3(0, -8, 0), axis: new Vector3(0, 1, 0) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 0 };
        const r = meshUnion(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        expect(report.bailed).toEqual([]);
        expect(report.leftFaceted).toBe(0);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.mesh.faces.size).toBeLessThan(12);
    }, 120_000);

    it('CLOSED 2026-11-14 through the exact engine: it cuts the equal crossing cylinders on their two plane ellipses, and keeps them curved', async () => {
        await Promise.all([loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadExactBooleanEngine()]);
        const a = monogonHost('upright', { radius: 5, height: 16, center: new Vector3(0, 0, -8) });
        const b = monogonHost('crossing', { radius: 5, height: 16, center: new Vector3(0, -8, 0), axis: new Vector3(0, 1, 0) });
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 0 };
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
        expect(report.leftFaceted).toBe(0);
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
            const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 0 };
            const r = meshIntersection(a.mesh, b.mesh, { refitCurvedFaces: true, refitReport: report });
            if (!r.ok) throw new Error('Boolean failed');
            expect(report.bailed).toEqual([]);
            expect(report.leftFaceted).toBe(0);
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
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 7 };
        const r = meshDifference(box([0, 0, 0], [4, 4, 4]), box([1, 1, -1], [2, 2, 5]), { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        expect([report.refitted, report.bailed, report.curvedFacets, report.leftFaceted]).toEqual([[], [], 0, 0]);
    });
});