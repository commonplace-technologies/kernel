// Regression for docs/limitations/retired/a-wall-that-hosts-a-circle-drawn-on-it-cannot-be-scaled-unevenly-in-th.md
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../../math/linear';
import { validateMesh } from '../MeshValidator';
import { hasRails } from '../FaceSurface';
import { tessellateHalfEdge } from '../EdgeTessellation';
import { carryGeometryWithVertices, carryWouldStretch } from '../CarryTransform';
import { type DevelopedArcTrim } from '../EdgeCurve';
import { projectPointToRuledUV } from '../PointLocation';
import { buildMonogonSolid, attachDecal } from '../DevelopedArcTrim.testutil';
import { developSurfaceTrimHost } from '../DevelopedArcTrim';
import { developPoint } from '../../math/RuledDevelopment';

// ---------------------------------------------------------------------------
// A wall that hosts a circle drawn on it cannot be scaled unevenly in the
// plane of its rims (ADR-107 slice 2, 2026-10-04) — CLOSED 2026-10-15
// ---------------------------------------------------------------------------
// Retired limitation: "A wall that hosts a circle drawn on it cannot be
// scaled unevenly". A developed circle (a decal, an Offset bump's rims) is
// a circle of on-surface radius r in the wall's development; development is
// metric, so the image of a decal under a stretch is not a decal of the
// image (ADR-107 D4). The carry used to leave such a wall's rails as they
// were and count them, and the gizmo's Scale refused. Closed by ADR-107
// slice 6 (an elliptic wall develops by quadrature) and the Q3
// ruling (2026-10-15): the decal keeps its center in (u, v) and its
// on-surface radius on the new wall (`HostedCircleCarry`). What is still
// refused: a scale under which the circle no longer fits on the wall.
describe('regression: a wall that hosts a circle drawn on it cannot be scaled unevenly in the plane of its rims (ADR-107 slice 2) — CLOSED 2026-10-15', () => {
    const FRAMES = [
        { name: 'XY at the origin', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5 },
        {
            name: 'building scale, tilted, off-origin',
            center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(), R: 40,
        },
    ];
    /** A stretch by 2 across the axis, about the base center. */
    const stretchOf = (frame: (typeof FRAMES)[number]): Matrix4 => {
        const a = new Vector3(1, 0, 0).cross(frame.axis).normalize();
        return new Matrix4().makeTranslation(frame.center.x, frame.center.y, frame.center.z)
            .multiply(new Matrix4().set(
                1 + a.x * a.x, a.x * a.y, a.x * a.z, 0,
                a.y * a.x, 1 + a.y * a.y, a.y * a.z, 0,
                a.z * a.x, a.z * a.y, 1 + a.z * a.z, 0,
                0, 0, 0, 1,
            ))
            .multiply(new Matrix4().makeTranslation(-frame.center.x, -frame.center.y, -frame.center.z));
    };
    for (const frame of FRAMES) {
        it(`SHOULD carry a decal-bearing cylinder to an elliptic one (${frame.name})`, () => {
            const { mesh, wall } = buildMonogonSolid({ center: frame.center, axis: frame.axis, radius: frame.R, height: frame.R });
            attachDecal(mesh, wall, { center: [0.3, 0.5], radius: frame.R / 4 });
            expect(carryWouldStretch(mesh, new Set([...mesh.vertices.keys()]), stretchOf(frame))).toBe(0);
        });

        it(`the decal keeps its center in (u, v) and its on-surface radius on the elliptic wall (${frame.name})`, () => {
            const { mesh, wall } = buildMonogonSolid({ center: frame.center, axis: frame.axis, radius: frame.R, height: frame.R });
            const r = frame.R / 4;
            const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: r });
            const M = stretchOf(frame);
            for (const v of mesh.vertices.values()) v.position.applyMatrix4(M);
            const report = carryGeometryWithVertices(mesh, new Set([...mesh.vertices.keys()]), M);
            expect(report.stretched).toBe(0);
            if (!hasRails(wall.surface)) throw new Error('rails');
            expect([wall.surface.railA.curve.type, wall.surface.railB.curve.type]).toEqual(['ellipse', 'ellipse']);
            const trim = d.discEdge.curve as DevelopedArcTrim;
            expect(trim.uvCurve.center).toEqual([0.3, 0.5]);
            expect(trim.uvCurve.radius).toBe(r);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            // The vertex is on the ring, which is on the new wall.
            const hd = developSurfaceTrimHost(wall);
            if (!hd.ok) throw new Error(hd.detail);
            expect(hd.development.class).toBe('torsal');
            const scale = frame.R;
            const c = developPoint(hd.development, 0.3, 0.5);
            const ring = tessellateHalfEdge(d.discEdge, 1e-4 * scale, mesh);
            expect(ring[0].distanceTo(d.vertex.position)).toBeLessThan(1e-9 * scale);
            for (const p of ring) {
                const uv = projectPointToRuledUV(p, wall);
                expect(uv && Math.sqrt(uv.distSq)).toBeLessThan(1e-9 * scale);
                const q = developPoint(hd.development, uv!.u + Math.round(0.3 - uv!.u), uv!.v);
                expect(Math.abs(Math.hypot(q.x - c.x, q.y - c.y) - r)).toBeLessThan(1e-6 * scale);
            }
        });
    }

    it('still refused: a scale under which the circle no longer fits on the wall; counted, mesh untouched', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 5 });
        attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1 });
        const moved = new Set([...mesh.vertices.keys()]);
        // Squashed along the axis: a wall 1 high cannot hold a circle 2 across.
        const M = new Matrix4().makeScale(1.5, 1, 0.2);
        const before = JSON.stringify(mesh.toJSON());
        // The circle, and the wall's two rails the stretch would have made ellipses.
        expect(carryWouldStretch(mesh, moved, M)).toBe(3);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(M);
        const report = carryGeometryWithVertices(mesh, moved, M);
        expect(report.stretched).toBeGreaterThan(0);
        expect(report.refusal).toMatch(/outside|face|edge|fit|exit/i);
    });

    it('control: an even scale keeps the decal as the image (radius times the factor); the wall without its decal stretches', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 5, height: 5 });
        const all = new Set([...mesh.vertices.keys()]);
        expect(carryWouldStretch(mesh, all, new Matrix4().makeScale(2, 1, 1))).toBe(0);
        const d = attachDecal(mesh, wall, { center: [0.3, 0.5], radius: 1 });
        const M = new Matrix4().makeScale(2, 2, 2);
        expect(carryWouldStretch(mesh, new Set([...mesh.vertices.keys()]), M)).toBe(0);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(M);
        carryGeometryWithVertices(mesh, new Set([...mesh.vertices.keys()]), M);
        expect((d.discEdge.curve as DevelopedArcTrim).uvCurve.radius).toBe(2);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});