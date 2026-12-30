/**
 * A box whose last side is drawn is a solid, whatever stands on its edges
 * already: its two faces on each edge share a use, and all face out. With
 * a sheet through one of its edges the last side used to leave an invalid
 * model (b₁ < 0), and beside a sheet the box was drawn but was no solid.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { sketchDrawCurve, sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { Vector3 } from '../math/linear';
import { ladderFin } from '../scene/OffsetLadder';
import { findSolidShells } from './DisjointShells';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { reverseFreeSheet } from './MeshReverse';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { edgeStoresRadialRing, loadRadialRing } from './RadialRingCore';

beforeAll(async () => { await loadRadialRing(); await loadCurveIntersectionSolver(); });

type P = readonly [number, number, number];

const plus = (p: P, d: P): P => [p[0] + d[0], p[1] + d[1], p[2] + d[2]];

function draw(mesh: HalfEdgeMesh, ...lines: P[][]): void {
    for (const line of lines) {
        line.slice(1).forEach((q, i) => {
            const [a, b] = [line[i], q].map((p) => resolveDrawVertex(mesh, new Vector3(...p)));
            if (a !== b && !mesh.findHalfEdge(a, b)) sketchDrawSegment(mesh, a, b);
        });
    }
}

function cuboid(mesh: HalfEdgeMesh, a: number, b: number): void {
    const ring = (z: number): P[] => [[a, a, z], [b, a, z], [b, b, z], [a, b, z], [a, a, z]];
    draw(mesh, ring(a), ring(b), ...ring(a).slice(1).map((p): P[] => [p, [p[0], p[1], b]]));
}

const [A, B, C]: P[] = [[2, 2, 0], [6, 2, 0], [5, 2, -2]];
/** The prism on the triangle A B C, the wall on A B last. */
const prism = (d: P): P[][] => [[A, B, C, A], ...([[C, B], [A, C], [B, A]] as const).map(([p, q]) => [p, plus(p, d), plus(q, d), q])];

const solidSizes = (mesh: HalfEdgeMesh): number[] => findSolidShells(mesh).solids.map((s) => s.size);
/** 6 × the volume of the one solid of `mesh`, from its faces as they are wound. */
function volumeOf(mesh: HalfEdgeMesh): number {
    let volume = 0;
    for (const id of findSolidShells(mesh).solids[0]) {
        const p = mesh.getFaceVertices(mesh.faces.get(id)!).map((v) => v.position);
        for (let i = 1; i + 1 < p.length; i++) volume += p[0].dot(p[i].clone().cross(p[i + 1]));
    }
    return volume;
}
const uses = (mesh: HalfEdgeMesh): number => [...mesh.halfEdges.values()].filter(edgeStoresRadialRing).length;

describe('a prism drawn on an edge other faces stand on', () => {
    const outside: P[] = [A, [2, -1, 0], [6, -1, 0], B, A];
    const inside: P[] = [A, [3, 2.5, -0.3], [5, 2.5, -0.3], B, A];

    it.each([
        ['a sheet outside it', [outside]],
        ['a sheet inside it', [inside]],
    ])('%s: the prism is a solid and the sheet stays on its edge', (_what, sheets) => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...sheets, ...prism([0, 3, 0]));
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(6);
        expect(solidSizes(mesh)).toEqual([5]);
        expect(volumeOf(mesh)).toBeCloseTo(72, 6);
        expect(uses(mesh)).toBeGreaterThan(0);
    });

    it('a sheet inside and one outside: the prism is a solid and the sheets have an edge of their own', () => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, outside, inside, ...prism([0, 3, 0]));
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(7);
        expect(solidSizes(mesh)).toEqual([5]);
        expect(volumeOf(mesh)).toBeCloseTo(72, 6);
        expect(uses(mesh)).toBe(0);
        const rest = [...mesh.faces.values()].filter((f) => !findSolidShells(mesh).solids[0].has(f.id));
        expect(rest.flatMap((f) => mesh.getFaceHalfEdges(f)).filter((h) => h.attachedToEdgeId)).toHaveLength(2);
    });

    const floor: P[][] = [[A, B, [4, 0, 0], A], [A, [5.5104, 3.9176, 0], [6.9486, 1.2848, 0], [3.4382, -0.6328, 0], A]];
    const D: P = [-1.1587, 0.1839, 0.3105];

    it('a floor that runs through it: valid, and a solid', () => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...floor, ...prism(D));
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(7);
        expect(solidSizes(mesh)).toEqual([5]);
        expect(volumeOf(mesh)).toBeGreaterThan(0);
    });

    it('the same, its walls swept', () => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...floor, [A, B, C, A]);
        for (const [p, q] of [[C, B], [A, C], [B, A]]) {
            const [a, b] = [p, q].map((x) => resolveDrawVertex(mesh, new Vector3(...x)));
            expect(ladderFin(mesh, mesh.findHalfEdge(a, b)!, new Vector3(...D))).not.toBeNull();
        }
        expect(validateMesh(mesh)).toEqual([]);
        expect(solidSizes(mesh)).toEqual([5]);
    });

    it('a box left open is not touched', () => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, outside, ...prism([0, 3, 0]).slice(0, 3));
        expect(validateMesh(mesh)).toEqual([]);
        expect(solidSizes(mesh)).toEqual([]);
    });
});

