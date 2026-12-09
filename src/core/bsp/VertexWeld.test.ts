/**
 * ADR-036 — the Boolean assembly's vertex weld (`VertexWeld.ts`).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { createVertexWeld } from './VertexWeld';
import { createReferenceVertexWeld } from './VertexWeld.reference.testutil';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { cylinder, placed, sphere } from '../half-edge/RevolvedSolids.testutil';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree } from './BspTree';
import { recombine } from './Recombine';

const EPS = 1e-6;

describe('createVertexWeld', () => {
    it('gives one index to two copies in the same grid cell, and keeps the first position', () => {
        const weld = createVertexWeld(EPS);
        const a = weld.indexOf(new Vector3(1, 2, 3));
        const b = weld.indexOf(new Vector3(1 + 0.3 * EPS, 2 - 0.2 * EPS, 3));
        expect(b).toBe(a);
        expect(weld.positions).toEqual([1, 2, 3]);
    });

    it('joins two copies a cell boundary runs between', () => {
        // The grid rounds to the nearest multiple of EPS, so 0.5·EPS is a
        // boundary: a bare grid hash puts these in different cells, 4e-8 apart.
        const weld = createVertexWeld(EPS);
        const a = weld.indexOf(new Vector3(0.48 * EPS, 0, 0));
        const b = weld.indexOf(new Vector3(0.52 * EPS, 0, 0));
        expect(Math.round(0.48)).not.toBe(Math.round(0.52));
        expect(b).toBe(a);
        expect(weld.positions).toHaveLength(3);
    });

    it('joins across a boundary on every axis at once, and across zero', () => {
        const weld = createVertexWeld(EPS);
        const a = weld.indexOf(new Vector3(0.49 * EPS, 2.49 * EPS, -0.49 * EPS));
        expect(weld.indexOf(new Vector3(0.51 * EPS, 2.51 * EPS, -0.51 * EPS))).toBe(a);
        const zero = weld.indexOf(new Vector3(7, -0.2 * EPS, 7));
        expect(weld.indexOf(new Vector3(7, 0.2 * EPS, 7))).toBe(zero);
    });

    it('keeps apart two vertices in neighboring cells more than the tolerance apart', () => {
        const weld = createVertexWeld(EPS);
        const a = weld.indexOf(new Vector3(0, 0, 0));
        const b = weld.indexOf(new Vector3(1.2 * EPS, 0, 0));
        expect(b).not.toBe(a);
    });

    it('joins the nearest of several neighbors', () => {
        const weld = createVertexWeld(EPS);
        const left = weld.indexOf(new Vector3(-0.45 * EPS, 0, 0));   // cell 0
        const right = weld.indexOf(new Vector3(1.3 * EPS, 0, 0));    // cell 1
        expect(right).not.toBe(left);
        // 0.55·EPS rounds to cell 1… which holds `right`: the grid rule wins.
        expect(weld.indexOf(new Vector3(0.55 * EPS, 0, 0))).toBe(right);
        // In an empty cell between two occupied ones, the nearer is taken.
        const w2 = createVertexWeld(EPS);
        const lo = w2.indexOf(new Vector3(0.4 * EPS, 0, 0));         // cell 0
        const hi = w2.indexOf(new Vector3(1.6 * EPS, 0, 0));         // cell 2
        expect(w2.indexOf(new Vector3(1.4 * EPS, 0, 0))).toBe(hi);   // cell 1, 0.2 from hi, 1.0 from lo
        expect(w2.indexOf(new Vector3(0.6 * EPS, 0, 0))).toBe(lo);   // cell 1 is still empty
    });

    it('answers the same for a vertex asked about twice, whatever was added in between', () => {
        const weld = createVertexWeld(EPS);
        const p = new Vector3(1.45 * EPS, 0, 0);
        const first = weld.indexOf(p);                               // cell 1, a new vertex
        weld.indexOf(new Vector3(0.9 * EPS, 0, 0));                  // joins it
        weld.indexOf(new Vector3(2.4 * EPS, 0, 0));                  // cell 2, joins it too (0.95 away)
        expect(weld.indexOf(p.clone())).toBe(first);
    });
});

/**
 * The weld keys by number, where it used to key by decimal string. Equal
 * keys are the same either way (a number's shortest round-trip string
 * names it alone; `-0` prints as `0`, and `Map` also takes `-0` for `0`),
 * so it must give every vertex the index the string-keyed weld gave
 * (`VertexWeld.reference.testutil.ts`), in the same order.
 */
