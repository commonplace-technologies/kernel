/**
 * Plan 102 S1 — an edge the source marks smooth is built soft, so a
 * faceted curve reads as one surface; the ledger says how many.
 */
import { describe, it, expect } from 'vitest';
import type { ImportIR, Vec3 } from './ImportIR';
import { buildDefinitions } from './buildFromImportIR';
import { buildLedger } from './buildLedger';
import { runOracle } from './oracle';

// A tent: two roof faces meeting at a ridge, open below.
const a: Vec3 = [0, 0, 0], b: Vec3 = [0, 10, 0], c: Vec3 = [5, 0, 4], d: Vec3 = [5, 10, 4], e: Vec3 = [10, 0, 0], f: Vec3 = [10, 10, 0];
const tent = (softEdges?: [Vec3, Vec3][]): ImportIR => ({
    irVersion: 1, units: { unit: 'in', basis: 'test' }, format: 'test', instances: [], notLoaded: [],
    definitions: [{ id: 'tent', faces: [{ outer: [a, c, d, b] }, { outer: [c, e, f, d] }], ...(softEdges ? { softEdges } : {}) }],
});

const ridge = (ir: ImportIR) => {
    const [built] = buildDefinitions(ir, { allowOpen: true });
    expect(built.status).toBe('built');
    const mesh = built.mesh!;
    const at = (p: Vec3) => [...mesh.vertices.values()].find((v) => Math.hypot(v.position.x - p[0] * 0.0254, v.position.y - p[1] * 0.0254, v.position.z - p[2] * 0.0254) < 1e-9)!;
    return { built, h: mesh.findHalfEdge(at(c), at(d))! };
};

describe('smooth edges from the source (plan 102 S1)', () => {
    it('builds the marked ridge soft, both halves', () => {
        const { built, h } = ridge(tent([[d, c]]));
        expect(h.isSoft).toBe(true);
        expect(h.twin?.isSoft).toBe(true);
        expect(built.softEdges).toBe(1);
    });

    it('leaves an unmarked ridge hard', () => {
        const { built, h } = ridge(tent());
        expect(h.isSoft).toBeFalsy();
        expect(built.softEdges).toBeUndefined();
    });

    it('refuses soft edges that are not pairs of points', () => {
        const ir = tent([[c, d]]);
        (ir.definitions[0] as { softEdges: unknown }).softEdges = [[c]];
        expect(runOracle(ir).checks.find((k) => k.id === 'schema')?.status).toBe('fail');
    });

    it('ledgers the soft edges as kept', () => {
        const ir = tent([[c, d]]);
        const built = buildDefinitions(ir, { allowOpen: true });
        const ledger = buildLedger(ir, runOracle(ir), built);
        expect(ledger).toContainEqual(expect.objectContaining({ stage: 'build', effect: 'kept', subject: 'smooth edges', count: 1 }));
    });
});