describe('a prism whose first walls face as the sheets beside them do', () => {
    it.each<[string, P[][], P[][], number]>([
        ['two sheets on one edge', [
            [[0, 0, 2], [4, 0, 2], [6, 1, 1], [2, 1, 1], [0, 0, 2]], [[0, 0, 2], [4, 0, 2], [0, -3, 1], [0, 0, 2]],
        ], [
            [[0, 0, 0], [4, 0, 0]], [[0, 0, 0], [0, 0, 2]], [[4, 0, 0], [4, 3, 0]], [[4, 0, 2], [4, 3, 2]], [[4, 0, 0], [4, 0, 2]],
            [[4, 3, 0], [0, 0, 0]], [[4, 3, 2], [0, 0, 2]], [[4, 3, 0], [4, 3, 2]],
        ], 72],
        ['sheets on two edges', [
            [[1, 3, 0], [0, 1, 1], [-2, -2, 4], [-1, 0, 3], [1, 3, 0]], [[-1, -2, 1], [3, -2, 1], [-2, -1, 4], [-1, -2, 1]],
        ], [
            [[0, 0, 0], [4, 0, 0]], [[0, 0, 0], [-1, -2, 1]], [[4, 0, 0], [1, 3, 0]], [[3, -2, 1], [0, 1, 1]], [[4, 0, 0], [3, -2, 1]],
            [[1, 3, 0], [0, 0, 0]], [[0, 1, 1], [-1, -2, 1]], [[1, 3, 0], [0, 1, 1]],
        ], 36],
    ])('%s: turned to face out when it closes', (_what, sheets, box, volume) => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...sheets, ...box);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(7);
        expect(solidSizes(mesh)).toEqual([5]);
        expect(volumeOf(mesh)).toBeCloseTo(volume, 6);
    });
});

it('a shell with a twisted face is measured by its true shape, and faces out', () => {
    const mesh = new HalfEdgeMesh();
    // (Its corners read by triangles from the wrong one enclose nothing: it
    // stayed inside out, and the public call refused the drawing.)
    draw(mesh,
        [[0, 1, 1], [2, 3, 1], [2, 3, -1], [0.5, 1.5, -1], [0.5, 1.5, -3], [0, 1, -3], [0, 1, 1]],
        [[0, 1, 1], [3, 1, 1], [0, -2, 1], [0, 1, 1]],
        [[0, 1, 1], [4, 1, 1], [3, 3, 1], [0, 1, 1]],
        [[-1, 1, 1], [1, 1, 1], [1, 2, 1], [-1, 2, 1], [-1, 1, 1]],
        [[4, 1, 1], [5, 1, 1], [7, 4, 1], [4, 1, 1]],
        [[0, 1, 1], [3, 1, 1], [1, 3, 3], [0, 1, 1]]);
    expect(solidSizes(mesh)).toEqual([3]);
    expect(validateMesh(mesh, '+1')).toEqual([]);
    expect(mesh.faces.size).toBe(9);
    expect(computeSignedVolume(mesh)).toBeCloseTo(1.5, 6);
});

describe('a box whose faces pair before it closes', () => {
    it.each<[string, P[][], number]>([
        ['its walls facing in, a sheet on one edge', [
            [[0, 0, 0], [-1, 0, 2], [2, -2, 4], [3, -2, 2], [0, 0, 0]], [[4, 0, 0], [3, 0, 2]], [[4, 0, 0], [1, 2, 0]], [[3, 0, 2], [0, 2, 2]],
            [[0, 2, 2], [-1, 0, 2]], [[0, 0, 0], [4, 0, 0]], [[1, 2, 0], [0, 0, 0]], [[1, 2, 0], [0, 2, 2]], [[-1, 0, 2], [3, 0, 2]],
        ], 8],
        ['another corner order', [
            [[4, 0, 0], [4, 3, 0], [6, 1, 2], [6, -2, 2], [4, 0, 0]], [[0, 0, 0], [4, 0, 0]], [[0, 0, 3], [4, 0, 3]], [[0, 0, 0], [0, 0, 3]],
            [[4, 0, 3], [4, 3, 3]], [[4, 0, 0], [4, 0, 3]], [[4, 3, 0], [0, 0, 0]], [[4, 3, 3], [0, 0, 3]], [[4, 3, 0], [4, 3, 3]],
        ], 18],
    ])('%s: it faces out once closed', (_what, lines, volume) => {
        const mesh = new HalfEdgeMesh();
        draw(mesh, ...lines);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(solidSizes(mesh)).toEqual([5]);
        expect(volumeOf(mesh)).toBeCloseTo(6 * volume, 6);
    });

    it('the wall of a void inside a solid keeps facing in when a line divides it beside a sheet', () => {
        const mesh = new HalfEdgeMesh();
        cuboid(mesh, 0, 10);
        cuboid(mesh, 3, 7);
        const inner = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => v.position.x >= 3 && v.position.x <= 7));
        reverseFreeSheet(mesh, inner[0]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(1000 - 64, 6);
        draw(mesh, [[3, 3, 3], [4, 4, 5], [6, 4, 5], [7, 3, 3]]);
        expect(uses(mesh)).toBeGreaterThan(0);
        draw(mesh, [[3, 3, 3], [7, 7, 3]]);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(1000 - 64, 6);
    });
});

