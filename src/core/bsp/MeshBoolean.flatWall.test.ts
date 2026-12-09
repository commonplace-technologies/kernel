/**
 * A BSP union of a notched prism and the prism that fills its notch, both
 * built as plain prisms, is one box in every vertex rotation of either
 * footprint and in both orders (72 runs).
 *
 * The filler's short wall, from `(-0.00039, -0.01784)` to
 * `(-0.00118, -0.01782)`, lies in the notched prism's slanted wall, its
 * second corner rounded off that wall's line: the two planes differ by
 * about 4e-6 rad. The short wall reaches the notched prism's tree as
 * `'on'` (all its corners in the plane band); the long slanted wall, whose
 * far corners leave the filler's plane band, is cut and sorted `'in'` or
 * `'out'` instead. So the short wall's plane group held one side only, its
 * piece was read as residual (front of the plane, so `'out'`) and kept,
 * while the notched wall's matching piece was dropped as `'in'`: an open
 * soup, refused `numerical-failure` in 60 of the 72 runs. A coplanar piece
 * now takes its verdict from the other side's fragment it lies on
 * (`CoplanarResolve.emitUnmatched`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { meshUnion } from './MeshBoolean';

const H = 0.056;
const X0 = -0.04518447, X1 = 0.04281553, Y0 = -0.06101008, Y1 = 0.00298992;
const NOTCHED: ReadonlyArray<readonly [number, number]> = [
    [X0, -0.01701008], [-0.00038549, -0.01783919], [-0.00118447, Y0], [X1, Y0], [X1, Y1], [X0, Y1],
];
const FILLER: ReadonlyArray<readonly [number, number]> = [
    [X0, Y0], [-0.00118447, Y0], [-0.00038549, -0.01783919], [-0.00118447, -0.0178244],
    [-0.00118447, -0.01701008], [X0, -0.01701008],
];

/** The footprint `xy`, starting at its corner `start`, pushed up by `H`. */
function prism(xy: ReadonlyArray<readonly [number, number]>, start: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    const corners = xy.map((_, i) => {
        const [x, y] = xy[(i + start) % xy.length];
        return new Vector3(x, y, 0);
    });
    addPolygonPrismShell(m, corners, H);
    return m;
}

const runs: Array<[string, number, number, boolean]> = [];
for (let n = 0; n < NOTCHED.length; n++) {
    for (let f = 0; f < FILLER.length; f++) {
        runs.push([`notched@${n} ∪ filler@${f}`, n, f, false]);
        runs.push([`filler@${f} ∪ notched@${n}`, n, f, true]);
    }
}

describe('BSP union of a notched prism and the plain prism filling its notch', () => {
    it('covers every rotation of both footprints in both orders', () => {
        expect(runs).toHaveLength(72);
    });

    it.each(runs)('%s is one box', (_, n, f, fillerFirst) => {
        const notched = prism(NOTCHED, n);
        const filler = prism(FILLER, f);
        const r = fillerFirst ? meshUnion(filler, notched) : meshUnion(notched, filler);
        expect(r.ok ? 'ok' : r.reason).toBe('ok');
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(r.mesh).C).toBe(1);
        expect(r.mesh.faces.size).toBe(6);
        const want = (X1 - X0) * (Y1 - Y0) * H;
        expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-9);
    });
});
