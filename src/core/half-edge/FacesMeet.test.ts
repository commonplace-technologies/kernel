/**
 * Validator rule 45 (`FacesMeet.ts`): two faces of one shell that share
 * no edge do not touch or pass through each other.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { cylinder, placed, sphere } from './RevolvedSolids.testutil';
import { loadFacesMeet } from './FacesMeetCore';
import { validateMesh } from './MeshValidator';
import { checkFacesMeet } from './FacesMeet';

const prism = (corners: Array<[number, number]>): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, corners.map(([x, y]) => new Vector3(x, y, 0)), 1);
    return m;
};

describe('rule 45: faces that share no edge do not meet', () => {
    beforeAll(async () => { await loadFacesMeet(); });

    it('passes a box, a cylinder, a sphere and an L-shaped prism', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(1, 2, 3) });
        for (const m of [box, cylinder(1, 2), sphere(1), placed(cylinder(0.5, 3), { rotateY: 0.3, translate: new Vector3(4, 1, 2) }),
            prism([[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]])]) {
            expect(checkFacesMeet(m)).toEqual([]);
        }
    });

    it('passes two shells placed on each other', () => {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 1) });
        addCuboidShell(m, { min: new Vector3(0.5, 0.5, 1), max: new Vector3(1.5, 1.5, 2) });
        expect(checkFacesMeet(m)).toEqual([]);
    });

    it('reports a notch whose tip touches the wall across from it', () => {
        // The notch's tip (4, 2) lies on the wall x = 4, which shares no edge with the notch's walls.
        const m = prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 3], [4, 2], [0, 1]]);
        const errors = checkFacesMeet(m);
        expect(errors.length).toBeGreaterThan(0);
        expect(errors.every((e) => /share no edge and touch/.test(e))).toBe(true);
    });

    it('reports walls that pass through each other', () => {
        const m = prism([[0, 0], [3, 3], [3, 0], [0, 1]]);
        expect(checkFacesMeet(m).some((e) => /pass through each other|touch/.test(e))).toBe(true);
    });

    it('is off in validateMesh unless asked for', () => {
        const m = prism([[0, 0], [4, 0], [4, 4], [0, 4], [0, 3], [4, 2], [0, 1]]);
        expect(validateMesh(m, undefined, { checkFacesMeet: true }).some((e) => e.includes('rule 45'))).toBe(true);
        expect(validateMesh(m).some((e) => e.includes('rule 45'))).toBe(false);
    });
});
