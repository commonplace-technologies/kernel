/**
 * The curvature map's samples (`CurvatureField.ts`): each drawn vertex
 * reads its surface's own K and H, at any size of model.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../half-edge/CuboidBuilder';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { revolveOpenProfile } from '../half-edge/Revolve';
import { exactRevolutionWalls, revolveStations } from '../half-edge/RevolveExact';
import { splitProfileSegments, type ConicCurve, type ProfileSegment } from '../half-edge/RevolvePatch';
import { normalizeArcBasis } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { kernelTessellation } from '../half-edge/KernelTessellation';
import { CURVATURE_STRIDE, faceCurvatureSamples } from './CurvatureField';

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadHostPatchImpl(); });

/** Every sample of the faces `pick` chooses, as `[K, H, kMax]` rows. */
function samples(mesh: HalfEdgeMesh, pick: (f: Face) => boolean): number[][] {
    const frame = kernelTessellation(mesh)!.frame({ curvature: false, faceDebug: false });
    const rows: number[][] = [];
    for (const ft of frame.faces) {
        const face = mesh.faces.get(ft.face.id)!;
        if (!pick(face)) continue;
        const s = faceCurvatureSamples(mesh, face, ft.positions, ft.normals);
        expect(s).not.toBeNull();
        for (let i = 0; i < s!.length; i += CURVATURE_STRIDE) rows.push([s![i], s![i + 1], s![i + 2]]);
    }
    expect(rows.length).toBeGreaterThan(0);
    return rows;
}

function dome(R: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const e = new Vector3(1, 0, 0), d = new Vector3(0, 0, 1);
    const P = (r: number, z: number) => new Vector3().addScaledVector(e, r).addScaledVector(d, z);
    const arc = normalizeArcBasis({
        type: 'arc', center: new Vector3(), normal: e.clone().cross(d), radius: R,
        startAngle: Math.PI / 2, sweepAngle: -Math.PI / 2, refAxis: e.clone(),
    }) as ConicCurve;
    const sp = splitProfileSegments([P(0, R), P(R, 0), P(0, 0)], [arc, null], false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const axis = { origin: new Vector3(), direction: d };
    const st = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, st, 2 * Math.PI);
    const segs: ProfileSegment[] = sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[(k + 1) % sp.points.length], curve }));
    exactRevolutionWalls(mesh, sideFaces, axis, 2 * Math.PI / st, segs);
    return mesh;
}

const isPatch = (f: Face) => f.surface.kind === 'rational-bezier-bicubic-patch';

describe('CurvatureField', () => {
    it.each([2, 0.01, 2000])('a dome of radius %s reads K = 1/R², H = 1/R, bulging outward', (R) => {
        for (const [K, H, kMax] of samples(dome(R), isPatch)) {
            expect(K * R * R).toBeCloseTo(1, 2);
            expect(H * R).toBeCloseTo(1, 2);
            expect(kMax * R).toBeCloseTo(1, 2);
        }
    });

    it('a cylinder wall reads K = 0 and its radius in kMax', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(), 2, new Vector3(0, 0, 1));
        const rim = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 3);
        closeBottomFromNullFaceLoop(mesh, rim);
        for (const [K, H, kMax] of samples(mesh, (f) => f.surface.kind === 'ruled')) {
            expect(Math.abs(K)).toBeLessThan(1e-3);
            expect(Math.abs(H)).toBeCloseTo(0.25, 2);
            expect(kMax).toBeCloseTo(0.5, 2);
        }
    });

    it('a twisted quad reads K < 0; a flat face reads zero', () => {
        const mesh = new HalfEdgeMesh();
        const c = [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 2, 1), new Vector3(0, 2, 0)];
        const v1 = mesh.addVertex(c[0]);
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
        mesh.makeFaceEdge(v4, v1);
        const face = [...mesh.faces.values()][0];
        face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
        for (const [K] of samples(mesh, () => true)) expect(K).toBeLessThan(0);

        const flat = new HalfEdgeMesh();
        flat.makeCircleEdge(new Vector3(), 1, new Vector3(0, 0, 1));
        for (const row of samples(flat, () => true)) expect(row).toEqual([0, 0, 0]);
    });
});
