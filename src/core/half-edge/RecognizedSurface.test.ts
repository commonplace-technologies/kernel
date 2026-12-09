/**
 * ADR-134 D5 — the cached cylinder or cone on a face: its distance, its
 * image under a map, and that it is saved, cloned and undone with the face.
 */
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { describe, expect, it } from 'vitest';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    parseRecognized, recognizedDistance, recognizedFits, recognizedSense, recognizedToJSON, transformRecognized,
    type RecognizedSurface,
} from './RecognizedSurface';

const cyl: RecognizedSurface = { type: 'cylinder', origin: new Vector3(1, 2, 3), axis: new Vector3(0, 0, 1), x: new Vector3(1, 0, 0), radius: 0.5, semiAngle: 0 };
const cone: RecognizedSurface = { type: 'cone', origin: new Vector3(), axis: new Vector3(0, 1, 0), x: new Vector3(0, 0, 1), radius: 1, semiAngle: Math.PI / 6 };
const onCone = (z: number, theta: number) => {
    const r = 1 + z * Math.tan(Math.PI / 6);
    return new Vector3(r * Math.sin(theta), z, r * Math.cos(theta));
};

describe('RecognizedSurface', () => {
    it('measures the distance to a cylinder and to a cone, zero on them', () => {
        expect(recognizedDistance(cyl, new Vector3(1.5, 2, 7))).toBeLessThan(1e-15);
        expect(recognizedDistance(cyl, new Vector3(1, 2.75, -1))).toBeCloseTo(0.25, 15);
        for (const [z, t] of [[0, 0], [0.7, 1], [-0.4, 4]]) expect(recognizedDistance(cone, onCone(z, t))).toBeLessThan(1e-15);
        // Off the cone along its normal by 0.1.
        const n = new Vector3(Math.cos(Math.PI / 6), -Math.sin(Math.PI / 6), 0);
        expect(recognizedDistance(cone, new Vector3(1, 0, 0).addScaledVector(n, 0.1))).toBeCloseTo(0.1, 14);
    });

    it('fits only when every point is on it, and reads a face\'s sense from its normal', () => {
        expect(recognizedFits(cyl, [new Vector3(1.5, 2, 0), new Vector3(1, 2.5, 9)], 1e-12)).toBe(true);
        expect(recognizedFits(cyl, [new Vector3(1.5, 2, 0), new Vector3(1, 2.5 + 1e-9, 9)], 1e-12)).toBe(false);
        expect(recognizedFits(cyl, [], 1)).toBe(false);
        expect(recognizedSense(cyl, new Vector3(1.5, 2, 0), new Vector3(1, 0, 0))).toBe(true);
        expect(recognizedSense(cyl, new Vector3(1.5, 2, 0), new Vector3(-1, 0, 0))).toBe(false);
        expect(recognizedSense(cyl, new Vector3(1.5, 2, 0), new Vector3(0, 0, 1))).toBe(null);
    });

    it('goes with a similarity (rotation, move, uniform scale, mirror) and not with a stretch', () => {
        const m = new Matrix4().compose(new Vector3(3, -1, 2), new Quaternion().setFromAxisAngle(new Vector3(1, 1, 0).normalize(), 0.7), new Vector3(2, 2, 2))
            .multiply(new Matrix4().makeScale(-1, 1, 1));
        const image = transformRecognized(cone, m)!;
        expect(image).not.toBeNull();
        expect(image.radius).toBeCloseTo(2, 14);
        expect(image.semiAngle).toBe(cone.semiAngle);
        for (const [z, t] of [[0, 0], [0.7, 1], [-0.4, 4]]) {
            expect(recognizedDistance(image, onCone(z, t).applyMatrix4(m))).toBeLessThan(1e-13);
        }
        expect(transformRecognized(cyl, new Matrix4().makeScale(1, 2, 1))).toBeNull();
    });

    it('saves and loads; a malformed record is left off', () => {
        const back = parseRecognized(JSON.parse(JSON.stringify(recognizedToJSON(cone))))!;
        expect(back.type).toBe('cone');
        expect(back.origin.toArray()).toEqual([0, 0, 0]);
        expect(back.semiAngle).toBe(cone.semiAngle);
        expect(parseRecognized({ ...recognizedToJSON(cyl), semiAngle: 0.3 })).toBeUndefined();
        expect(parseRecognized({ ...recognizedToJSON(cone), radius: -1 })).toBeUndefined();
        expect(parseRecognized({ ...recognizedToJSON(cone), axis: [0, 0] })).toBeUndefined();
        expect(parseRecognized('cylinder')).toBeUndefined();
    });

    it('is kept by a save and load and by a clone of the mesh', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(), max: new Vector3(1, 1, 1) });
        const face = [...mesh.faces.values()][0];
        face.recognized = cyl;
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(loaded.faces.get(face.id)!.recognized?.radius).toBe(0.5);
        const copy = mesh.clone();
        expect(copy.faces.get(face.id)!.recognized?.origin.toArray()).toEqual([1, 2, 3]);
        expect(copy.faces.get(face.id)!.recognized?.origin).not.toBe(cyl.origin);
        const other = [...loaded.faces.values()].find((f) => f.id !== face.id)!;
        expect(other.recognized).toBeUndefined();
    });
});
