/**
 * `cutBandFeatures` reads the faces on a host in one pass over the faces,
 * and no half-edge: each imprint of a finely faceted part (ABC 00067941,
 * thousands of imprints on 83k faces) scanned every half-edge and face for
 * each face it cut, to find no feature on it.
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { cutBandFeatures } from './BandFeatureCut';

describe('cutBandFeatures on faces carrying nothing', () => {
    it('reads the faces once and no half-edge, and cuts nothing', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const faces = [...mesh.faces.values()];
        const halfEdges = vi.spyOn(mesh.halfEdges, 'values');
        const allFaces = vi.spyOn(mesh.faces, 'values');
        const imprint = vi.fn();
        const slice = vi.fn();
        expect(cutBandFeatures(mesh, [], faces, imprint, slice)).toEqual([]);
        expect(halfEdges).not.toHaveBeenCalled();
        expect(allFaces).toHaveBeenCalledTimes(1);
        expect(imprint).not.toHaveBeenCalled();
    });
});

describe('cutBandFeatures on faces that cannot host', () => {
    it('reads nothing of the mesh when no face is on rails', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const faces = [...mesh.faces.values()];
        for (const f of faces) f.surface = { kind: 'planar' };
        const allFaces = vi.spyOn(mesh.faces, 'values');
        expect(cutBandFeatures(mesh, [], faces, vi.fn(), vi.fn())).toEqual([]);
        expect(allFaces).not.toHaveBeenCalled();
    });
});
