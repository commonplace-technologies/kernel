import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { disableEdgeConstructionValidation, enableEdgeConstructionValidation } from '../half-edge/DevEdgeConstructionValidation';
import { replayFuzz3D, type Fuzz3DStep } from '../half-edge/limitations/shared.testutil';

// ADR-080 R3 3D corpus scripts (FUZZ3D_SCRIPTS=500; 63971448 whole, the
// others shrunk) whose last erase takes a line in pieces through the
// legacy erase's coplanar merge. The per-op postcondition used to run
// after each `killEdge`, before the merged face was re-derived from its
// region, and after each piece, where the next piece's erase puts the
// face right: each threw "boundary is not simple" or "innerLoops[0]
// winding is same-direction as outer". It now runs once the set is
// erased (`legacyEraseEdges`), and every script ends valid.
const CASES = [
    {
        seed: 63971448,
        min: [1, 1] as [number, number],
        dims: [4, 5, 1] as [number, number, number],
        steps: [
            { op: 'rect', r: [2, 3, 3, 5] },
            { op: 'punch', rect: 0 },
            { op: 'draw', a: [2, 6, 1], b: [4, 2, 1] },
            { op: 'draw', a: [1, 1, 0], b: [5, 1, 1] },
            { op: 'draw', a: [3, 5, 1], b: [4, 3, 1] },
            { op: 'draw', a: [3, 2, 1], b: [2, 5, 1] },
            { op: 'erase', draw: 4 },
            { op: 'draw', a: [5, 1, 1], b: [1, 1, 0] },
            { op: 'draw', a: [5, 6, 1], b: [2, 5, 1] },
            { op: 'erase', draw: 5 },
            { op: 'erase', draw: 2 },
        ] as Fuzz3DStep[],
    },
    {
        seed: 63971656,
        min: [0, 1] as [number, number],
        dims: [4, 3, 1] as [number, number, number],
        steps: [
            { op: 'draw', a: [3, 2, 1], b: [1, 2, 1] },
            { op: 'rect', r: [1, 2, 3, 3] },
            { op: 'delpane', rect: 1 },
            { op: 'draw', a: [1, 2, 1], b: [4, 1, 1] },
            { op: 'draw', a: [3, 2, 1], b: [0, 1, 1] },
            { op: 'erase', draw: 0 },
            { op: 'erase', draw: 3 },
        ] as Fuzz3DStep[],
    },
    {
        seed: 63971693,
        min: [0, 0] as [number, number],
        dims: [4, 4, 1] as [number, number, number],
        steps: [
            { op: 'rect', r: [1, 2, 3, 3] },
            { op: 'draw', a: [4, 0, 0], b: [0, 0, 1] },
            { op: 'delpane', rect: 0 },
            { op: 'draw', a: [1, 3, 1], b: [4, 4, 1] },
            { op: 'draw', a: [1, 1, 1], b: [4, 0, 1] },
            { op: 'draw', a: [1, 3, 1], b: [2, 3, 1] },
            { op: 'draw', a: [1, 1, 1], b: [1, 3, 1] },
            { op: 'draw', a: [1, 2, 1], b: [1, 1, 1] },
            { op: 'erase', draw: 4 },
            { op: 'erase', draw: 6 },
            { op: 'draw', a: [3, 3, 1], b: [2, 1, 1] },
        ] as Fuzz3DStep[],
    },
    {
        seed: 63971818,
        min: [0, 0] as [number, number],
        dims: [3, 5, 1] as [number, number, number],
        steps: [
            { op: 'rect', r: [1, 1, 2, 4] },
            { op: 'punch', rect: 0 },
            { op: 'draw', a: [0, 5, 1], b: [1, 2, 1] },
            { op: 'draw', a: [1, 5, 1], b: [1, 1, 1] },
            { op: 'draw', a: [2, 1, 1], b: [1, 2, 1] },
            { op: 'draw', a: [2, 3, 1], b: [2, 2, 1] },
            { op: 'erase', draw: 2 },
            { op: 'erase', draw: 5 },
            { op: 'erase', draw: 4 },
        ] as Fuzz3DStep[],
    },
];

describe('legacy erase: the per-op postcondition runs once the set is erased (3D corpus)', () => {
    beforeAll(async () => {
        await loadKernel();
    }, 30_000);
    afterEach(() => disableEdgeConstructionValidation());

    for (const c of CASES) {
        it(`seed ${c.seed} replays valid with the per-op validator armed`, () => {
            enableEdgeConstructionValidation();
            const m = replayFuzz3D(c.min, c.dims, c.steps);
            disableEdgeConstructionValidation();
            expect(validateMesh(m)).toEqual([]);
        });
    }
});
