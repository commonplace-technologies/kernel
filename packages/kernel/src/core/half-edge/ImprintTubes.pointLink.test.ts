/**
 * `dropPointPieces`: a straight piece no longer than the band whose ends
 * meet the ends of two other straight pieces leading away is kept as a
 * link of the cut. One whose ends are one point to the last bits of their
 * coordinates is no link: laid between two vertices at one point it made
 * an edge of no length, and the flat face it lay in could not be split
 * along it (fuzz hunt fb9ff3ce53, a wedge's wall touching a flat face at
 * a point, threw).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { LINE_CURVE } from './EdgeCurve';
import type { Face } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import { dropPointPieces } from './ImprintTubes';

const piece = (start: Vector3, end: Vector3): ImprintCurve => ({ curve: LINE_CURVE, start, end });
const face = { id: 'f' } as unknown as Face;
const TOL = 6e-6;

/** Two straight cuts, one ending at `p` and one leaving from `q`, and the piece from `p` to `q`. */
function chain(p: Vector3, q: Vector3): { list: ImprintCurve[]; link: ImprintCurve } {
    const link = piece(p, q);
    return { list: [piece(p.clone().add(new Vector3(-1, 0, 0)), p), link, piece(q, q.clone().add(new Vector3(0, 1, 0)))], link };
}

describe('dropPointPieces: a link of a cut', () => {
    const p = new Vector3(13.095707914396227, -7.346116644563942, -7.112383833335917);

    it('keeps a link half a band long', () => {
        const { list, link } = chain(p, p.clone().add(new Vector3(0, 0, TOL / 2)));
        expect(dropPointPieces([new Map([[face, list]])], new Set(), TOL)).toBe(0);
        expect(link.link).toBe(true);
    });

    it('drops a piece whose ends differ only in their last bits', () => {
        const q = new Vector3(p.x, p.y, p.z + 8.881784197001252e-16);
        expect(q.distanceTo(p)).toBeGreaterThan(0);
        const { list, link } = chain(p, q);
        const lists = [new Map([[face, list]])];
        expect(dropPointPieces(lists, new Set(), TOL)).toBe(1);
        expect(link.link).toBeUndefined();
        expect(lists[0].get(face)).not.toContain(link);
    });
});