describe('createVertexWeld against the string-keyed reference', () => {
    const agree = (points: readonly Vector3[], eps = EPS): void => {
        const weld = createVertexWeld(eps);
        const reference = createReferenceVertexWeld(eps);
        const got = points.map((p) => weld.indexOf(p));
        const want = points.map((p) => reference.indexOf(p));
        expect(got).toEqual(want);
        expect(weld.positions).toEqual(reference.positions);
    };

    it('answers as the reference on clusters straddling cell boundaries, -0, and repeats', () => {
        let seed = 12345;
        const rand = (): number => {
            seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
            return seed / 2 ** 32;
        };
        const points: Vector3[] = [];
        for (let c = 0; c < 400; c++) {
            // Centers on and beside cell boundaries, at small and large offsets.
            const scale = [1, 1e3, 1e-3][c % 3];
            const center = new Vector3(
                (Math.floor(rand() * 20) + 0.5) * EPS * scale,
                (Math.floor(rand() * 20) - 10.5) * EPS,
                (rand() - 0.5) * 7,
            );
            for (let k = 0; k < 6; k++) {
                points.push(center.clone().add(new Vector3(
                    (rand() - 0.5) * 2.5 * EPS,
                    (rand() - 0.5) * 2.5 * EPS,
                    (rand() - 0.5) * 2.5 * EPS,
                )));
            }
            // Asked again, after others were added.
            points.push(points[Math.floor(rand() * points.length)].clone());
        }
        points.push(new Vector3(-0, 0, -0), new Vector3(0, -0, 0), new Vector3(-0.3 * EPS, 0.3 * EPS, -0));
        points.push(new Vector3(-0.5 * EPS, 0.5 * EPS, 1.5 * EPS), new Vector3(0.5 * EPS, -0.5 * EPS, -1.5 * EPS));
        points.push(new Vector3(1e12, -1e12, 3), new Vector3(1e12 + 1e-4, -1e12, 3));
        agree(points);
    });

    it('answers as the reference on a curved Boolean soup, at the weld tolerance and coarser', () => {
        const a = new HalfEdgeMesh();
        addCuboidShell(a, { min: new Vector3(-0.45, -0.4, 0.1), max: new Vector3(0.55, 0.6, 2) });
        const b = placed(cylinder(0.5, 4), { translate: new Vector3(0.07, 0.03, -1) });
        const s = sphere(0.7);
        for (const [x, y] of [[a, b], [a, s]] as const) {
            const pa = tessellateMeshForBsp(x, 'A');
            const pb = tessellateMeshForBsp(y, 'B');
            const soup = recombine(pa, pb, buildBspTree(pa)!, buildBspTree(pb)!, 'difference');
            const points = soup.flatMap((poly) => poly.vertices);
            expect(points.length).toBeGreaterThan(1000);
            agree(points);
            agree(points, 1e-3);
        }
    });
});

describe('createVertexWeld far from the origin', () => {
    /** The next double above `x > 0`. */
    const up = (x: number) => x + 2 ** (Math.floor(Math.log2(x)) - 52);

    // At 1e7 a 1e-9 grid's cell index is 1e16, past 2^53, where doubles
    // are 2 apart: neighboring indices rounded together, and two points
    // one ulp (1.86e-9, two tolerances) apart shared a cell.
    it('keeps apart consecutive doubles at 1e7 whose gap is wider than the tolerance', () => {
        const eps = 1e-9;
        const weld = createVertexWeld(eps);
        let x = 1e7;
        const ids = new Set<number>();
        for (let i = 0; i < 20; i++, x = up(x)) {
            expect(up(x) - x).toBeGreaterThan(eps);
            ids.add(weld.indexOf(new Vector3(x, 4.5e6, 0)));
        }
        expect(ids.size).toBe(20);
    });

    it('still joins copies within the tolerance there, across a cell boundary', () => {
        const eps = 1e-7; // 54 ulps at 1e7
        const weld = createVertexWeld(eps);
        const a = weld.indexOf(new Vector3(1e7, 4.5e6, 0));
        expect(weld.indexOf(new Vector3(1e7 + 0.6 * eps, 4.5e6, 0))).toBe(a);
        expect(weld.indexOf(new Vector3(1e7 - 0.8 * eps, 4.5e6, 0.5 * eps))).toBe(a);
        expect(weld.indexOf(new Vector3(1e7 + 2.5 * eps, 4.5e6, 0))).not.toBe(a);
    });
});
