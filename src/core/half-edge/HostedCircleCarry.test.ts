/**
 * ADR-107 Q3 (decision 2026-10-15) — a transform that changes a wall
 * with circles drawn on it keeps each circle's center in `(u, v)` and its
 * on-surface radius on the new wall (`HostedCircleCarry`); under a
 * similarity of the whole wall each circle is the image (radius and bump
 * height times the factor).
 *
 * Three frames (`EllipticDecal.testutil`): a cylinder at the origin, a
 * frustum skew-rotated off origin, a cylinder at building scale tilted off
 * origin. Each is a right solid stretched across its axis by the frame's
 * stretch, AFTER the circles are drawn on it. Measures read the 3D surface
 * (`TorsalDecal.testutil`), not the development.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { tessellateHalfEdge } from './EdgeTessellation';
import { loadHostPatchImpl } from './HostPatchCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import type { IntrinsicCircleTrim } from './EdgeCurve';
import { carryProbe } from './CarryTransform';
import { areaInsideRing, offSurface } from './TorsalDecal.testutil';
import { ELLIPTIC_FRAMES, rightSolid, stretchAbout, stretchDirection, transformWhole, type EllipticFrame } from './EllipticDecal.testutil';

vi.setConfig({ testTimeout: 120_000 });

beforeAll(async () => {
    await loadHostPatchImpl();
});

const MEASURE_DEV = 1e-5;

function ring(mesh: HalfEdgeMesh, face: Face): Vector3[] {
    return tessellateHalfEdge(face.outerLoop!, MEASURE_DEV, mesh).slice(0, -1);
}

const stretchOf = (f: EllipticFrame): Matrix4 => stretchAbout(f.center, stretchDirection(f), f.k);

describe.each(ELLIPTIC_FRAMES.map((f) => [f.name, f] as const))('ADR-107 Q3 — circles on a wall that is stretched: %s', (_n, f) => {
    const scale = Math.max(f.R, f.H);

    it('a decal and a raised circle beside it: both keep center, radius and height on the stretched wall', () => {
        const { mesh, wall } = rightSolid(f);
        const flat = imprintDevelopedCircle(mesh, wall, [0.3, 0.5], f.r);
        const raised = imprintDevelopedCircle(mesh, wall, [0.75, 0.5], f.r);
        const d = 0.2 * f.r;
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(raised.disc, d, out);
        const cap = out.topFace!;
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

        const probe = carryProbe(mesh, new Set(mesh.vertices.keys()), stretchOf(f));
        expect(probe.stretched).toBe(0);
        expect(transformWhole(mesh, stretchOf(f)).stretched).toBe(0);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

        for (const t of [flat.trim, raised.trim] as IntrinsicCircleTrim[]) {
            expect(t.uvCurve.radius).toBe(f.r);
        }
        expect(flat.trim.uvCurve.center).toEqual([0.3, 0.5]);
        // The flat circle: on the wall, πr² inside.
        const ringFlat = ring(mesh, flat.disc);
        for (const p of ringFlat) expect(offSurface(wall, p)).toBeLessThan(1e-9 * scale);
        const want = Math.PI * f.r * f.r;
        expect(Math.abs(areaInsideRing(wall, ringFlat) - want) / want).toBeLessThan(2e-4);
        // The raised cap: its rim is d off the stretched wall.
        expect(cap.surface).toMatchObject({ kind: 'host-patch', offset: d });
        for (const p of ring(mesh, cap)) expect(Math.abs(offSurface(wall, p) - d)).toBeLessThan(1e-6 * scale);
    });

    it('a circle drawn inside a circle (a nested decal) stays inside it', () => {
        const { mesh, wall } = rightSolid(f);
        const outer = imprintDevelopedCircle(mesh, wall, [0.3, 0.5], f.r);
        const inner = imprintDevelopedCircle(mesh, outer.disc, [0.3, 0.5], f.r / 3);
        transformWhole(mesh, stretchOf(f));
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(inner.trim.uvCurve).toMatchObject({ center: [0.3, 0.5], radius: f.r / 3 });
        for (const p of ring(mesh, inner.disc)) expect(offSurface(wall, p)).toBeLessThan(1e-9 * scale);
    });

    it('an even scale of the whole wall gives the image: radius and height times the factor', () => {
        const { mesh, wall } = rightSolid(f);
        const decal = imprintDevelopedCircle(mesh, wall, [0.3, 0.5], f.r);
        const d = 0.2 * f.r;
        const out: { topFace?: Face } = {};
        mesh.extrudeFace(decal.disc, d, out);
        const M = new Matrix4().makeTranslation(f.center.x, f.center.y, f.center.z)
            .multiply(new Matrix4().makeScale(1.5, 1.5, 1.5))
            .multiply(new Matrix4().makeTranslation(-f.center.x, -f.center.y, -f.center.z));
        expect(transformWhole(mesh, M).stretched).toBe(0);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(decal.trim.uvCurve.radius).toBeCloseTo(1.5 * f.r, 12);
        expect(out.topFace!.surface).toMatchObject({ kind: 'host-patch' });
        expect((out.topFace!.surface as { offset: number }).offset).toBeCloseTo(1.5 * d, 12);
    });

    it('two circles a squash would push into each other are refused; nothing changes', () => {
        const { mesh, wall } = rightSolid(f);
        // One above the other up the wall.
        imprintDevelopedCircle(mesh, wall, [0.3, 0.3], f.r);
        imprintDevelopedCircle(mesh, wall, [0.3, 0.7], f.r);
        const before = JSON.stringify(mesh.toJSON());
        // Squashed to half its height: the circles (each kept at radius r)
        // would overlap, or leave the wall.
        const M = stretchAbout(f.center, f.axis, 0.5);
        const report = carryProbe(mesh, new Set(mesh.vertices.keys()), M);
        expect(report.stretched).toBeGreaterThan(0);
        expect(report.refusal).toBeTruthy();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        // The carry agrees, and leaves the circles as they were.
        const trims = () => JSON.stringify([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-trim').map((h) => h.curve));
        const t0 = trims();
        expect(transformWhole(mesh, M).stretched).toBeGreaterThan(0);
        expect(trims()).toBe(t0);
    });
});
