/**
 * `shiftedFaceCrossing` reads whether faces a push made run through faces
 * it kept, off their fills; faces that meet are not read against each
 * other (their fills along a shared edge differ by their chords).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { shiftedFaceCrossing } from './ShiftedFaceCrossing';

/** A unit box kept, and a second box made beside it at `x` (its faces new). */
function boxes(x: number): { mesh: HalfEdgeMesh; before: Set<string>; madeFace: ReturnType<typeof addCuboidShell>[number] } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    const before = new Set(mesh.faces.keys());
    const made = addCuboidShell(mesh, { min: new Vector3(x, 0.25, 0.25), max: new Vector3(x + 1, 0.75, 0.75) });
    return { mesh, before, madeFace: made[0] };
}

describe('shiftedFaceCrossing', () => {
    it('reads a made face running through a kept one', () => {
        const { mesh, before, madeFace } = boxes(0.5);
        expect(shiftedFaceCrossing(mesh, before, madeFace)).toMatch(/passes through face/);
    });

    it('reads nothing where the made faces stand clear', () => {
        const { mesh, before, madeFace } = boxes(1.5);
        expect(shiftedFaceCrossing(mesh, before, madeFace)).toBeNull();
    });

    it('reads nothing on a solid the push left as it was', () => {
        const mesh = new HalfEdgeMesh();
        const faces = addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        expect(shiftedFaceCrossing(mesh, new Set(mesh.faces.keys()), faces[0])).toBeNull();
    });
});
