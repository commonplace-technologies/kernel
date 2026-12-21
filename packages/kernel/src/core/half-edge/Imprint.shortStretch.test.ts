/**
 * A stretch lying wholly inside a face and no longer than the imprint's
 * tolerance is skipped as on the boundary without making a vertex for it:
 * its two ends would be one vertex. Making that vertex and deleting it
 * again cost each such stretch reads of the index cells round it, and a
 * box cut from a finely faceted part (ABC 00067941, 215k vertices) leaves
 * thousands of them, in cells of tens of thousands of items: the case ran
 * past the corpus ceiling of 1800 s.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { FRAMES, handFace } from '../math/CurveSurfaceIntersection.testutil';
import { imprint } from './Imprint';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
const SQUARE = [v3(-3, -3, 0), v3(3, -3, 0), v3(3, 3, 0), v3(-3, 3, 0)];

describe.each(FRAMES)('a stretch inside a face no longer than the tolerance — $name', (f) => {
    it('is skipped without a vertex made and deleted for it', () => {
        const mesh = new HalfEdgeMesh();
        const p = handFace(mesh, SQUARE.map((q) => f.map(q)), () => ({ kind: 'planar' }));
        const before = JSON.stringify(mesh.toJSON());
        const addVertex = vi.spyOn(mesh, 'addVertex');
        const deleteEntities = vi.spyOn(mesh, 'deleteEntities');
        // 1e-12 of the frame's size: well inside any linear tolerance.
        const a = f.map(v3(0.5, 0.25, 0)), b = f.map(v3(0.5 + 1e-12, 0.25, 0));
        const r = imprint(mesh, [{ curve: { type: 'line' }, start: a, end: b }], [p]);
        expect(r.faces[0].edges).toEqual([]);
        expect(r.faces[0].wires).toEqual([]);
        expect(addVertex).not.toHaveBeenCalled();
        expect(deleteEntities).not.toHaveBeenCalled();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a stretch just past the tolerance still lies in the face as a wire', () => {
        const mesh = new HalfEdgeMesh();
        const p = handFace(mesh, SQUARE.map((q) => f.map(q)), () => ({ kind: 'planar' }));
        const a = f.map(v3(0.5, 0.25, 0)), b = f.map(v3(0.5 + 1e-3, 0.25, 0));
        const r = imprint(mesh, [{ curve: { type: 'line' }, start: a, end: b }], [p]);
        expect(r.faces[0].wires).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
