/**
 * A Boolean the motion check found refused in one frame and answered in
 * another (fuzz hunt bucket fb9ff3ce53, seed-92 rerun): a bicubic patch
 * crossing a ruled wall in two curves that pass within a tenth of a unit
 * of each other, where the surfaces are nearly tangent.
 *
 * The march's step landed on the other curve, the turn of the tangent
 * there being under its limit: each traced curve jumped to the other
 * branch halfway, no chart could follow it, and the imprint refused
 * (`surface-kind-unsupported`). A step whose chord leans off the tangent
 * by more than the tangent turns is now taken shorter.
 *
 * The volumes are checked against each other: the operand's volume is
 * its difference and intersection, and the two operands' is their union
 * and intersection.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { computeMassProperties } from '../half-edge/MassProperties';
import { imprintCurveOfFaceCurve } from '../half-edge/Imprint';
import { faceFaceCurvesNow } from '../math/FaceFaceIntersection';
import { loadKernel } from '../kernelLoad';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function operands(): [HalfEdgeMesh, HalfEdgeMesh] {
    const d = JSON.parse(readFileSync(new URL('./ExactBoolean.patchBesideRuledWall.fixture.json', import.meta.url), 'utf-8'));
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, d.a);
    meshFromJSON(b, d.b);
    return [a, b];
}

describe('a patch crossing a ruled wall in two curves side by side', () => {
    it('traces each curve without stepping onto the other', () => {
        const [a, b] = operands();
        const faces = new Map([...a.faces, ...b.faces]);
        const patch = a.faces.get('z06muvqi_b33')!, wall = b.faces.get('z06muvqi_b5b')!;
        const r = faceFaceCurvesNow(patch, wall, { faces });
        if (r.kind !== 'intersection') throw new Error(`no intersection: ${r.kind}`);
        expect(r.curves.length).toBe(2);
        for (const c of r.curves) {
            const gaps = Array.from({ length: 256 }, (_, i) => c.point(i / 256).distanceTo(c.point((i + 1) / 256)));
            const mean = gaps.reduce((s, g) => s + g, 0) / gaps.length;
            expect(Math.max(...gaps)).toBeLessThan(4 * mean);
            expect(imprintCurveOfFaceCurve(c, patch, wall, faces)).not.toBeNull();
        }
    }, 60_000);

    it('cuts both operands exactly, and the volumes agree', () => {
        const volume: Partial<Record<'union' | 'intersection' | 'difference', number>> = {};
        for (const op of ['union', 'intersection', 'difference'] as const) {
            const [a, b] = operands();
            const r = withOperandWeld([a, b], () => exactBoolean(a, b, op));
            if (r.kind !== 'exact') throw new Error(`${op} refused at ${r.stage}: ${r.reason} — ${r.message}`);
            expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            volume[op] = computeMassProperties(r.mesh).volume!;
        }
        const [a, b] = operands();
        const va = computeMassProperties(a).volume!, vb = computeMassProperties(b).volume!;
        expect(Math.abs(va - volume.difference! - volume.intersection!) / vb).toBeLessThan(1e-6);
        expect(Math.abs(va + vb - volume.union! - volume.intersection!) / vb).toBeLessThan(1e-6);
    }, 180_000);
});
