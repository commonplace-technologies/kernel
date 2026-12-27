/**
 * Rule 8g, its pinched reading (`PinchedLoopLobe.ts`): a flat face's
 * outer loop that visits a corner twice keeps the island it hangs from
 * that corner inside its outline. An island whose far corner lies a hair
 * past an outline corner runs out of the face and back, a lobe wound
 * against the face, and the pairwise crossing test reads no crossing
 * there: the island's edge meets the outline within the band of the
 * outline's corner (fuzz hunt bucket d288001ffe, a round wall's piece
 * carved by a rigid shift and grown back concentric: the face's
 * triangles covered 9.1e-3 of a face of 5.8e-3).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';

/**
 * A 1° revolve with a block on the middle third of its top (`inside`: the
 * block's round end pushed in, a loop pinched at the axis with the block's
 * foot inside the top face), and the same after the end is pushed back
 * out (`lobe`: the foot's corners 1.41e-6 past the top face's outline).
 */
const fixture = JSON.parse(readFileSync(new URL('./MeshValidator.pinchedLobe.fixture.json', import.meta.url), 'utf8'));

function rule8g(which: 'lobe' | 'inside'): string[] {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(fixture[which]);
    return validateMesh(mesh, '+1', { expectClosed: true }).filter((e) => e.includes('runs out past its outline'));
}

describe('validator rule 8g: a pinched loop keeps its island inside its outline', () => {
    it('reports a top face whose island runs a hair past the outline at two corners', () => {
        expect(rule8g('lobe')).toHaveLength(1);
    });

    it('passes the pinched top face whose island lies inside it', () => {
        expect(rule8g('inside')).toEqual([]);
    });
});
