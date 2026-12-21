// Regression for docs/limitations/retired/a-plane-cut-nearly-tangent-to-a-twisted-wall-bailed-to-facets.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { addCuboidShell } from '../CuboidBuilder';
import { meshDifference } from '../../bsp/MeshBoolean';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import type { TrimmedRailRefitReport } from '../../bsp/TrimmedRailRefit';
import { bakeRigidTransform } from '../../scene/bakeRigidTransform';

// ════════════════════════════════════════════════════════════════════
// ADR-106 Q4 — a plane's cut of a curved wall in a baked Boolean is one
// edge (an ellipse, or a surface-intersection edge on the plane); a cut
// nearly tangent to a twisted wall still bails before it is fitted.
// ════════════════════════════════════════════════════════════════════

describe('regression: ADR-106 Q4 — a plane cut nearly tangent to a twisted wall bailed to facets (found 2026-10-05) — CLOSED 2026-10-05', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });
    const frames = [
        { name: 'axis-aligned', m: new Matrix4() },
        { name: 'tilted, off-origin', m: new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7).setPosition(40, -25, 12) },
    ];
    /** An 8 × 8 × 6 box whose top corner (4, 4, 6) is lifted by 1: a twisted top. */
    const twisted = (m: Matrix4): HalfEdgeMesh => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-4, -4, 0), max: new Vector3(4, 4, 6) });
        for (const v of mesh.vertices.values()) if (v.position.x > 3 && v.position.y > 3 && v.position.z > 5) v.position.z += 1;
        bakeRigidTransform(mesh, m);
        return mesh;
    };
    /** A big box beyond the plane through `p` with normal `n` (both local). */
    const beyond = (m: Matrix4, p: Vector3, n: Vector3): HalfEdgeMesh => {
        const nn = n.clone().normalize();
        const e1 = new Vector3(1, 0, 0).addScaledVector(nn, -nn.x).normalize();
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, -30, -30), max: new Vector3(30, 30, 30) });
        bakeRigidTransform(box, m.clone().multiply(new Matrix4().makeBasis(nn, e1, new Vector3().crossVectors(nn, e1)).setPosition(p)));
        return box;
    };
    const cut = (m: Matrix4, p: Vector3, n: Vector3) => {
        const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
        const r = meshDifference(twisted(m), beyond(m, p, n), { refitCurvedFaces: true, refitReport: report });
        if (!r.ok) throw new Error('Boolean failed');
        const si = [...r.mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-intersection' && h.id < h.twin!.id).length;
        return { mesh: r.mesh, report, si };
    };
    // ~6° off the twisted top where it crosses it: a cut vertex moving in
    // that plane to reach the surface travels too far.
    const NEAR = { p: new Vector3(0, 0, 6.4), n: new Vector3(0.15, 0.1, 1) };
    // Steep across the same top: the control.
    const STEEP = { p: new Vector3(2, 1, 6.5), n: new Vector3(1, 0.5, 0.6) };

    // CLOSED 2026-10-05: the BSP gateway now tessellates a twisted strip by
    // its twist as well as its rails, so a cut vertex left on a facet is
    // within the re-fit's reach (previously `it.fails`, with a "today it
    // is left faceted" half).
    for (const f of frames) {
        it(`${f.name}: the twisted top comes back as one face and the cut as a surface-intersection edge`, () => {
            const { mesh, report, si } = cut(f.m, NEAR.p, NEAR.n);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(report.bailed).toEqual([]);
            expect(si).toBeGreaterThan(0);
        }, 120_000);

        it(`${f.name}: a strongly twisted top (a corner lifted by half its width) comes back curved too`, () => {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(-4, -4, 0), max: new Vector3(4, 4, 6) });
            for (const v of mesh.vertices.values()) if (v.position.x > 3 && v.position.y > 3 && v.position.z > 5) v.position.z += 4;
            bakeRigidTransform(mesh, f.m);
            const report: TrimmedRailRefitReport = { refitted: [], bailed: [], maxSnap: 0, curvedFacetCount: 0, stillFacetedCount: 0 };
            const r = meshDifference(mesh, beyond(f.m, STEEP.p, STEEP.n), { refitCurvedFaces: true, refitReport: report });
            if (!r.ok) throw new Error('Boolean failed');
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(report.bailed).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
        }, 120_000);

        it(`${f.name}: control — a steep plane across the same top is one surface-intersection edge, nothing faceted`, () => {
            const { mesh, report, si } = cut(f.m, STEEP.p, STEEP.n);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(report.stillFacetedCount).toBe(0);
            expect(report.bailed).toEqual([]);
            expect(report.chords).toBeUndefined();
            expect(si).toBe(1);
        }, 120_000);
    }
});