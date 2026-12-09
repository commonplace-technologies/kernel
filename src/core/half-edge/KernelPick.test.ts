import { describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPick, type KernelPick } from './KernelPick';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import './CurvedSurfaceBuilders';
import type { IsPlainData } from './KernelHost';

// Every read of the pick contract hands back plain data (ids, numbers,
// the math value types): never a kernel entity a caller could hold on to.
// Checked by the compiler: the line fails to type-check if any read's
// result is not plain data. `edgeCurve` is left out: an edge's curve is
// the kernel's own value record (points, numbers, ids), but a rail pair
// nests curves, and the check cannot walk a type that refers to itself.
type Reads = { [K in keyof KernelPick]: KernelPick[K] extends (...args: never[]) => infer R ? R : KernelPick[K] };
const plainReads: IsPlainData<Omit<Reads, 'edgeCurve'>> = true;

function box(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 1, 1) });
    return mesh;
}

describe('KernelPick', () => {
    it('reads plain data (the compile-time check above)', () => {
        expect(plainReads).toBe(true);
    });

    it('is one pick per mesh, and none for anything else', () => {
        const mesh = box();
        expect(kernelPick(mesh)).toBe(kernelPick(mesh));
        expect(kernelPick(box())).not.toBe(kernelPick(mesh));
        expect(kernelPick(null)).toBeNull();
    });

    it('names an edge by one key from either half, and its two faces', () => {
        const mesh = box();
        const pick = kernelPick(mesh)!;
        for (const id of pick.halfIds()) {
            const twin = pick.edgeTwin(id)!;
            expect(pick.edgeKey(id)).toBe(pick.edgeKey(twin));
            expect(pick.edgeFaces(id)).toHaveLength(2);
            expect(pick.edgeStartId(id)).toBe(pick.edgeEndId(twin));
        }
    });

    it('answers an unknown id with nothing, never a throw', () => {
        const pick = kernelPick(box())!;
        expect(pick.edgeStart('nope')).toBeNull();
        expect(pick.edgeMidpoint('nope')).toBeNull();
        expect(pick.edgeKey('nope')).toBeNull();
        expect(pick.hasFace('nope')).toBe(false);
        expect(pick.faceVertexIds('nope')).toEqual([]);
        expect(pick.faceRaycast('nope', new Ray(new Vector3(), new Vector3(0, 0, 1)), new Vector3())).toBe(false);
    });

    it('hands back copies: writing to a point read does not move the model', () => {
        const mesh = box();
        const pick = kernelPick(mesh)!;
        const id = pick.halfIds()[0];
        const before = pick.edgeStart(id)!.clone();
        pick.edgeStart(id)!.set(9, 9, 9);
        expect(pick.edgeStart(id)).toEqual(before);
    });

    it('stops a face sweep when the visitor says so', () => {
        const pick = kernelPick(box())!;
        let seen = 0;
        pick.forEachFace(() => { seen++; return seen === 2; });
        expect(seen).toBe(2);
        let all = 0;
        pick.forEachFace(() => { all++; });
        expect(all).toBe(pick.faceCount());
    });

    it('sweeps faces with the sphere the outline gives, bit for bit', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0.1, -0.3, 0), max: new Vector3(2.7, 1.3, 1.9) });
        const { face: disc } = mesh.makeCircleEdge(new Vector3(5, 1, 0), 1.25, new Vector3(0, 0, 1));
        mesh.extrudeFace(disc, 1.5);
        // Straight faces (the box), and faces with arc edges (the disc,
        // the cylinder's side): both paths of the sphere.
        const curved = [...mesh.faces.values()].filter((f) => mesh.getFaceHalfEdges(f).some((h) => h.curve.type === 'arc'));
        expect(curved.length).toBeGreaterThan(0);
        const pick = kernelPick(mesh)!;
        const expected: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        const read: FaceBoundingSphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        let swept = 0;
        pick.forEachFaceSphere((faceId, sphere) => {
            swept++;
            const face = mesh.faces.get(faceId)!;
            computeFaceBoundingSphere(face, mesh.getFaceVertices(face), expected);
            expect({ ...sphere }).toStrictEqual({ ...expected });
            pick.faceSphere(faceId, read);
            expect(read).toStrictEqual(expected);
        });
        expect(swept).toBe(mesh.faces.size);
        let stopped = 0;
        pick.forEachFaceSphere(() => { stopped++; return stopped === 3; });
        expect(stopped).toBe(3);
    });
});
