/**
 * A push whose slab a join already took into the solid, the pushed face's id
 * gone with it, is still read for faces that pass through each other
 * (ABC 0007 00072680: a slab standing within microns of the face beside it).
 */
import { beforeAll, expect, it } from 'vitest';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { shellBox } from '../half-edge/PushJoinsSolids';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushThroughItself } from './OffsetThroughItself';

beforeAll(async () => { await loadKernel(); });

function prism(outline: readonly (readonly [number, number])[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addPolygonPrismShell(mesh, outline.map(([x, y]) => new Vector3(x, y, 0)), 2);
    return mesh;
}

const BLOCK = [[0, 0], [4, 0], [4, 4], [0, 4]] as const;

it.each([
    ['refuses the one whose notch runs out through the side below', -1, 'refused'],
    ['lets the one whose notch stops short of it be', 1, 'clear'],
] as const)('%s', (_name, floor, kind) => {
    const start = prism(BLOCK), mesh = prism([[0, 0], [4, 0], [4, 4], [3, 4], [3, floor], [2, floor], [2, 4], [0, 4]]);
    const box = shellBox(start, new Set(start.faces.keys())), startState = start.toJSON();
    const input = { faceId: 'gone', distance: 1, shear: new Vector3(), startState } as unknown as Parameters<typeof pushThroughItself>[1];
    const done = pushThroughItself(mesh, input, 'gone', box, () => null, () => ({ applied: false, executed: false }));
    expect(done.kind).toBe(kind);
    if (done.kind === 'refused') {
        expect(done.code).toBe('meets-wall');
        expect(mesh.faces.size).toBe(6);
    }
});
