/**
 * Plan 080 P6: ellipse edges (ADR-107) in the arrangement. A flat face
 * holding an ellipse is adopted into its plane's `Arrangement2D` like one
 * holding a circle, so a line drawn across it and its erase go through the
 * arrangement, not the region tracing.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { EllipseCurve } from '../half-edge/EdgeCurve';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { commitEllipse } from '../half-edge/EllipseDraw';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { eraseEdges } from '../controller/EraseController';
import { sketchDrawSegment } from './ArrangementFaceSync';
import { setEngineTally } from './EngineTally';
import {
    canonicalClosed, curveBBox, curvePoint, dartTangent, interiorSamples, projectToCurve, rayCrossingsX, segmentArea2,
    type Ellipse2D,
} from './Curve2D';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

const E: Ellipse2D = { kind: 'ellipse', cx: 0.3, cy: -0.2, ux: 1.5, uy: 0.4, vx: -0.2, vy: 0.7, a0: 0.3, sweep: 2.1 };

describe('Ellipse2D', () => {
    it('measures the segment against its chord as the sampled polygon does', () => {
        const pts = [curvePoint(E, 0), ...interiorSamples({ ...E }), curvePoint(E, 1)];
        const fine: typeof pts = [];
        for (let i = 0; i <= 4000; i++) fine.push(curvePoint(E, i / 4000));
        let s = 0;
        for (let i = 0; i + 1 < fine.length; i++) s += fine[i].x * fine[i + 1].y - fine[i + 1].x * fine[i].y;
        const p0 = fine[0], p1 = fine[fine.length - 1];
        expect(segmentArea2(E)).toBeCloseTo(s - (p0.x * p1.y - p1.x * p0.y), 5);
        expect(pts.length).toBeGreaterThan(4);
    });

    it('leaves each end along the curve, turning as it does', () => {
        const h = 1e-6;
        for (const atStart of [true, false]) {
            const { t, kappa } = dartTangent(E, atStart);
            const a = curvePoint(E, atStart ? 0 : 1), b = curvePoint(E, atStart ? h : 1 - h), c = curvePoint(E, atStart ? 2 * h : 1 - 2 * h);
            const d = { x: b.x - a.x, y: b.y - a.y };
            expect((t.x * d.y - t.y * d.x) / Math.hypot(t.x, t.y) / Math.hypot(d.x, d.y)).toBeCloseTo(0, 5);
            expect(t.x * d.x + t.y * d.y).toBeGreaterThan(0);
            // The turn of the three points, read the same way.
            const turn = (d.x * (c.y - b.y) - d.y * (c.x - b.x)) / Math.hypot(d.x, d.y) ** 3;
            expect(Math.sign(kappa)).toBe(Math.sign(turn));
        }
    });

    it('bounds every point, finds a point\'s parameter and crosses a horizontal ray where the curve does', () => {
        const box = curveBBox(E);
        for (let i = 0; i <= 200; i++) {
            const p = curvePoint(E, i / 200);
            expect(p.x).toBeGreaterThanOrEqual(box.minX - 1e-12);
            expect(p.x).toBeLessThanOrEqual(box.maxX + 1e-12);
            expect(p.y).toBeGreaterThanOrEqual(box.minY - 1e-12);
            expect(p.y).toBeLessThanOrEqual(box.maxY + 1e-12);
        }
        for (const t of [0.1, 0.5, 0.93]) expect(projectToCurve(E, curvePoint(E, t)).t).toBeCloseTo(t, 9);
        const whole: Ellipse2D = { ...E, a0: 0, sweep: 2 * Math.PI };
        const out: number[] = [];
        const p = curvePoint(whole, 0);
        rayCrossingsX(p, p, whole, true, E.cy + 0.1, out);
        expect(out).toHaveLength(2);
        const reversed: Ellipse2D = { ...whole, sweep: -2 * Math.PI };
        const c = canonicalClosed(reversed) as Ellipse2D;
        expect((c.ux * c.vy - c.uy * c.vx) * c.sweep).toBeGreaterThan(0);
    });
});

function topFace(mesh: HalfEdgeMesh): Face {
    for (const f of mesh.faces.values()) if (mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - 1) < 1e-9)) return f;
    throw new Error('no top face');
}

describe('a flat face holding an ellipse goes through the arrangement', () => {
    const events: string[] = [];
    afterEach(() => setEngineTally(null));

    for (const sweep of [2 * Math.PI, -2 * Math.PI]) {
        it(`a line drawn across it and erased (sweep ${sweep > 0 ? '+' : '−'})`, () => {
            const mesh = new HalfEdgeMesh();
            addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 2, 1) });
            const ellipse: EllipseCurve = {
                type: 'ellipse', center: new Vector3(2, 1, 1), axisU: new Vector3(1.2, 0, 0), axisV: new Vector3(0, 0.5, 0),
                startAngle: 0, sweepAngle: sweep,
            };
            commitEllipse(mesh, topFace(mesh), ellipse);
            expect(validateMesh(mesh)).toEqual([]);
            const facesBefore = mesh.faces.size;
            const top = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9));
            const area = top.reduce((s, f) => s + computeFaceSurfaceArea(mesh, f), 0);
            expect(area).toBeCloseTo(8, 6);

            events.length = 0;
            setEngineTally((e) => events.push(e));
            const a = mesh.splitEdge(mesh.getFaceEdges(topFace(mesh)).find((h) => Math.abs(h.vertex.position.x - h.twin!.vertex.position.x) < 1e-9 && h.vertex.position.x === 0)!, new Vector3(0, 1, 1));
            const bEdge = [...mesh.halfEdges.values()].find((h) => h.face && Math.abs(h.vertex.position.x - 4) < 1e-9 && Math.abs(h.twin!.vertex.position.x - 4) < 1e-9 && h.vertex.position.z === 1 && h.twin!.vertex.position.z === 1)!;
            const b = mesh.splitEdge(bEdge, new Vector3(4, 1, 1));
            const chain = sketchDrawSegment(mesh, a, b);
            expect(events).toContain('draw:routed');
            expect(events).not.toContain('draw:legacy');
            expect(validateMesh(mesh)).toEqual([]);
            // The line cuts the top and the ellipse's disc in two each.
            expect(mesh.faces.size).toBe(facesBefore + 2);
            const after = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9));
            expect(after.reduce((s, f) => s + computeFaceSurfaceArea(mesh, f), 0)).toBeCloseTo(8, 6);

            events.length = 0;
            eraseEdges(mesh, new Set(chain.map((h) => h.id)));
            expect(events).toContain('erase:routed');
            expect(events).not.toContain('erase:legacy');
            expect(validateMesh(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(facesBefore);
        });
    }
});
