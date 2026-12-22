/**
 * A shell's faces that lie on each other in pairs and bound only each
 * other enclose nothing (ABC 00062345's Keel: a flat face and a NURBS face
 * on it, a strip 3e-5 mm wide). Such a pair is left out of the shell, and
 * a part that is nothing else is not built, saying why; before, the shell
 * fell back to facets that folded onto each other and the part was
 * refused by the model checker.
 */
import { describe, expect, it } from 'vitest';
import { buildDefinitions } from './buildFromImportIR';
import { emptyFacePairs } from './emptyFacePairs';
import type { BrepShellSpec } from '../../half-edge/BrepShellBuilder';
import { buildLedger } from './buildLedger';
import { runOracle } from './oracle';
import type { ImportIR, ImportShell, Vec3 } from './ImportIR';
import { validateMesh, computeSignedVolume } from '../../half-edge/MeshValidator';

const P: Vec3[] = [[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0]];
const pillow = { edges: [{ from: 0, to: 1 }, { from: 1, to: 2 }, { from: 2, to: 0 }], faces: [{ loops: [[0, 1, 2]] }, { loops: [[-3, -2, -1]] }] };

/** A tetrahedron on corners `o`…`o + 3` of `T`, edges from `e`: its faces counter-clockwise seen from outside. */
const T: Vec3[] = [[0, 0, 0], [0.01, 0, 0], [0, 0.01, 0], [0, 0, 0.01]];
function tetra(o: number, e: number): Pick<ImportShell, 'edges' | 'faces'> {
    const edges = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]].map(([a, b]) => ({ from: o + a, to: o + b }));
    const fwd = (k: number) => e + k, back = (k: number) => -(e + k) - 1;
    // bottom 0-2-1, sides 0-1-3, 1-2-3, 2-0-3
    const loops = [[back(2), back(1), back(0)], [fwd(0), fwd(4), back(3)], [fwd(1), fwd(5), back(4)], [fwd(2), fwd(3), back(5)]];
    return { edges, faces: loops.map((l) => ({ loops: [l] })) };
}

function ir(shell: ImportShell): ImportIR {
    return {
        irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
        definitions: [{ id: 'd', name: 'Keel', faces: [], shells: [{ ...shell, fallback: [] }] }],
    };
}

describe('buildDefinitions — faces that lie on each other in pairs and enclose nothing', () => {
    it('a shell of nothing else is not built, and the ledger says why', () => {
        const input = ir({ vertices: P, ...pillow });
        const built = buildDefinitions(input, { allowOpen: true });
        expect(built[0]).toMatchObject({ status: 'refused', reason: 'encloses-nothing' });
        const lost = buildLedger(input, runOracle(input), built).find((l) => l.subject === 'parts');
        expect(lost?.detail).toBe('Not built (Keel): their faces lie on each other in pairs and enclose nothing.');
    });

    it('beside a solid, the pair is left out and the solid is built exactly', () => {
        const t = tetra(3, 3);
        const shell: ImportShell = { vertices: [...P.map((p): Vec3 => [p[0], p[1], p[2] + 0.05]), ...T], edges: [...pillow.edges, ...t.edges], faces: [...pillow.faces, ...t.faces] };
        const input = ir(shell);
        const [b] = buildDefinitions(input, { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', shells: 1, emptyFaces: 2 });
        expect(b.facetedShells).toBeUndefined();
        expect(b.mesh!.faces.size).toBe(4);
        expect(computeSignedVolume(b.mesh!)).toBeCloseTo(1e-6 / 6, 12);
        expect(validateMesh(b.mesh!, '+1', { expectClosed: true })).toEqual([]);
        const lost = buildLedger(input, runOracle(input), [b]).find((l) => l.subject === 'faces' && l.effect === 'lost');
        expect(lost).toMatchObject({ count: 2, detail: 'Lay on each other in pairs, each pair enclosing nothing, and were left out.' });
    });

    it('a pair sharing an edge with a third face, or any other error, is not such a pair', () => {
        const use = (edge: number, forward = true) => ({ edge, forward });
        const face = (...l: ReturnType<typeof use>[]) => ({ surface: { kind: 'planar' }, loops: [l] }) as unknown as BrepShellSpec['faces'][number];
        const spec = { vertices: [], edges: [], faces: [face(use(0), use(1), use(2)), face(use(2, false), use(1, false), use(0, false)), face(use(0, false))] } as unknown as BrepShellSpec;
        const coincident = 'Faces a and b: [rule36] coincident in one shell (area 1)';
        expect(emptyFacePairs(spec, ['a', 'b', 'c'], [coincident])).toBeNull();
        const alone = { ...spec, faces: spec.faces.slice(0, 2) };
        expect([...emptyFacePairs(alone, ['a', 'b'], [coincident])!]).toEqual([0, 1]);
        expect(emptyFacePairs(alone, ['a', 'b'], [coincident, 'Face a: some other rule'])).toBeNull();
    });
});
