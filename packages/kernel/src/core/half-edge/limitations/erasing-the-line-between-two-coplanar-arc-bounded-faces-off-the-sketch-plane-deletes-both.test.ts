// Regression for docs/limitations/retired/erasing-the-line-between-two-coplanar-arc-bounded-faces-off-the-sketch-plane-deletes-both.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import type { ArcCurve } from '../EdgeCurve';
import { validateMesh } from '../MeshValidator';
import { eraseEdges } from '../../controller/EraseController';

/** A unit disk at height `z` cut by its diameter along x: two half-disk faces. */
function halfDisks(z: number): { mesh: HalfEdgeMesh; diameter: string } {
    const arc = (startAngle: number): ArcCurve => ({
        type: 'arc',
        center: new Vector3(0, 0, z),
        normal: new Vector3(0, 0, 1),
        radius: 1,
        startAngle,
        sweepAngle: -Math.PI,
        refAxis: new Vector3(1, 0, 0),
    });
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(new Vector3(-1, 0, z));
    const b = mesh.addVertex(new Vector3(1, 0, z));
    mesh.makeFaceEdge(a, b);
    mesh.makeArcEdge(a, b, arc(Math.PI), false, true);
    mesh.makeArcEdge(b, a, arc(0), false, true);
    const line = [...mesh.halfEdges.values()].find((h) => h.curve.type === 'line');
    if (!line || mesh.faces.size !== 2) throw new Error('fixture: expected two half-disks');
    return { mesh, diameter: line.id };
}

describe('regression: erasing a half-disk pair\'s diameter', () => {
    it('on the sketch plane the two half-disks heal into one disk', () => {
        const { mesh, diameter } = halfDisks(0);
        eraseEdges(mesh, new Set([diameter]));
        expect(mesh.faces.size).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('off the sketch plane the two half-disks heal into one disk too', () => {
        const { mesh, diameter } = halfDisks(1);
        eraseEdges(mesh, new Set([diameter]));
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(1);
    });
});
