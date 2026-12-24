/**
 * A shell one of whose faces the model checker refuses (ABC 0007 00072779:
 * 2 faces of 126): only that face comes in as facets, the rest exact.
 */
import { describe, expect, it } from 'vitest';
import { buildDefinitions } from './buildFromImportIR';
import { buildLedger } from './buildLedger';
import type { ImportFace, ImportIR, ImportShell, Vec3 } from './ImportIR';
import { runOracle } from './oracle';
import { validateMesh } from '../../half-edge/MeshValidator';

const N = 6;
/** A prism on a hexagon, `raised` its top corners' heights over 0.01: a raised corner bends the top, not the upright sides. */
function prism(raised: readonly number[], facets: boolean): ImportShell {
    const ring = (z: (k: number) => number) => Array.from({ length: N }, (_, k): Vec3 => [0.01 * Math.cos((k * Math.PI) / 3), 0.01 * Math.sin((k * Math.PI) / 3), z(k)]);
    const vertices = [...ring(() => 0), ...ring((k) => 0.01 + (raised[k] ?? 0))];
    const at = Array.from({ length: N }, (_, k) => k), next = (k: number) => (k + 1) % N, back = (e: number) => -e - 1;
    const edges = [...at.map((k) => ({ from: k, to: next(k) })), ...at.map((k) => ({ from: N + k, to: N + next(k) })), ...at.map((k) => ({ from: k, to: N + k }))];
    const loops = [[...at].reverse().map(back), at.map((k) => N + k), ...at.map((k) => [k, 2 * N + next(k), back(N + k), back(2 * N + k)])];
    const top = at.slice(1, -1).map((k): ImportFace => ({ outer: [vertices[N], vertices[N + k], vertices[N + k + 1]], shellFace: 1, sampled: true }));
    return { vertices, edges, faces: loops.map((l) => ({ loops: [l] })), fallback: facets ? top : [] };
}
const ir = (shell: ImportShell): ImportIR => ({
    irVersion: 1, units: { unit: 'm', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{ id: 'd', name: 'Prism', faces: [], shells: [shell] }],
});

describe('buildDefinitions, a shell with a face the model checker refuses', () => {
    it('lays that face alone as facets, and keeps the rest exact', () => {
        const input = ir(prism([0, 0.002], true)), [b] = buildDefinitions(input, { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', shells: 1, facetedFaces: 1 });
        expect(b.facetedShells).toBeUndefined();
        expect(b.lostFaces).toBeUndefined();
        // The bottom and six sides from the shell, the top's facets beside them.
        expect(b.mesh!.faces.size).toBeGreaterThanOrEqual(N + 1 + 2);
        expect(validateMesh(b.mesh!, undefined, { expectClosed: false })).toEqual([]);
        expect(buildLedger(input, runOracle(input), [b]).find((l) => l.subject === 'faceted faces')).toMatchObject({
            effect: 'changed', count: 1, detail: 'Were refused by the model checker, and came in as facets instead; the rest of their shells are exact.',
        });
    });

    it('counts it lost where it has no facets', () => {
        const [b] = buildDefinitions(ir(prism([0, 0.002], false)), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', shells: 1, lostFaces: 1, builtFaces: N + 1 });
        expect(b.facetedFaces).toBeUndefined();
    });

    it('leaves a shell with no such face as it was', () => {
        const [b] = buildDefinitions(ir(prism([], true)), { allowOpen: true });
        expect(b).toMatchObject({ status: 'built', shells: 1, open: false, builtFaces: N + 2 });
        expect(b.facetedFaces).toBeUndefined();
    });
});
