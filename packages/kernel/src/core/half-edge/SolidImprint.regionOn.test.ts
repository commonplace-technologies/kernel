/**
 * ADR-309 D1: a piece's "on the other solid?" is asked one way, whether the
 * piece is classified alone or as the sample of a region of pieces: both
 * read the other solid's tolerances (`onWithinTolerance`, `onWithinWeld`).
 * On the tolerant pocketed part of `ExactBoolean.tolerantSeamEnds.test.ts`
 * (ABC 00064735), the pieces' sides are the same in two placements.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { Matrix4 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { loadKernel } from '../kernelLoad';
import { withOperandWeld } from '../bsp/BooleanScale';
import { classifyImprintedPieces, imprintSolids } from './SolidImprint';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

const packed = readFileSync(new URL('../bsp/ExactBoolean.tolerantSeamEnds.fixture.b64', import.meta.url), 'utf-8');
const fixture = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));

function sides(motion?: Matrix4): string {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, fixture.a);
    meshFromJSON(b, fixture.b);
    if (motion) { bakeRigidTransform(a, motion); bakeRigidTransform(b, motion); }
    return withOperandWeld([a, b], () => {
        const r = imprintSolids(a, b);
        if (r.kind !== 'imprinted') throw new Error(`imprint refused: ${r.reason} ${r.message}`);
        const c = classifyImprintedPieces(r);
        if (c.kind !== 'classified') throw new Error(`classify refused: ${c.reason} ${c.message}`);
        const count = (xs: typeof c.a) => ['in', 'out', 'on'].map((s) => `${s}:${xs.filter((x) => x.side === s).length}`).join(' ');
        return `A ${count(c.a)} | B ${count(c.b)}`;
    });
}

describe('pieces are on the other solid by one test', () => {
    it('gives the same sides in two placements', () => {
        const here = sides();
        expect(here).toMatch(/on:[1-9]/);
        expect(sides(new Matrix4().makeRotationZ(Math.PI / 6))).toBe(here);
    }, 240_000);
});
