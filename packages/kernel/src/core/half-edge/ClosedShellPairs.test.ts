/**
 * A box whose last side is drawn is a solid, whatever stands on its edges
 * already: its two faces on each edge share a use, and all face out. With
 * a sheet through one of its edges the last side used to leave an invalid
 * model (b₁ < 0), and beside a sheet the box was drawn but was no solid.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { Vector3 } from '../math/linear';
import { ladderFin } from '../scene/OffsetLadder';
import { findSolidShells } from './DisjointShells';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { edgeStoresRadialRing, loadRadialRing } from './RadialRingCore';

beforeAll(async () => { await loadRadialRing(); });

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
