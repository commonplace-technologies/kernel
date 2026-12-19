/**
 * Two half rings on one axis, cut off by one plane, one wider than the
 * other and overlapping it (DeepCAD 0047-00473397, the union of a push).
 * The outer half ring's flat caps have all their corners on the cut line,
 * their arcs ending there, so the corners span no plane. The imprint
 * projected the narrow ring's rim arc onto the plane of those corners,
 * whose Newell vector was rounding noise, read it as outside the cap and
 * left it lonely (`imprint:unpartnered`), and the BSP engine answered.
 *
 * The fixture is the exact Boolean as the corpus run asked it, by
 * `meshToJSON`: `op`, A and B.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.halfRingCap.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

/** The area of a disc of radius `r` beyond a chord `h` from its center. */
const segment = (r: number, h: number): number => r * r * Math.acos(h / r) - h * Math.sqrt(r * r - h * h);

describe('a half ring whose cap corners all lie on its cut line (DeepCAD 0047-00473397)', () => {
    it('the union of two overlapping half rings is exact', () => {
        const [a, b] = operands();
        const va = computeMassProperties(a).volume!, vb = computeMassProperties(b).volume!;
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
        if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const mp = computeMassProperties(r.mesh);
        // The overlap: between B's inner radius and A's outer one, beyond
        // the cut line 0.0254 − 0.02520686 from the common axis, 0.0127 deep.
        const h = 0.0254 - 0.02520686;
        const overlap = (segment(0.0254, h) - segment(0.024892, h)) * 0.0127;
        expect(Math.abs(mp.volume! - (va + vb - overlap))).toBeLessThan(1e-12);
        expect(mp.shells.length).toBe(1);
    }, 120_000);
});
