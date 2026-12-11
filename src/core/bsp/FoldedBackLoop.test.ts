/**
 * `foldedBackLoop`: a flat face whose loop runs back along itself (two
 * pieces joined by a bridge of no width) is found; a face with a narrow
 * neck, and a plain box, are not. Fuzz hunt bucket d51db0e2ea (issue 125):
 * the BSP re-fit closed a strip of a box top a chord's sag wide to that.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { foldedBackLoop } from './FoldedBackLoop';

/** Two strips, y in [0, 0.5] and [1, 1.5], joined along x = 2.5 from y = 0.5 to 1 by no width at all (`gap` 0), or by a strip `gap` wide. */
function twoStrips(gap: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const x = 2.5 - gap;
    addPolygonPrismShell(mesh, [
        new Vector3(0.5, 0, 0), new Vector3(2.5, 0, 0), new Vector3(2.5, 1.5, 0), new Vector3(0.5, 1.5, 0),
        new Vector3(0.5, 1, 0), new Vector3(x, 1, 0), new Vector3(x, 0.5, 0), new Vector3(0.5, 0.5, 0),
    ], 1);
    return mesh;
}

describe('foldedBackLoop', () => {
    it('finds a face whose loop runs back along its own side', () => {
        expect(foldedBackLoop(twoStrips(0), 1e-9)).toMatch(/runs back along/);
    });

    it('passes the same outline with a neck a hundred bands wide', () => {
        expect(foldedBackLoop(twoStrips(1e-7), 1e-9)).toBeNull();
    });

    it('passes a plain box', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(3, 2, 1) });
        expect(foldedBackLoop(box, 1e-9)).toBeNull();
    });
});
