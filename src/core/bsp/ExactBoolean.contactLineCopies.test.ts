/**
 * A push into a curved part (ABC 00066670): the cut's prism has an edge
 * lying on one of the part's flat faces, and the two prism faces beside
 * that edge each give the edge as a contact line on the face. The line
 * leaves the face where the face's rim is an arc, cut there in two pieces
 * that each end one weld band from the crossing.
 *
 * The two copies of the line end at the crossing up to rounding, exactly
 * a band from an arc piece's end. Rounding put one copy's end inside the
 * band and the other's outside: one moved onto the arc's end and the
 * other stayed, the face was cut by both, and the Boolean refused
 * (`imprint:unpartnered`). Line ends at one point now get one answer.
 *
 * At most other welds the line's end fell inside the band of both arc
 * pieces: the vertex at the crossing took both pieces' ends, the arcs
 * still a band short of it (`imprint:invalid`). An arc whose vertex lies
 * on its own circle within the band now runs on to it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { toleranceContext } from '../ToleranceContext';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

// The operands as the push gave them to the Boolean, gzipped and in base64 (1 MB as JSON).
const packed = readFileSync(new URL('./ExactBoolean.contactLineCopies.fixture.b64', import.meta.url), 'utf-8');
const fixture = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, fixture.a);
    meshFromJSON(b, fixture.b);
    return [a, b];
}

describe('a contact line found from both faces beside it', () => {
    it('is cut once: difference, union and intersection are exact and add up', () => {
        const vol: Record<string, number> = {};
        for (const op of ['difference', 'union', 'intersection'] as const) {
            const [a, b] = operands();
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            expect(r.kind === 'refused' ? `${op}: ${r.stage}:${r.reason} ${r.message}` : r.kind).toBe('exact');
            if (r.kind === 'refused') return;
            vol[op] = r.volume;
        }
        const [a, b] = operands();
        const va = computeMassProperties(a).volume ?? NaN, vb = computeMassProperties(b).volume ?? NaN;
        expect(Math.abs(vol.difference + vol.intersection - va) / va).toBeLessThan(1e-6);
        expect(Math.abs(vol.union + vol.intersection - va - vb) / va).toBeLessThan(1e-6);
    }, 300_000);

    it('is cut exactly at welds either side of the operands\' own', () => {
        for (const weld of [1.1e-8, 1.334e-8, 2.4466e-8, 3e-8]) {
            const [a, b] = operands();
            const r = toleranceContext.withLinear(weld, () => exactBoolean(a, b, 'difference'));
            expect(r.kind === 'refused' ? `${weld}: ${r.stage}:${r.reason} ${r.message}` : r.kind).toBe('exact');
        }
    }, 300_000);
});
