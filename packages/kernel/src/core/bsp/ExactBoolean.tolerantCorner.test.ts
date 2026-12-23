/**
 * A pocket cut by Offset into a part read with tolerant edges (ABC 0007
 * 00070288, the first face pushed in). A corner of the part's rim is held
 * to 9.8e-6 and lies 4.97e-6 past the true crossing of the rim with the
 * cutter's wall. The cutter copied the corner where it lies and then found
 * the crossing, so it cut the seam in two (a short line, then the rest)
 * where the part has one edge; a face bounded by both doubled back on
 * itself. The corner now moves onto the crossing, within its own band, and
 * the stub goes (`snapTolerantCorners`). The cut face is flat although
 * re-fit between two rails, so the part's tolerant rim edge may border it
 * (`mayBorderTolerantEdge`).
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

beforeAll(async () => {
    await loadKernel();
}, 120_000);

// The operands, gzipped and in base64 (1.3 MB as JSON).
const packed = readFileSync(new URL('./ExactBoolean.tolerantCorner.fixture.b64', import.meta.url), 'utf-8');
const fixture = JSON.parse(gunzipSync(Buffer.from(packed, 'base64')).toString('utf-8'));

describe('a cut through a tolerant corner that lies past the crossing', () => {
    it('is exact, and removes material from the part', () => {
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        meshFromJSON(a, fixture.a);
        meshFromJSON(b, fixture.b);
        const before = computeMassProperties(a).volume ?? NaN;
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, fixture.op));
        expect(r.kind === 'exact' ? 'exact' : `${r.stage} ${r.reason}`).toBe('exact');
        if (r.kind === 'exact') {
            expect(r.volume).toBeGreaterThan(0);
            expect(r.volume).toBeLessThan(before);
        }
    }, 120_000);
});
