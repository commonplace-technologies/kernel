/**
 * ADR-309 D1: where the imprint cuts an edge of one solid at a corner of the
 * other, it records that the cut's vertex and the corner are one point, and
 * the sew's coincidence record starts from it. On the tolerant pocketed part
 * of `ExactBoolean.tolerantSeamEnds.test.ts` (ABC 00064735), the same number
 * of cuts is recorded in two placements, each pair within the sew's band,
 * and the union is the same.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Matrix4 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadKernel } from '../kernelLoad';
import { prepareExactBoolean, sewExactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { seamEndBand } from './ExactBooleanSeams';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

const packed = readFileSync(new URL('./ExactBoolean.tolerantSeamEnds.fixture.b64', import.meta.url), 'utf-8');
const fixture = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));

function operands(motion?: Matrix4): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, fixture.a);
    meshFromJSON(b, fixture.b);
    if (motion) { bakeRigidTransform(a, motion); bakeRigidTransform(b, motion); }
    return [a, b];
}

describe('the imprint\'s cuts seed the sew\'s coincidence record', () => {
    const counts: number[] = [];
    for (const [name, motion] of [['as read', undefined], ['turned 30°', new Matrix4().makeRotationZ(Math.PI / 6)]] as const) {
        it(`records each cut as one point (${name})`, () => {
            const [a, b] = operands(motion);
            const out = withOperandWeld([a, b], () => {
                const p = prepareExactBoolean(a, b);
                if ('kind' in p) throw new Error(`refused: ${p.reason} ${p.message}`);
                const cuts = p.cuts ?? [];
                for (const c of cuts) {
                    const va = p.a.vertices.get(c.a)!, vb = p.b.vertices.get(c.b)!;
                    expect(va.position.distanceTo(vb.position)).toBeLessThanOrEqual(seamEndBand(p.tol, va, vb));
                }
                return { n: cuts.length, kind: sewExactBoolean(p, 'union').kind };
            });
            expect(out.n).toBeGreaterThan(0);
            expect(out.kind).toBe('exact');
            counts.push(out.n);
            if (counts.length === 2) expect(counts[1]).toBe(counts[0]);
        }, 120_000);
    }
});
