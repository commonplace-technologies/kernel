// Rule 14 (Euler–Poincaré) on closed shells that touch without sharing a
// face. Along one edge, the pair is counted on the cover (each fan a
// vertex, each use an edge): two shells of genus 0. At one shared corner
// vertex the cover count is not taken, the plain count gives a genus that
// is not a whole number, and the rule reports the pair. Neither case was
// pinned by a test of the rule.
import { describe, expect, it } from 'vitest';
import { assembleBrep } from '../bsp/AssembleBrep';
import type { BspPolygon } from '../bsp/BspTree';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { meshStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';

type P3 = [number, number, number];

function tri(a: P3, b: P3, c: P3): BspPolygon {
    const va = new Vector3(...a), vb = new Vector3(...b), vc = new Vector3(...c);
    const normal = new Vector3().subVectors(vb, va).cross(new Vector3().subVectors(vc, va)).normalize();
    return { vertices: [va, vb, vc], normal };
}

function cube(min: P3, max: P3): BspPolygon[] {
    const c: P3[] = [
        [min[0], min[1], min[2]], [max[0], min[1], min[2]], [max[0], max[1], min[2]], [min[0], max[1], min[2]],
        [min[0], min[1], max[2]], [max[0], min[1], max[2]], [max[0], max[1], max[2]], [min[0], max[1], max[2]],
    ];
    return [
        tri(c[0], c[3], c[2]), tri(c[0], c[2], c[1]), tri(c[4], c[5], c[6]), tri(c[4], c[6], c[7]),
        tri(c[0], c[1], c[5]), tri(c[0], c[5], c[4]), tri(c[3], c[7], c[6]), tri(c[3], c[6], c[2]),
        tri(c[0], c[4], c[7]), tri(c[0], c[7], c[3]), tri(c[1], c[2], c[6]), tri(c[1], c[6], c[5]),
    ];
}

type Saved = { vertices: { id: string; position: P3 }[]; halfEdges: { vertex: string }[]; faces: unknown[] };

/**
 * Each shell assembled on its own, then the vertices `same` pairs made one
 * vertex. Each shell keeps its own edges and its own fan at a shared
 * vertex, and no ring is stored: the form the exact Boolean takes
 * touching shells in.
 */
function joinedAtVertices(shells: BspPolygon[][], same: (a: P3, b: P3) => boolean): HalfEdgeMesh {
    const all: Saved = { vertices: [], halfEdges: [], faces: [] };
    for (const s of shells) {
        const part = assembleBrep(s).toJSON() as Saved;
        all.vertices.push(...part.vertices);
        all.halfEdges.push(...part.halfEdges);
        all.faces.push(...part.faces);
    }
    const idOf = new Map<string, string>();
    const kept: Saved['vertices'] = [];
    for (const v of all.vertices) {
        const first = kept.find((w) => same(w.position, v.position));
        if (first) idOf.set(v.id, first.id);
        else { kept.push(v); idOf.set(v.id, v.id); }
    }
    all.vertices = kept;
    for (const h of all.halfEdges) h.vertex = idOf.get(h.vertex)!;
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(all);
    return mesh;
}

const samePoint = (a: P3, b: P3): boolean => a.every((x, i) => x === b[i]);

/** Which second count the mesh is for, and that it stores no ring (so rule 14 does not take the cover count first). */
function form(mesh: HalfEdgeMesh): { ring: boolean; edgeTouching: boolean; pinched: boolean } {
    const ops = radialEdgeOpsOrNull()!;
    return { ring: meshStoresRadialRing(mesh), edgeTouching: ops.edgeTouchingShellsWithoutRing(mesh), pinched: ops.shellPinchedAtVertex(mesh) };
}

const genusProblems = (errors: string[]): string[] => errors.filter((e) => /Euler|genus/i.test(e));

describe('MeshValidator rule 14: closed shells that touch', () => {
    it('one cube: genus 0 on the plain count', () => {
        const mesh = assembleBrep(cube([0, 0, 0], [1, 1, 1]));
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });

    it('two cubes apart: two shells of genus 0', () => {
        const mesh = assembleBrep([...cube([0, 0, 0], [1, 1, 1]), ...cube([2, 2, 2], [3, 3, 3])]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 2, G: 0 });
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });

    it('two cubes touching at a corner, sharing the vertex: reported', () => {
        const mesh = assembleBrep([...cube([0, 0, 0], [1, 1, 1]), ...cube([1, 1, 1], [2, 2, 2])]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts).toMatchObject({ C: 1, G: -0.5 });
        // Two shells on one vertex are not a pinched shell: the cover count is not taken, and the rule says so.
        expect(genusProblems(validateMesh(mesh)).join('\n')).toMatch(/genus G=-0\.5 is not a non-negative integer \(V=15, E=36, F=24, H=0, C=1\)/);
    });

    it('two cubes touching along an edge: counted as two shells of genus 0', () => {
        const mesh = assembleBrep([...cube([0, 0, 0], [1, 1, 1]), ...cube([1, 1, 0], [2, 2, 1])]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts).toMatchObject({ C: 2, G: 0 });
        expect(counts.V - counts.E + counts.F - counts.H).toBe(4);
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });

    // The second count: meshes that store no ring and fail the plain count.

    describe('with no ring, each shell its own use of a shared edge', () => {
        it('two cubes on one edge: the plain count passes, reading the two as one component', () => {
            const mesh = joinedAtVertices([cube([0, 0, 0], [1, 1, 1]), cube([1, 1, 0], [2, 2, 1])], samePoint);
            expect(form(mesh)).toEqual({ ring: false, edgeTouching: true, pinched: false });
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 14, E: 36, F: 24, H: 0, C: 1, G: 0 });
            expect(genusProblems(validateMesh(mesh))).toEqual([]);
        });

        it('three cubes about one corner, each pair on an edge: three shells of genus 0 on the cover', () => {
            // Plain: V − E + F − H = 19 − 54 + 36 = 1 with C = 1, a genus of 0.5.
            const mesh = joinedAtVertices([cube([0, 0, 0], [1, 1, 1]), cube([1, 1, 0], [2, 2, 1]), cube([0, 1, 1], [1, 2, 2])], samePoint);
            expect(mesh.vertices.size).toBe(19);
            expect(form(mesh)).toEqual({ ring: false, edgeTouching: true, pinched: false });
            expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 24, E: 54, F: 36, H: 0, C: 3, G: 0 });
            expect(genusProblems(validateMesh(mesh))).toEqual([]);
        });
    });

    it('one shell pinched at a vertex: genus 0 on the cover, each fan a vertex', () => {
        // A cube whose opposite corners are made one vertex, two fans of
        // the one shell meeting there (the counts are topological; the
        // shape is not a solid one would draw). Plain: 7 − 18 + 12 = 1, a
        // genus of 0.5.
        const corner = (p: P3): boolean => p.every((x) => x === 0) || p.every((x) => x === 1);
        const mesh = joinedAtVertices([cube([0, 0, 0], [1, 1, 1])], (a, b) => samePoint(a, b) || (corner(a) && corner(b)));
        expect(mesh.vertices.size).toBe(7);
        expect(form(mesh)).toEqual({ ring: false, edgeTouching: false, pinched: true });
        expect(computeEulerPoincareCounts(mesh)).toEqual({ V: 8, E: 18, F: 12, H: 0, C: 1, G: 0 });
        expect(genusProblems(validateMesh(mesh))).toEqual([]);
    });
});
