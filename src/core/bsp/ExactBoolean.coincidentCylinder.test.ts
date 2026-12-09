/**
 * Two cylinder walls meant to be one, drawn by three points each: DeepCAD
 * 0046-00463817 joins a tab to a body along a wall on the body's circle,
 * but the tab's short arc (0.136 rad) comes back 1.9e-4 off that circle
 * in center and radius, so the walls are 4.3e-7 apart at the tab's
 * corners. The face × face solver reads them as one surface (within the
 * weld band); the imprint then gave the body's wall the tab's loop, whose
 * vertices are off the body's surface by more than the validator's band,
 * and the exact Union was refused `imprint:invalid`. The BSP engine could
 * not answer either (its reference assembly was open), so the sequence
 * stopped there.
 *
 * `snapCoincidentCylinders` puts the tab's wall on the body's cylinder
 * before the imprint; a plane's section of a cylinder along an arc edge of
 * the flat face (the tab's rim on the body's cap, now on one circle) is
 * read as on the face (`regionArcsAlong`).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { snapCoincidentCylinders } from '../half-edge/CoincidentCylinderSnap';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { faceFaceCurves, loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { TOLERANCES } from '../math/KernelTolerances';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.coincidentCylinder.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

const volumeOf = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;
/** The weld band the imprint reads the walls as one surface within (the legacy headless weld). */
const BAND = 1e-4;

/** The tab's arc wall and the body's wall it lies on. */
function walls(a: HalfEdgeMesh, b: HalfEdgeMesh) {
    const tab = [...b.faces.values()].find((f) => f.surface.kind === 'ruled' && f.surface.railA.curve.type === 'arc')!;
    const body = [...a.faces.values()].filter((f) => f.surface.kind === 'ruled' && f.surface.railA.curve.type === 'arc');
    return { tab, body };
}

/** Distance of `p` from the cylinder of a ruled wall between two arcs. */
function offCylinder(face: ReturnType<typeof walls>['tab'], p: Vector3): number {
    if (face.surface.kind !== 'ruled' || face.surface.railA.curve.type !== 'arc') throw new Error('not an arc wall');
    const c = face.surface.railA.curve;
    const w = p.clone().sub(c.center);
    const n = c.normal.clone().normalize();
    return Math.abs(w.sub(n.multiplyScalar(w.dot(n))).length() - c.radius);
}

describe('a tab joined along a cylinder wall drawn twice by three points', () => {
    it('puts the tab\'s wall on the body\'s cylinder, moving its corners no further than they were off it', () => {
        const a = load(fixture.a), b = load(fixture.b);
        const { tab } = walls(a, b);
        const minor = walls(a, b).body.find((f) => f.surface.kind === 'ruled' && f.surface.railA.curve.type === 'arc'
            && Math.abs(f.surface.railA.curve.sweepAngle) < Math.PI)!;
        const corners = b.getFaceVertices(tab);
        const before = corners.map((v) => v.position.clone());
        const gapBefore = Math.max(...before.map((p) => offCylinder(minor, p)));
        expect(gapBefore).toBeGreaterThan(1e-7);
        expect(snapCoincidentCylinders(a, b, BAND)).toBe(1);
        const scale = (minor.surface.kind === 'ruled' && minor.surface.railA.curve.type === 'arc') ? minor.surface.railA.curve.radius : 1;
        for (const [i, v] of corners.entries()) {
            expect(offCylinder(minor, v.position)).toBeLessThanOrEqual(TOLERANCES.railSurfaceIncidenceRel * scale);
            expect(v.position.distanceTo(before[i])).toBeLessThanOrEqual(gapBefore * (1 + 1e-6));
        }
        // The tab's rims are rebuilt on the body's circle, ending at its corners.
        expect(validateMesh(b, '+1', { expectClosed: true })).toEqual([]);
        // A second pass has nothing left to move.
        expect(snapCoincidentCylinders(a, b, BAND)).toBe(0);
    });

    it('reads the section of the tab\'s wall by the body\'s top cap whole, along the cap\'s arc edge', () => {
        const a = load(fixture.a), b = load(fixture.b);
        snapCoincidentCylinders(a, b, BAND);
        const { tab } = walls(a, b);
        const top = Math.max(...[...a.vertices.values()].map((v) => v.position.z));
        const cap = [...a.faces.values()].find((f) => f.surface.kind === 'planar'
            && a.getFaceVertices(f).every((v) => Math.abs(v.position.z - top) < 1e-9))!;
        const r = faceFaceCurves(cap, tab, { faces: new Map([...a.faces, ...b.faces]) });
        expect(r.kind).toBe('intersection');
        if (r.kind !== 'intersection') return;
        // One stretch, from one corner of the tab's rim to the other (it came back in fragments).
        expect(r.curves).toHaveLength(1);
        const rim = b.getFaceVertices(tab).filter((v) => Math.abs(v.position.z - top) < 1e-9).map((v) => v.position);
        const ends = [r.curves[0].point(0), r.curves[0].point(1)];
        for (const p of rim) expect(Math.min(...ends.map((e) => e.distanceTo(p)))).toBeLessThan(1e-6);
    });

    it('is joined by the exact engine: the two solids\' volume, a valid closed solid', () => {
        const a = load(fixture.a), b = load(fixture.b);
        const expected = volumeOf(a) + volumeOf(b); // they touch along a wall and a cap edge only
        const r = exactBoolean(a, b, 'union');
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason} ${r.message}` : 'exact').toBe('exact');
        if (r.kind !== 'exact') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volumeOf(r.mesh) / expected).toBeCloseTo(1, 9);
    });
});
