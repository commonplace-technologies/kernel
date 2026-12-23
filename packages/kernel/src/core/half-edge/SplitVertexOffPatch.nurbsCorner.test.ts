/**
 * `tolerateCornersOffPatch`: a NURBS face the imprint carries by value as
 * a `trimmed-patch` keeps a corner its imported edges run up to off the
 * patch as a tolerant vertex, as far as rule 21 lets those edges stand
 * off (the chord sag that `tolerateSplitOffPatch` allows a point on them).
 * ABC 00062776: a box subtract cut a NURBS face whose corner stood
 * 4.12e-11 off its patch, 2.7 on-surface bands, with the face's own edges
 * running up to it as far off; held to two bands, the cut face failed
 * validation and the subtract refused `imprint:invalid`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, Vertex } from './HalfEdgeMesh';
import type { TrimmedPatchFaceSurface } from './FaceSurface';
import { cloneGridSurface, gridScale, projectToGrid } from '../math/GridSurface';
import { TOLERANCES } from '../math/KernelTolerances';
import { TRIM_EDGE_SAG_REL } from '../math/tolerances/halfEdge';
import { nurbsDomeBox, FRAMES } from '../bsp/GridSolids.testutil';
import { tolerateCornersOffPatch } from './SplitVertexOffPatch';

function dome(): { face: Face; s: TrimmedPatchFaceSurface; band: number; sag: number } {
    const { grid } = nurbsDomeBox(FRAMES[0]);
    const face = grid[0];
    if (face.surface.kind !== 'nurbs-surface-bicubic') throw new Error(face.surface.kind);
    const s: TrimmedPatchFaceSurface = { kind: 'trimmed-patch', patch: cloneGridSurface(face.surface) as TrimmedPatchFaceSurface['patch'], reversed: false };
    const scale = gridScale(s.patch);
    return { face, s, band: TOLERANCES.railSurfaceIncidenceRel * scale, sag: TRIM_EDGE_SAG_REL * scale };
}

/** The corner at the start of the face's outer loop, raised by `d` (the dome's corners are where its normal is near up). */
function raise(face: Face, d: number): Vertex {
    const v = face.outerLoop!.vertex;
    v.position.add(new Vector3(0, 0, d));
    return v;
}

describe('tolerateCornersOffPatch', () => {
    it('gives a corner off the patch by more than rounding, within the edges\' sag, its standoff', () => {
        const { face, s, band, sag } = dome();
        const v = raise(face, 3 * band);
        const d = projectToGrid(s.patch, v.position).dist;
        expect(d).toBeGreaterThan(2 * band);
        expect(d).toBeLessThan(sag);
        expect(tolerateCornersOffPatch(face, s)).toBe(s);
        expect(v.tol).toBe(d);
    });

    it('leaves a corner further off than the edges\' sag', () => {
        const { face, s, sag } = dome();
        const v = raise(face, 2 * sag);
        tolerateCornersOffPatch(face, s);
        expect(v.tol).toBeUndefined();
    });

    it('leaves the corners of a face already trimmed', () => {
        const { face, s, band } = dome();
        const v = raise(face, 3 * band);
        face.surface = s;
        tolerateCornersOffPatch(face, s);
        expect(v.tol).toBeUndefined();
    });
});
