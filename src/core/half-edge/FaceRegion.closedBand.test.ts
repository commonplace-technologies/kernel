/**
 * ABC 00067046 (corpus): a slanted drill's wall, read from STEP as one
 * `ruled` face between a circle and a full-turn ellipse, closed round by
 * its seam, pulled out. Its slide (the radius change) has no plan for an
 * elliptical rim, and the pull fell back to `extrudeFace`, which copies
 * the band's loop vertex by vertex: each closed rim's copy got two
 * vertices at one point and the walls swept from the seam's two halves
 * lay on each other (`offset.invalid-result`: "ellipse open edge has
 * sweep 2π"). A closed band the slide declines is now refused as a push
 * the wall does not take (`OffsetCore`'s grow, `isClosedBandLoop`); the
 * corpus record holds the ABC part. Here: what `isClosedBandLoop` reads.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { isClosedBandLoop } from './FaceRegion';
import { HalfEdgeMesh } from './HalfEdgeMesh';

describe('isClosedBandLoop', () => {
    it('reads a cylinder\'s wall as a closed band, and its caps not', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        mesh.extrudeFace([...mesh.faces.values()][0], 2);
        const walls = [...mesh.faces.values()].filter((f) => f.surface.kind !== 'planar');
        expect(walls).toHaveLength(1);
        for (const f of mesh.faces.values()) expect(isClosedBandLoop(mesh, f)).toBe(walls.includes(f));
    });

    it('reads a box\'s faces as no closed band', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        for (const f of mesh.faces.values()) expect(isClosedBandLoop(mesh, f)).toBe(false);
    });
});
