/**
 * The refusal an undone push states (Thingi10K, 2026-11-21): a push of a
 * face of an open sheet whose result lays a wall on the surface beside it
 * is the typed sheet-wall gap, and a carve that leaves only a sliver with
 * no volume is "too far" (nothing is left behind the face).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { buildDefinitions } from '../io/generated-import/buildFromImportIR';
import type { ImportIR } from '../io/generated-import/ImportIR';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { nothingBehind } from './IslandMoat';
import { invalidResultRefusal } from './OffsetSelfCrossing';

type P = [number, number, number];

/** Four walls and a floor, open at the top. */
function tray(): HalfEdgeMesh {
    const c: P[] = [[0, 0, 0], [3, 0, 0], [3, 3, 0], [0, 3, 0]];
    const up = (p: P): P => [p[0], p[1], 1];
    const ir: ImportIR = {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'd', name: 'Tray', faces: [
            { outer: [c[0], c[3], c[2], c[1]] },
            ...c.map((p, i) => { const q = c[(i + 1) % 4]; return { outer: [p, q, up(q), up(p)] }; }),
        ] }],
    };
    return buildDefinitions(ir, { allowOpen: true })[0].mesh!;
}

function box(min: P, max: P): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

const COINCIDENT = 'Faces a and b: [rule36] coincident in one shell (area 1, centroids 0 apart)';

describe('the refusal of an undone push', () => {
    it('on an open sheet, a result with faces lying on each other is the sheet-wall gap', () => {
        const mesh = tray();
        const floor = [...mesh.faces.values()][0];
        expect(invalidResultRefusal(mesh, floor.id, [COINCIDENT]).code).toBe('offset.sheet-wall-overlap');
        expect(invalidResultRefusal(mesh, floor.id, [COINCIDENT, 'Face x: loop does not close']).code).toBe('offset.invalid-result');
    });

    it('on a clean solid it stays an invalid result', () => {
        const mesh = box([0, 0, 0], [1, 1, 1]);
        const face = [...mesh.faces.values()][0];
        expect(invalidResultRefusal(mesh, face.id, [COINCIDENT]).code).toBe('offset.invalid-result');
    });
});

describe('nothing left behind a face pushed in', () => {
    const top = new Vector3(0, 0, 1);
    const up = new Vector3(0, 0, 1);

    it('a solid below the face is something left', () => {
        expect(nothingBehind(box([0, 0, 0], [10, 10, 1]), top, up)).toBe(false);
    });

    it('a sliver with no volume is nothing left, wherever it lies', () => {
        expect(nothingBehind(box([0, 0, 0.5], [10, 10, 0.5 + 1e-9]), top, up)).toBe(true);
    });
});
