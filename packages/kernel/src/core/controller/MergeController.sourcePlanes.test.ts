/**
 * `mergeCoplanarFaces` with source planes: two faces cut from one plane
 * merge whatever a normal recomputed from their corners says. Driven through `meshGLToHalfEdge` (`triPlane`), the way the
 * BSP assembler supplies them; the same soup without `triPlane` is the
 * control. End to end: `packages/kernel/src/core/bsp/DecalPlacementSweep.test.ts`.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshGLToHalfEdge, type MeshGLSoupInput } from '../half-edge/MeshGLConverter';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';

type Tri = { v: [Vector3, Vector3, Vector3]; plane: Vector3 };

/** A soup of triangles, each with the unit normal of the plane it was cut from. */
function soupOf(tris: Tri[], withPlanes: boolean): MeshGLSoupInput {
    const positions: number[] = [];
    const index = new Map<Vector3, number>();
    const triVerts: number[] = [];
    const planes: number[] = [];
    for (const t of tris) {
        for (const p of t.v) {
            if (!index.has(p)) { index.set(p, positions.length / 3); positions.push(p.x, p.y, p.z); }
            triVerts.push(index.get(p)!);
        }
        planes.push(t.plane.x, t.plane.y, t.plane.z, t.plane.dot(t.v[0]));
    }
    const soup: MeshGLSoupInput = {
        numProp: 3,
        vertProperties: new Float64Array(positions),
        triVerts: new Uint32Array(triVerts),
    };
    if (withPlanes) {
        soup.triPlane = new Float64Array(planes);
        soup.triPlaneTolerance = 1e-5;
    }
    return soup;
}

const loopSizes = (mesh: HalfEdgeMesh): number[] =>
    [...mesh.faces.values()].map((f) => mesh.getFaceVertices(f, 'outer').length).sort();

describe('mergeCoplanarFaces — source planes', () => {
    it('a thin fragment whose corners tilt it merges with the face of its own plane', () => {
        // A triangle 5e-5 wide beside a unit one, both cut from z = 0. Its
        // far corner sits 5e-6 off the plane (within the tolerance): by its
        // corners it is tilted 0.1 rad, past the orientation filter.
        const up = new Vector3(0, 0, 1);
        const a = new Vector3(0, 0, 0), b = new Vector3(1, 0, 0), c = new Vector3(0.5, 1, 0);
        const d = new Vector3(0.5, -5e-5, 5e-6);
        const tris: Tri[] = [{ v: [a, b, c], plane: up }, { v: [b, a, d], plane: up }];
        expect(loopSizes(meshGLToHalfEdge(soupOf(tris, true), { mergeCoplanar: true }))).toEqual([4]);
        expect(loopSizes(meshGLToHalfEdge(soupOf(tris, false), { mergeCoplanar: true }))).toEqual([3, 3]);
    });

    it('two faces cut from planes a quarter degree apart stay two; without planes they fuse', () => {
        // A ridge with a 0.25° fold, 0.2 to a side: inside the orientation
        // filter and the sag budget (relative to the extent, about 0.46°
        // at any scale). With source planes the fold is a real edge
        // between two planes and is kept (DeepCAD 0057); a soup without
        // them is judged by its corners and the sag budget, as before.
        const drop = 0.2 * Math.tan((0.125 * Math.PI) / 180);
        const r0 = new Vector3(0, 0, 0), r1 = new Vector3(0, 0.2, 0);
        const l0 = new Vector3(-0.2, 0, -drop), l1 = new Vector3(-0.2, 0.2, -drop);
        const e0 = new Vector3(0.2, 0, -drop), e1 = new Vector3(0.2, 0.2, -drop);
        const left = new Vector3(-drop, 0, 0.2).normalize();
        const right = new Vector3(drop, 0, 0.2).normalize();
        const tris: Tri[] = [
            { v: [l0, r0, r1], plane: left }, { v: [l0, r1, l1], plane: left },
            { v: [r0, e0, e1], plane: right }, { v: [r0, e1, r1], plane: right },
        ];
        expect(meshGLToHalfEdge(soupOf(tris, true), { mergeCoplanar: true }).faces.size).toBe(2);
        expect(meshGLToHalfEdge(soupOf(tris, false), { mergeCoplanar: true }).faces.size).toBe(1);
    });

    it('two triangles cut from one plane merge, with or without planes', () => {
        const up = new Vector3(0, 0, 1);
        const a = new Vector3(0, 0, 0), b = new Vector3(1, 0, 0), c = new Vector3(1, 1, 0), d = new Vector3(0, 1, 0);
        const tris: Tri[] = [{ v: [a, b, c], plane: up }, { v: [a, c, d], plane: up }];
        for (const withPlanes of [true, false]) {
            const mesh = meshGLToHalfEdge(soupOf(tris, withPlanes), { mergeCoplanar: true });
            expect(loopSizes(mesh)).toEqual([4]);
        }
    });
});

describe('mergeCollinearEdges — never leaves a loop of two edges', () => {
    it('a thin triangle between two faces keeps its third corner', () => {
        // A ridge along p … q: the south side in z = 0, the north side
        // tilted 5°. Between them a triangle (p, q, r), 0.01 wide, on a
        // plane of its own (r is lifted off the north side), so it merges
        // with neither. Once the north side is one face, r has two edges
        // and the bend there is under 2.5°: "collinear". Killing it would
        // leave the triangle a face of two straight edges.
        const c = Math.cos((5 * Math.PI) / 180), sn = Math.sin((5 * Math.PI) / 180);
        const A = new Vector3(-2, -2, 0), B = new Vector3(2, -2, 0);
        const C = new Vector3(2, 2 * c, 2 * sn), D = new Vector3(-2, 2 * c, 2 * sn);
        const p = new Vector3(-1, 0, 0), q = new Vector3(1, 0, 0);
        const r = new Vector3(0, 0.01 * c, 0.01 * sn + 0.002);
        const E = new Vector3(-2, 0, 0), F = new Vector3(2, 0, 0);
        const up = new Vector3(0, 0, 1);
        const tris: Tri[] = [
            { v: [p, q, r], plane: up },
            // South of the ridge.
            { v: [A, B, p], plane: up }, { v: [B, q, p], plane: up }, { v: [B, F, q], plane: up }, { v: [A, p, E], plane: up },
            // North of it.
            { v: [F, C, q], plane: up }, { v: [C, r, q], plane: up }, { v: [C, D, r], plane: up },
            { v: [D, p, r], plane: up }, { v: [D, E, p], plane: up },
        ];
        const mesh = meshGLToHalfEdge(soupOf(tris, false), { mergeCoplanar: true });
        expect(mesh.faces.size).toBe(3);
        new MergeController(mesh).mergeCollinearEdges();
        for (const f of mesh.faces.values()) {
            expect(mesh.getFaceHalfEdges(f, 'outer').length).toBeGreaterThanOrEqual(3);
        }
    });
});
