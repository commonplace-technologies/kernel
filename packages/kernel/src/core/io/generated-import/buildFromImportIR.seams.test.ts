/**
 * `buildDefinitions(ir, { allowOpen: true })` closes a seam whose two sides
 * lie within the linear tolerance of each other (`closeSeams`): a corner
 * written twice a hair apart, or a corner of one side lying on a side of
 * the other (a T-junction). A wider gap is left open.
 */
import { describe, expect, it } from 'vitest';
import { buildDefinitions } from './buildFromImportIR';
import type { ImportFace, ImportIR, Vec3 } from './ImportIR';
import { validateMesh } from '../../half-edge/MeshValidator';

const ir = (faces: ImportFace[]): ImportIR => ({
    irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{ id: 'd', name: 'Part', faces }],
});
const quad = (...p: Vec3[]): ImportFace => ({ outer: p });

/** A unit box, every face wound outward, the top's corner at (1, 1, 1) given as `corner`. */
const box = (corner: Vec3): ImportFace[] => [
    quad([0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]),
    quad([0, 0, 1], [1, 0, 1], corner, [0, 1, 1]),
    quad([0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]),
    quad([1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]),
    quad([1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]),
    quad([0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]),
];

/** A unit box whose front (y = 0) is two faces, split at x = 0.5: their corners there lie on the top's and bottom's sides. */
const splitFront: ImportFace[] = [
    quad([0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]),
    quad([0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]),
    quad([0, 0, 0], [0.5, 0, 0], [0.5, 0, 1], [0, 0, 1]),
    quad([0.5, 0, 0], [1, 0, 0], [1, 0, 1], [0.5, 0, 1]),
    quad([1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]),
    quad([1, 1, 0], [0, 1, 0], [0, 1, 1], [1, 1, 1]),
    quad([0, 1, 0], [0, 0, 0], [0, 0, 1], [0, 1, 1]),
];

const openSides = (b: ReturnType<typeof buildDefinitions>[number]): number => [...b.mesh!.halfEdges.values()].filter((h) => !h.face).length;

describe('buildDefinitions — seams within the linear tolerance', () => {
    it('closes a corner written twice, 3e-7 apart (the box\'s diagonal is 1.7, its linear tolerance 1.7e-6)', () => {
        const [b] = buildDefinitions(ir(box([1, 1, 1 + 3e-7])), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: false });
        expect(b.closedSeams).toBeGreaterThan(0);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
    });

    it('closes a seam with a corner on the other side\'s edge', () => {
        const [b] = buildDefinitions(ir(splitFront), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: false });
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
    });

    it('leaves a gap wider than the tolerance open', () => {
        const [b] = buildDefinitions(ir(box([1, 1, 1 + 1e-3])), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true });
        expect(b.closedSeams).toBeUndefined();
        expect(openSides(b)).toBeGreaterThan(0);
    });

    // An outline that runs out along a line and back over itself (IFC validation brp001
    // fail-rect-colinear-cross-faceouterbound: 0,0 → 3,0 → 2,0 → 2,2 → 0,2) is triangulated with a
    // sliver over another triangle. Its seam closed, the two were one triangle doubled back on itself,
    // and the build threw. That triangle encloses nothing: left out, the face is the 2 × 2 square.
    it('reads a spike that runs back over its own outline as nothing', () => {
        const [b] = buildDefinitions(ir([quad([0, 0, 0], [3, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0])]), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', open: true, builtFaces: 1 });
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
        expect([...b.mesh!.vertices.values()].map((v) => v.position.toArray()).sort()).toEqual([[0, 0, 0], [0, 2, 0], [2, 0, 0], [2, 2, 0]]);
    });

    // The same spike on every face of a 2 × 2 × 1 box, and on the hole in its top (IFC validation tas001
    // fail-polygonalfaceset-w-voids-rect-collinear-cross). The top's triangulation states one triangle both
    // ways round; with the seams closed, that one threw the same way.
    it('builds a box whose faces and a hole in its top each have such a spike', () => {
        const p: Vec3[] = [[0, 0, 0], [3, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0], [0, 0, 1], [3, 0, 1], [2, 0, 1], [2, 2, 1], [0, 2, 1],
            [0.1, 0.1, 1], [0.4, 0.1, 1], [0.3, 0.1, 1], [0.3, 0.3, 1], [0.1, 0.3, 1]];
        const at = (...i: number[]): Vec3[] => i.map((k) => p[k - 1]);
        const [b] = buildDefinitions(ir([
            { outer: at(6, 7, 8, 3, 2, 1) }, { outer: at(8, 9, 4, 3) }, { outer: at(5, 4, 9, 10) }, { outer: at(1, 5, 10, 6) },
            { outer: at(5, 4, 3, 2, 1) }, { outer: at(6, 7, 8, 9, 10), holes: [at(15, 14, 13, 12, 11)] },
        ]), { allowOpen: true });
        expect(b.status).toBe('built');
        expect(validateMesh(b.mesh!, '+1')).toEqual([]);
    });
});
