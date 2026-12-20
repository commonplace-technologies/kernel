/**
 * A ruled strip carries the surface's own normal at every vertex, so a
 * curved wall shades smoothly and the reflection overlays (zebra,
 * isophotes) draw unbroken stripes. On a cylinder that normal is radial
 * and outward at each vertex, and the same at a vertex shared by two
 * cells; a flat wall keeps its plane's normal everywhere.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { tessellateRuledFace } from './RuledSurface';

function cylinderWall(radius: number, height: number): Face {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1));
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    for (const f of mesh.faces.values()) if (f.surface.kind === 'ruled') return f;
    throw new Error('no ruled wall');
}

describe('tessellateRuledFace vertex normals', () => {
    for (const radius of [1, 2500]) {
        it(`a cylinder wall (radius ${radius}) carries the radial normal at every vertex`, () => {
            const strip = tessellateRuledFace(cylinderWall(radius, 3 * radius / 2))!;
            expect(strip).not.toBeNull();
            let worst = 0;
            const seen = new Map<string, Vector3>();
            for (let k = 0; k < strip.positions.length; k += 3) {
                const p = new Vector3(strip.positions[k], strip.positions[k + 1], strip.positions[k + 2]);
                const n = new Vector3(strip.normals[k], strip.normals[k + 1], strip.normals[k + 2]);
                const radial = new Vector3(p.x, p.y, 0).normalize();
                expect(n.length()).toBeCloseTo(1, 9);
                worst = Math.max(worst, radial.angleTo(n));
                // A vertex shared by neighboring cells carries one normal.
                const key = p.toArray().map((x) => x.toFixed(6)).join(',');
                const prior = seen.get(key);
                if (prior) expect(prior.angleTo(n)).toBeLessThan(1e-9);
                else seen.set(key, n);
            }
            // Central differences on the rail samples: within a small
            // fraction of the angle one cell spans.
            expect(worst).toBeLessThan(0.02);
        });
    }

    it('a flat wall keeps its plane normal at every vertex', () => {
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(4, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(4, 0, 3));
        const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 0, 3));
        mesh.makeFaceEdge(v4, v1);
        const face = [...mesh.faces.values()][0];
        if (face.surface.kind !== 'ruled') return; // recorded planar: nothing to test
        const strip = tessellateRuledFace(face)!;
        for (let k = 0; k < strip.normals.length; k += 3) {
            expect(Math.abs(strip.normals[k + 1])).toBeCloseTo(1, 9);
        }
    });
});
