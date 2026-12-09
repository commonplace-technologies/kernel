/**
 * A ruled wall whose columns are flat (a cylinder or cone wall) is gridded
 * in one row along its straight rulings; a twisted wall keeps its rows
 * (first in the converter's own grid, now the tessellation core's). Found by the
 * 2026-10-24 exporter bench: a cylinder wall at the print chord was 2,048
 * triangles, its rulings sampled at the rail count.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { carryGeometryWithVertices } from './CarryTransform';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { validateMesh } from './MeshValidator';

function cylinder(R: number, H: number): { mesh: HalfEdgeMesh; wallId: string } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
    const t = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, H, {});
    closeBottomFromNullFaceLoop(mesh, t);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar')!;
    return { mesh, wallId: wall.id };
}

/** Directed edges with no opposite: 0 for a closed soup. */
function openDirectedEdges(tris: ArrayLike<number>): number {
    const seen = new Map<string, number>();
    for (let t = 0; t < tris.length; t += 3) {
        for (let k = 0; k < 3; k++) {
            const a = tris[t + k], b = tris[t + (k + 1) % 3];
            const back = `${b}|${a}`;
            if ((seen.get(back) ?? 0) > 0) seen.set(back, seen.get(back)! - 1);
            else seen.set(`${a}|${b}`, (seen.get(`${a}|${b}`) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const n of seen.values()) open += n;
    return open;
}

function soupVolume(gl: { vertProperties: ArrayLike<number>; triVerts: ArrayLike<number> }): number {
    const p = gl.vertProperties, t = gl.triVerts;
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = 3 * t[i], b = 3 * t[i + 1], c = 3 * t[i + 2];
        v += p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
            - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
            + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c]);
    }
    return v / 6;
}

describe('a ruled wall with flat columns is one row of cells', () => {
    it('a cylinder wall: every soup point on a rim, closed, the volume of its chords', () => {
        const R = 1, H = 2;
        const { mesh, wallId } = cylinder(R, H);
        const ids = new Map([...mesh.faces.keys()].map((id, i) => [id, i]));
        const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids, { gridFaceIds: new Set() }, 0.005);
        let wallTris = 0;
        for (const id of gl.faceID!) if (id === ids.get(wallId)) wallTris++;
        // One row: two triangles per column (N − 1 columns).
        const rim = gl.vertProperties.length / 3;
        expect(wallTris).toBeLessThanOrEqual(2 * rim);
        for (let i = 2; i < gl.vertProperties.length; i += 3) {
            const z = gl.vertProperties[i];
            expect(Math.min(Math.abs(z), Math.abs(z - H))).toBeLessThan(1e-12);
        }
        expect(openDirectedEdges(gl.triVerts)).toBe(0);
        // An inscribed polygon prism: under the cylinder, by under 1% (32 sides: 0.64%).
        const vol = Math.abs(soupVolume(gl));
        expect(vol).toBeLessThan(Math.PI * R * R * H);
        expect(vol).toBeGreaterThan(Math.PI * R * R * H * 0.99);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a twisted wall keeps its rows', () => {
        const H = 2;
        const { mesh } = cylinder(1, H);
        const top = [...mesh.vertices.values()].filter((v) => v.position.z > H / 2);
        const turn = new Matrix4().makeRotationZ(Math.PI / 3);
        for (const v of top) v.position.applyMatrix4(turn);
        carryGeometryWithVertices(mesh, new Set(top.map((v) => v.id)), turn);
        mesh.fromJSON(mesh.toJSON());
        const gl = halfEdgeToMeshGL(mesh, 0);
        let interior = 0;
        for (let i = 2; i < gl.vertProperties.length; i += 3) {
            const z = gl.vertProperties[i];
            if (z > 0.01 * H && z < 0.99 * H) interior++;
        }
        expect(interior).toBeGreaterThan(100);
        expect(openDirectedEdges(gl.triVerts)).toBe(0);
    });
});
