/**
 * The coplanar merge at a tangent rim (NIST CTC 02).
 *
 * A curved face that meets a flat face tangentially along a circular rim
 * is tessellated with slivers along the rim that lie within a few 1e-9 of
 * the flat face's plane and fold over one another: some face the same way
 * as the flat face, some the opposite way. A same-facing sliver whose far
 * corner lies past the end of its rim edge, on the flat face's side of the
 * rim, passes the merge's distance and normal tests. Folded into the flat
 * face, its far corner pulls the hole's outline across the next rim edge,
 * and the merged face's inner loop crosses itself.
 *
 * The guard: two faces whose angles at an end of the shared edge add up to
 * more than a full turn overlap there, and are not merged.
 */
import { describe, it, expect } from 'vitest';
import { meshGLToHalfEdge } from '../half-edge/MeshGLConverter';
import { validateMesh } from '../half-edge/MeshValidator';
import type { HalfEdgeMesh, Face } from '../half-edge/HalfEdgeMesh';
import { MergeController } from './MergeController';

/** Rim segments of the hole, and the rim edge the folded sliver sits on. */
const N = 16;

interface Soup { positions: number[]; tris: number[] }

/**
 * A flat annulus (radius 2 to 1, z = 0, facing +z) around a dish that
 * leaves it tangentially: a ring of strip triangles from the rim down to
 * a ring at radius 0.9 (z = -0.01, steep enough not to merge), and a fan
 * to the bottom. One interior vertex `p` sits between the rim and that
 * ring at rim edge r0→r1. With `fold`, `p` is moved to where a tangent
 * rim's rounding puts it: past r1 along the chord r0→r1, a hair inside
 * the chord, 3e-9 below the plane. Triangle (p, r0, r1) then faces +z like
 * the annulus; (p, r1, r2) is turned over.
 */
function tangentRimSoup(fold: boolean): Soup {
    const positions: number[] = [];
    const add = (x: number, y: number, z: number): number => {
        positions.push(x, y, z);
        return positions.length / 3 - 1;
    };
    const ang = (i: number): number => (2 * Math.PI * i) / N;
    const outer = Array.from({ length: N }, (_, i) => add(2 * Math.cos(ang(i)), 2 * Math.sin(ang(i)), 0));
    const rim = Array.from({ length: N }, (_, i) => add(Math.cos(ang(i)), Math.sin(ang(i)), 0));
    const ring = Array.from({ length: N }, (_, i) => add(0.9 * Math.cos(ang(i)), 0.9 * Math.sin(ang(i)), -0.01));
    const bottom = add(0, 0, -0.5);

    // `p`: laid out between rim and ring at r1 (its place in the dish's
    // own parameters); the fold moves it in space only.
    const r0 = [Math.cos(ang(0)), Math.sin(ang(0))];
    const r1 = [Math.cos(ang(1)), Math.sin(ang(1))];
    let px: number, py: number, pz: number;
    if (fold) {
        const dx = r1[0] - r0[0], dy = r1[1] - r0[1];
        const len = Math.hypot(dx, dy);
        // Inward normal of the chord (toward the hole's center).
        const nx = -dy / len, ny = dx / len;
        px = r1[0] + 0.6 * dx + 1e-4 * nx;
        py = r1[1] + 0.6 * dy + 1e-4 * ny;
        pz = -3e-9;
    } else {
        px = 0.95 * r1[0]; py = 0.95 * r1[1]; pz = -0.005;
    }
    const p = add(px, py, pz);

    const tris: number[] = [];
    const next = (i: number): number => (i + 1) % N;
    // Annulus, CCW from +z: its rim edges run r(i+1) -> r(i).
    for (let i = 0; i < N; i++) {
        tris.push(outer[i], outer[next(i)], rim[next(i)]);
        tris.push(outer[i], rim[next(i)], rim[i]);
    }
    // Dish strip, CCW in its own layout: rim edges run r(i) -> r(i+1).
    // Strips 0 and 1 are a fan round `p` instead.
    for (let i = 2; i < N; i++) {
        tris.push(rim[i], rim[next(i)], ring[i]);
        tris.push(rim[next(i)], ring[next(i)], ring[i]);
    }
    const link = [rim[0], rim[1], rim[2], ring[2], ring[1], ring[0]];
    for (let k = 0; k < link.length; k++) tris.push(p, link[k], link[(k + 1) % link.length]);
    // Bottom fan.
    for (let i = 0; i < N; i++) tris.push(ring[i], ring[next(i)], bottom);
    return { positions, tris };
}

/**
 * `none`: one face per triangle. `within`: the merge an import that keeps
 * its faces runs (every triangle in one group: `MergeController` does all
 * of it). `planned`: the default soup merge (flat runs planned first).
 */
function build(soup: Soup, merge: 'none' | 'within' | 'planned'): HalfEdgeMesh {
    const options = { openBoundary: true, mergeCoplanar: merge !== 'none' };
    return meshGLToHalfEdge(
        { vertProperties: new Float64Array(soup.positions), triVerts: new Uint32Array(soup.tris) } as never,
        merge === 'within' ? { ...options, mergeWithin: new Uint32Array(soup.tris.length / 3) } : options,
    );
}

const crossings = (mesh: HalfEdgeMesh): string[] =>
    validateMesh(mesh).filter((e) => e.includes(' crosses '));

/** The annulus: the face whose outline is the radius-2 ring. */
function annulus(mesh: HalfEdgeMesh): Face {
    const f = [...mesh.faces.values()].find((g) =>
        mesh.getFaceVertices(g).every((v) => Math.abs(v.position.length() - 2) < 1e-9));
    expect(f).toBeDefined();
    return f!;
}

/** Corners of each inner loop of `f`. */
const holeSizes = (mesh: HalfEdgeMesh, f: Face): number[] =>
    f.innerLoops.map((h) => {
        let n = 0, e = h;
        do { n++; e = e.next!; } while (e !== h && n <= mesh.halfEdges.size);
        return n;
    });

describe('MergeController — tangent rim', () => {
    it('the soup is a valid open sheet before any merge', () => {
        for (const fold of [false, true]) {
            const mesh = build(tangentRimSoup(fold), 'none');
            expect(validateMesh(mesh)).toEqual([]);
        }
    });

    it('merges the annulus into one face with the hole as an inner loop (unfolded rim)', () => {
        const mesh = build(tangentRimSoup(false), 'within');
        expect(validateMesh(mesh)).toEqual([]);
        expect(holeSizes(mesh, annulus(mesh))).toEqual([N]);
    });

    for (const merge of ['within', 'planned'] as const) {
        it(`does not fold a same-facing rim sliver over the flat face (${merge} merge)`, () => {
            const mesh = build(tangentRimSoup(true), merge);
            expect(crossings(mesh)).toEqual([]);
            expect(validateMesh(mesh)).toEqual([]);
            // The annulus still merges whole; only the sliver stays out.
            expect(holeSizes(mesh, annulus(mesh))).toEqual([N]);
        });
    }

    it('MergeController alone: the folded sliver stays its own face', () => {
        const mesh = build(tangentRimSoup(true), 'none');
        new MergeController(mesh).mergeCoplanarFaces();
        expect(crossings(mesh)).toEqual([]);
    });
});
