/** The `./three` entry (ADR-132 §4): kernel values to three.js classes and a frame to geometry. */
import { describe, expect, it } from 'vitest';
import { Box3, Matrix4 as ThreeMatrix4, Quaternion as ThreeQuaternion, Vector3 as ThreeVector3 } from 'three';
import { draw, loadKernel } from './index';
import { Matrix4, Vector3 } from './math';
import { edgesToBufferGeometry, facesToBufferGeometry, toThreeBox3, toThreeMatrix4, toThreeQuaternion, toThreeVector3 } from './three';
import { kernelTessellation, meshVerbContext } from '../core/kernelApi';
import { HalfEdgeMesh } from '../core/half-edge/HalfEdgeMesh';

describe('@commonplace-technologies/kernel/three', () => {
    it('converts kernel values to three.js classes', () => {
        const v = toThreeVector3(new Vector3(1, 2, 3));
        expect(v).toBeInstanceOf(ThreeVector3);
        expect(v.toArray()).toEqual([1, 2, 3]);
        const m = toThreeMatrix4(new Matrix4().makeTranslation(4, 5, 6));
        expect(m).toBeInstanceOf(ThreeMatrix4);
        expect(m.elements.slice(12, 15)).toEqual([4, 5, 6]);
        expect(toThreeQuaternion({ x: 0, y: 0, z: 0, w: 1 })).toBeInstanceOf(ThreeQuaternion);
        const b = toThreeBox3({ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 2, z: 3 } });
        expect(b).toBeInstanceOf(Box3);
        expect(b.max.toArray()).toEqual([1, 2, 3]);
    });

    it('builds face and edge geometry from a tessellation frame', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners: [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] }, height: 1 });
        const frame = kernelTessellation(mesh).frame({ curvature: false, faceDebug: false });
        const faces = facesToBufferGeometry(frame);
        expect(faces.groups.length).toBe(frame.faces.length);
        expect(faces.getAttribute('position').count).toBe(frame.faces.reduce((n, f) => n + f.triangleVertexCount, 0));
        expect(faces.getAttribute('normal').count).toBe(faces.getAttribute('position').count);
        const edges = edgesToBufferGeometry(frame);
        expect(edges.getAttribute('position').count).toBe(2 * 12);
    });
});
