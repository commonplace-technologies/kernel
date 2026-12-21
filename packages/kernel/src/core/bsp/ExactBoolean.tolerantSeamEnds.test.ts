/**
 * A pocketed part imported with tolerant edges (ADR-126), united with a
 * prism pushed into its pocket (ABC 00064735). Six of the pocket's flat
 * walls lie on the prism's walls only within the part's own edge
 * tolerance, and one of the part's edges meets a corner of the prism's
 * wall 8.85e-8 off it, past the 7.65e-8 weld.
 *
 * The union depended on the frame the two solids were placed in: the
 * Boolean refused one placement as touching itself, another as seams
 * with no partner, and gave the exact union in a third. Each edge's own
 * tolerance now reaches the tests that decide its seam: the walls it
 * lies on, the corner it ends at, and the flat quad whose corner the
 * sew moved within it. The union is the same in every placement.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Matrix4 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

// The operands, gzipped and in base64 (1.5 MB as JSON).
const packed = readFileSync(new URL('./ExactBoolean.tolerantSeamEnds.fixture.b64', import.meta.url), 'utf-8');
const fixture = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));

function operands(motion?: Matrix4): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, fixture.a);
    meshFromJSON(b, fixture.b);
    if (motion) { bakeRigidTransform(a, motion); bakeRigidTransform(b, motion); }
    return [a, b];
}

/** A turn about the vertical: a placement that refused before (seams with no partner). */
const turned = new Matrix4().makeRotationZ(Math.PI / 6);

describe('a union whose seams lie within an edge tolerance', () => {
    for (const [name, motion] of [['as read', undefined], ['turned 30°', turned]] as const) {
        it(`is exact, the two volumes together (${name})`, () => {
            const [a, b] = operands(motion);
            const expected = (computeMassProperties(a).volume ?? NaN) + (computeMassProperties(b).volume ?? NaN);
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
            expect(r.kind === 'refused' ? `${r.stage}:${r.reason} ${r.message}` : r.kind).toBe('exact');
            if (r.kind === 'refused') return;
            expect(Math.abs(r.volume - expected) / expected).toBeLessThan(1e-6);
        }, 120_000);
    }
});
