/**
 * A polygon swept along a polyline that leaves one plane (found by
 * the verb fuzzer): the fixed-up frame rolled the
 * profile between one run and the next, so the faceted walls into the
 * corner twisted (hyperbolic paraboloids). It is now carried by the least
 * turn at each corner and mitered there (`SweepExact.ts`): every wall is a
 * flat quad, the solid's volume is the profile's area times the path's
 * length. A corner too tight for the profile to miter without crossing its
 * walls stays faceted (the verb warns).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { sweepProfileAlongPath } from './Sweep';
import { developabilityCertificate } from '../analysis/DevelopabilityCertificate';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

const H = 0.25;

function sweep(points: Vector3[]): { mesh: HalfEdgeMesh; sideFaces: Face[] } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(-H, -H, 0));
    const v1 = mesh.makeEdgeVertex(v0, new Vector3(H, -H, 0)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, new Vector3(H, H, 0)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, new Vector3(-H, H, 0)).vertex;
    const profile = mesh.makeFaceEdge(v3, v0).face!;
    const wire = new HalfEdgeMesh();
    const verts = points.map((p) => wire.addVertex(p.clone()));
    const path: HalfEdge[] = [];
    for (let i = 0; i + 1 < verts.length; i++) {
        const he = wire.makeFaceEdge(verts[i], verts[i + 1], true);
        path.push(he.vertex === verts[i + 1] ? he : he.twin!);
    }
    const { sideFaces } = sweepProfileAlongPath(mesh, profile, path, { tightPath: 'keep' });
    return { mesh, sideFaces };
}

const length = (pts: Vector3[]) => pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0);

describe('a square swept along a path that leaves one plane', () => {
    it('is mitered: every wall flat, the volume area × length', () => {
        const pts = [new Vector3(0, 0, 1), new Vector3(1, 0, 1), new Vector3(1, 1, 1.5), new Vector3(0, 1.5, 2.5)];
        const { mesh, sideFaces } = sweep(pts);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(sideFaces).toHaveLength(12);
        expect([...mesh.faces.values()].map((f) => developabilityCertificate(mesh, f)).filter((c) => c !== 'constructed')).toEqual([]);
        expect(computeSignedVolume(mesh) / ((2 * H) ** 2 * length(pts)) - 1).toBeCloseTo(0, 9);
    });

    it('round a corner too tight to miter without crossing a wall, stays faceted', () => {
        const pts = [new Vector3(0, 0, 1), new Vector3(-1.5, -1.5, 0.5), new Vector3(-0.5, -0.5, 1), new Vector3(-2, -1, 0.5)];
        const { mesh } = sweep(pts);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        // The faceted walls into the tight corners twist: the verb says so (`sweep.not-developable`).
        expect([...mesh.faces.values()].some((f) => developabilityCertificate(mesh, f) === 'none')).toBe(true);
    });
});
