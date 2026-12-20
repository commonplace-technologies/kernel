// Regression for docs/limitations/retired/the-meshgl-grid-falls-back-without-saying-so.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from '../CuboidBuilder';
import { halfEdgeToMeshGL, type MeshGLGridReport } from '../MeshGLConverter';

/** Signed volume of a triangle soup (`numProp` floats per vertex, xyz first). */
function soupVolume(soup: { numProp: number; vertProperties: ArrayLike<number>; triVerts: ArrayLike<number> }): number {
    const p = (i: number) => new Vector3(
        soup.vertProperties[i * soup.numProp],
        soup.vertProperties[i * soup.numProp + 1],
        soup.vertProperties[i * soup.numProp + 2],
    );
    let v6 = 0;
    for (let t = 0; t < soup.triVerts.length; t += 3) {
        v6 += p(soup.triVerts[t]).dot(p(soup.triVerts[t + 1]).cross(p(soup.triVerts[t + 2])));
    }
    return v6 / 6;
}

describe('regression — the grid\'s fallbacks', () => {
    it('a cylinder (closed rails, corners with no area: every fallback taken) converts wound outward', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 2);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        const side = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        const report: MeshGLGridReport = { gridFaceIds: new Set() };
        const soup = halfEdgeToMeshGL(mesh, 1, undefined, undefined, report);
        expect(report.gridFaceIds.has(side.id)).toBe(true);
        // π r² h = 2π, to the chord sag of the tessellation.
        expect(soupVolume(soup)).toBeGreaterThan(0.95 * 2 * Math.PI);
        expect(soupVolume(soup)).toBeLessThan(2 * Math.PI);
    });
});
