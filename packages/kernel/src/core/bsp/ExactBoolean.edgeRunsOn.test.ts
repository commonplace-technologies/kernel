/**
 * A cut that starts inside a curved face and runs on along an edge the face
 * already has (ABC-0007 00075934): the first stretch, shorter than the band
 * a tangency's curve is placed within, was read as the edge alone, and the
 * face stayed whole there (`contactNearSurfaceEdges`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { loadKernel } from '../../kernel/index';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { Vector3 } from '../math/linear';
import { exactBoolean } from './ExactBoolean';

beforeAll(async () => { await loadKernel(); }, 60_000);

const box = (min: Vector3, max: Vector3): HalfEdgeMesh => {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
};
const less = (a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh => {
    const r = exactBoolean(a, b, 'difference');
    if (r.kind !== 'exact') throw new Error(`${r.stage}:${r.reason}`);
    return r.mesh;
};

describe('a cut on along an edge it starts beside', () => {
    // A rod of radius 1 and height 2 with a flat at x = 0.5 up to z = 1: the rod's wall has the flat's sides as edges.
    it.each([1.5e-4, 1e-3, 2e-3, 0.1])('a flat on a rod cut %f higher', (more) => {
        const rod = buildMonogonSolid({ center: new Vector3(0, 0, 0), radius: 1, height: 2, scale: 1 }).mesh;
        const flat = less(rod, box(new Vector3(0.5, -2, -1), new Vector3(3, 2, 1)));
        const higher = less(flat, box(new Vector3(0.5, -2, -1), new Vector3(3, 2, 1 + more)));
        expect(validateMesh(higher, '+1', { expectClosed: true })).toEqual([]);
        const segment = Math.PI / 3 - Math.sqrt(3) / 4;
        expect(computeMassProperties(higher).volume).toBeCloseTo(2 * Math.PI - segment * (1 + more), 8);
    });
});
