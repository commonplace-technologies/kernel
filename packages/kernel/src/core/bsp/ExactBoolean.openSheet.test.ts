/**
 * The exact Boolean with an open sheet for A (`PrepareExactOptions.openA`):
 * a solid joined to it or cut from it clear of its open edge, as beside a
 * closed solid's faces. Here a 4 × 4 × 4 box with no floor. What is added
 * or taken away is known, and the open edge stays as it was.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeFaceMoments } from '../half-edge/FaceArea';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { deleteFacesAndLeftovers } from '../half-edge/SheetCaps';
import { M_Q } from '../half-edge/SurfaceMoments';
import { loadKernel } from '../kernelLoad';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';

beforeAll(async () => { await loadKernel(); }, 120_000);

type P = readonly [number, number, number];

function box(lo: P, hi: P): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const ring = [[lo[0], lo[1]], [hi[0], lo[1]], [hi[0], hi[1]], [lo[0], hi[1]]].map(([x, y]) => new Vector3(x, y, lo[2]));
    addPolygonPrismShell(mesh, ring, hi[2] - lo[2]);
    return mesh;
}

/** The box with its floor (the face at z = 0) taken away. */
function tent(): HalfEdgeMesh {
    const mesh = box([0, 0, 0], [4, 4, 4]);
    const floor = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z === 0))!;
    deleteFacesAndLeftovers(mesh, new Set([floor.id]));
    return mesh;
}

/** The volume between the faces and the origin: the floor, at z = 0, would add nothing to it. */
const volume = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].reduce((a, f) => a + computeFaceMoments(mesh, f, new Vector3())[M_Q] / 3, 0);
const openEdges = (mesh: HalfEdgeMesh) => [...mesh.halfEdges.values()].filter((h) => !h.face).map((h) => h.vertex.position.toArray().join()).sort();

const run = (tool: HalfEdgeMesh, op: 'union' | 'difference', openA = true) => {
    const sheet = tent();
    return { sheet, r: withOperandWeld([sheet, tool], () => exactBoolean(sheet, tool, op, { openA })) };
};

describe('a solid beside an open sheet', () => {
    it.each([
        ['a bar through one wall', 'union', [3, 1, 1], [6, 2, 2], 64 + 2],
        ['a bar through two walls', 'union', [-1, 1, 1], [6, 2, 2], 64 + 3],
        ['a post on the top', 'union', [1, 1, 3], [2, 2, 5], 64 + 1],
        ['a bar into one wall', 'difference', [3, 1, 1], [6, 2, 2], 64 - 1],
        ['a bar through two walls, cut', 'difference', [-1, 1, 1], [6, 2, 2], 64 - 4],
        ['a bar with an end on a wall', 'union', [4, 1, 1], [6, 2, 2], 64 + 2],
        ['a pocket that ends on the top', 'difference', [1, 1, 3], [2, 2, 4], 64 - 1],
    ] as const)('%s (%s)', (_name, op, lo, hi, expected) => {
        const { sheet, r } = run(box(lo, hi), op);
        if (r.kind === 'refused') throw new Error(`${r.stage}:${r.reason} ${r.message}`);
        expect(validateMesh(r.mesh)).toEqual([]);
        expect(volume(r.mesh)).toBeCloseTo(expected, 9);
        expect(openEdges(r.mesh)).toEqual(openEdges(sheet));
    });

    it.each([
        ['past the open edge', [3, 1, -1], [6, 2, 2]],
        ['down to the open edge', [3, 1, 0], [6, 2, 2]],
    ] as const)('is refused %s, where the sheet has no inside', (_name, lo, hi) => {
        for (const op of ['union', 'difference'] as const) expect(run(box(lo, hi), op).r.kind).toBe('refused');
    });

    it('is refused where the caller does not say that A is open', () => {
        const { r } = run(box([3, 1, 1], [6, 2, 2]), 'union', false);
        expect(r).toMatchObject({ kind: 'refused', stage: 'input', reason: 'not-closed' });
    });
});
