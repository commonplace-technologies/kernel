/**
 * The prism of an imported face that stands off flat by more than the
 * kernel's own planarity test allows (ABC-0007 00070634): its caps hold the
 * same outline, so each corner's distance off the cap's plane is on record
 * as its tolerance, and a point of a cap reads as inside it.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { flatFacePrism } from './ExactCarve';
import { preparedContainment } from './FaceContainment';
import { HalfEdgeMesh } from './HalfEdgeMesh';

/** The prism 0.02 deep under the top of a cube of side 0.1, one corner of that top `raised`. */
function prismUnder(raised: number): HalfEdgeMesh {
    const cube = new HalfEdgeMesh();
    addCuboidShell(cube, { min: new Vector3(0, 0, 0), max: new Vector3(0.1, 0.1, 0.1) });
    const top = [...cube.faces.values()].find((f) => cube.getFaceVertices(f).every((v) => v.position.z === 0.1))!;
    top.surface = { kind: 'planar' };
    cube.getFaceVertices(top)[0].position.z += raised;
    return flatFacePrism(cube, top, -0.02)!;
}
const caps = (prism: HalfEdgeMesh) => [...prism.faces.values()].filter((f) => {
    const z = prism.getFaceVertices(f).map((v) => v.position.z);
    return Math.max(...z) - Math.min(...z) < 0.01;
});

describe('flatFacePrism, a face a little off flat', () => {
    it('records how far each cap corner stands off, and reads the cap as a face', () => {
        const prism = prismUnder(4e-5);
        expect(caps(prism)).toHaveLength(2);
        for (const cap of caps(prism)) {
            expect(cap.surface.kind).toBe('planar');
            for (const v of prism.getFaceVertices(cap)) expect(v.tol).toBeCloseTo(1e-5, 8);
            const z = prism.getFaceVertices(cap).reduce((s, v) => s + v.position.z / 4, 0);
            expect(preparedContainment(prism, cap)(new Vector3(0.05, 0.05, z))).toBe('inside');
        }
    });

    it('leaves a flat face\'s prism exact', () => {
        for (const v of prismUnder(0).vertices.values()) expect(v.tol).toBeUndefined();
    });
});
