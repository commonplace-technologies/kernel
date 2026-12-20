/**
 * A long, thin open sheet between two coplanar Bézier rails that bulge
 * far from its corners (a crescent: its corners lie nearly on one line).
 * A line from one corner to the corner across the sheet's narrow end runs
 * outside the sheet on both sides; it is no chord of it. The flat-face
 * test read the sheet's plane off its four corners, which tilts by its
 * height's rounding over its width, put the bulging rail out of the band,
 * and let the line split the sheet into two faces folded flat on each
 * other (found by a fuzz run). The sheet is read flat by its outline now,
 * and the line goes on as a wire.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { BezierCurve } from './EdgeCurve';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { segmentLeavesFlatFace } from './HoleBridge';

const P = (p: number[]) => new Vector3(p[0], p[1], p[2]);
const bezier = (c: number[][]): BezierCurve => ({ type: 'bezier-cubic', controls: c.map(P) as BezierCurve['controls'] });

function crescent() {
    const mesh = new HalfEdgeMesh();
    const outer = bezier([[-0.20430022478103638, 0, 6.658826823269237e-9], [0.7956997752189636, 2, 6.658826823269237e-9], [1.7956997752189636, 2, 6.658826823269237e-9], [2.7956997752189636, 0, 6.658826823269237e-9]]);
    const inner = bezier([[1.3682690419556174, -0.001520162417367396, 3.258951066539244e-9], [0.8788498796822104, 0.9773181621294466, 3.258951066539244e-9], [0.3894307174088034, 0.9773181621294466, 3.258951066539244e-9], [-0.09998844486460357, -0.001520162417367396, 3.258951066539244e-9]]);
    const a0 = mesh.addVertex(outer.controls[0].clone());
    const a3 = mesh.addVertex(outer.controls[3].clone());
    const b0 = mesh.addVertex(inner.controls[0].clone());
    const b3 = mesh.addVertex(inner.controls[3].clone());
    const railA = mesh.makeBezierEdge(a0, a3, outer);
    const railB = mesh.makeBezierEdge(b0, b3, inner);
    const face = mesh.makeDevelopableBezierFace(railA, railB);
    return { mesh, face, tip: a3, across: b3 };
}

describe('a line across the narrow end of a thin crescent sheet', () => {
    it('is read as leaving the sheet', () => {
        const { mesh, face, tip, across } = crescent();
        expect(face).toBeTruthy();
        expect(validateMesh(mesh)).toEqual([]);
        expect(segmentLeavesFlatFace(mesh, face!, tip, across)).toBe(true);
    });

    it('does not split the sheet into two faces folded on each other', () => {
        const { mesh, tip, across } = crescent();
        try {
            mesh.makeFaceEdge(tip, across);
        } catch (e) {
            // A typed refusal leaves the mesh as it was.
            expect((e as Error).name).toMatch(/Rejection/);
        }
        expect(validateMesh(mesh)).toEqual([]);
    });
});