it('a sheet swept from a solid\'s edge into it and out through a side has an edge of its own there', () => {
    const mesh = new HalfEdgeMesh();
    const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
    const near = (v: Vector3, p: P) => v.distanceTo(new Vector3(...p)) < 1e-3;
    const [a, b]: P[] = [[4, 2, 0], [6.6328, 2, 1.4382]];
    const arc = (p: P, through: P, q: P) => sketchDrawCurve(mesh, at(p), at(q), arcFromThreePoints(at(p).position, new Vector3(...through), at(q).position), true);
    arc(a, [4.5973, 2, 2.0355], b);
    arc(b, [6.0355, 2, -0.5973], a);
    draw(mesh, [a, [8, 2, 0], [5, 3, 0], a]);
    const by = new Vector3(0.54, -1.8615, -1.2176);
    // The disc's rim in its three pieces makes the solid, the triangle's side the sheet.
    const feet: [P, P, P][] = [[b, a, [4.597, 2, 2.036]], [[6.6328, 2, 0], b, [6.816, 2, 0.719]], [a, [6.6328, 2, 0], [5.316, 2, -0.781]], [a, [5, 3, 0], [4.5, 2.5, 0]]];
    for (const [p, q, middle] of feet) {
        const edge = [...mesh.halfEdges.values()].find((h) => h.twin && near(h.twin.vertex.position, p) && near(h.vertex.position, q)
            && sampleHalfEdgeUniform(h, 3, mesh)[1].distanceTo(new Vector3(...middle)) < 2e-3)!;
        expect(ladderFin(mesh, edge, by.clone())).not.toBeNull();
        expect(validateMesh(mesh, '+1')).toEqual([]);
    }
    expect(solidSizes(mesh)).toEqual([6]);
    expect(mesh.faces.size).toBe(8);
});

it('a corner taken off an edge three faces share is off all three', () => {
    const mesh = new HalfEdgeMesh();
    const tilted: P[] = [[0.1224, -0.4794, -0.4794], [2.7552, 0.9588, 0.9588], [2.2758, 1.8364, 1.8364], [-0.357, 0.3982, 0.3982], [0.1224, -0.4794, -0.4794]];
    draw(mesh, [[-1, 2, 0], [5, 2, 0]], [[5, 0, 0], [-1, 0, 0], [-1, 2, 0]], [[2.4382, -0.6328, 0], [1, 2, 0]], [[0, 0, 0], [1, 0, -4]], tilted);
    const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
    expect(uses(mesh)).toBeGreaterThan(0);
    ladderFin(mesh, mesh.findHalfEdge(at([0, 0, 0]), at([1, 0, -4]))!, new Vector3(-0.843, -0.8093, 0.6102));
    expect(validateMesh(mesh)).toEqual([]);
});

describe('a thin plate drawn beside another shape faces out', () => {
    const s: P[] = [[0, 0, 0], [10, 0, 0], [10, 10, 0], [0, 10, 0]];
    it.each([0.3, 0.05, 0.001])('%f thick, 10 wide', (thick) => {
        for (const turned of [false, true]) {
            const mesh = new HalfEdgeMesh();
            draw(mesh, [[30, 30, 0], [34, 30, 0], [34, 33, 1], [30, 30, 0]]);
            const low = turned ? [...s].reverse() : s;
            const top = low.map((p): P => plus(p, [0, 0, thick]));
            // (The posts before the top: it was left facing in this way.)
            draw(mesh, [...low, low[0]], ...low.map((p, i) => [p, top[i]]), [...top, top[0]]);
            expect(solidSizes(mesh)).toEqual([6]);
            expect(volumeOf(mesh)).toBeCloseTo(600 * thick, 6);
        }
    });

    it('made by sweeping the four sides of a face', () => {
        const mesh = new HalfEdgeMesh();
        const face: P[] = [[2, 2, 2], [2.4794, 2.8776, 2.2397], [-1.031, 4.7952, 0.4845], [-1.5104, 3.9176, 0.2448]];
        draw(mesh, [...face, face[0]]);
        const at = (p: P) => resolveDrawVertex(mesh, new Vector3(...p));
        face.forEach((p, i) => ladderFin(mesh, mesh.findHalfEdge(at(p), at(face[(i + 1) % 4]))!, new Vector3(-0.2817, 1.5008, -0.0741)));
        expect(solidSizes(mesh)).toEqual([6]);
        expect(validateMesh(mesh, '+1')).toEqual([]);
    });
});
