/**
 * FOLD files that cut the sheet, and face loops with slits. Found reading
 * outside files (2026-12-11): a sheet cut by doubling a vertex on its
 * outline came in joined along the cut (its two vertices welded by
 * position); a face loop that runs out along a crease ending inside the
 * face and straight back was refused; and a face with three corners in
 * line beside a crease was joined to its neighbor across the crease.
 * Each sheet here is built for the test, in the shape of the file that
 * showed it.
 */
import { describe, expect, it } from 'vitest';
import type { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { cutApart, stripSpikes, type FoldDocument } from './FoldFile';
import { buildFold, foldTextFor } from './foldIO';
import { readFold } from '../../foldApi';

const built = (doc: FoldDocument) => {
    const r = buildFold(JSON.stringify(doc), 'sheet');
    if (!r.ok) throw new Error(r.why);
    const mesh = r.built[0].mesh as HalfEdgeMesh;
    expect(validateMesh(mesh, '+1', { expectClosed: false })).toEqual([]);
    return { mesh, ledger: r.ledger };
};

/** Edges with a face on one side only, that run from `(x0, y0)` to `(x1, y1)` (meters) either way. */
const borderEdgesAlong = (mesh: HalfEdgeMesh, a: [number, number], b: [number, number]) => {
    const at = (p: { x: number; y: number }, q: [number, number]) => Math.hypot(p.x - q[0], p.y - q[1]) < 1e-9;
    let n = 0;
    for (const h of mesh.halfEdges.values()) {
        if (!h.face || h.twin?.face) continue;
        const p = h.twin!.vertex.position, q = h.vertex.position;
        if ((at(p, a) && at(q, b)) || (at(p, b) && at(q, a))) n++;
    }
    return n;
};

/**
 * A 200 mm square in four quarters round its center (vertex 4), cut from
 * the middle of its bottom side to the center. Vertices 0–3 the corners,
 * 5–8 the middles of the sides (5 bottom, 6 right, 7 top, 8 left); with
 * `doubled`, vertex 9 is a second vertex at 5, the bottom-right quarter's.
 */
const slitSquare = (doubled: boolean): FoldDocument => {
    const coords = [[0, 0], [200, 0], [200, 200], [0, 200], [100, 100], [100, 0], [200, 100], [100, 200], [0, 100]];
    if (doubled) coords.push([100, 0]);
    const right = doubled ? 9 : 5;
    return {
        file_spec: 1.1,
        frame_classes: ['creasePattern'],
        frame_unit: 'mm',
        vertices_coords: coords,
        edges_vertices: [
            [0, 5], [right, 1], [1, 6], [6, 2], [2, 7], [7, 3], [3, 8], [8, 0],
            [4, 6], [4, 7], [4, 8], [5, 4], ...(doubled ? [[9, 4] as [number, number]] : []),
        ],
        edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', 'B', 'B', 'V', 'M', 'V', doubled ? 'B' : 'C', ...(doubled ? ['B'] : [])],
        faces_vertices: [[0, 5, 4, 8], [right, 1, 6, 4], [4, 6, 2, 7], [8, 4, 7, 3]],
    };
};

describe('FOLD cuts', () => {
    it('keeps a sheet cut by doubling a vertex cut: the two vertices stay two, and the cut has a face on each side only', async () => {
        const { mesh } = built(slitSquare(true));
        expect(mesh.faces.size).toBe(4);
        expect(mesh.vertices.size).toBe(10);
        // The cut's two lips: each an edge with one face, from the center to the bottom's middle.
        expect(borderEdgesAlong(mesh, [0.1, 0.1], [0.1, 0])).toBe(2);
    });

    it('names a different mesh vertex for each of the cut\'s two vertices at one point', async () => {
        const r = await readFold(JSON.stringify(slitSquare(true)));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.vertexIds[5]).not.toBeNull();
        expect(r.vertexIds[9]).not.toBeNull();
        expect(r.vertexIds[5]).not.toBe(r.vertexIds[9]);
        expect(new Set(r.vertexIds).size).toBe(10);
    });

    it('cuts the sheet along an edge the file marks cut (C), and leaves the cut\'s inner end one vertex', async () => {
        const { mesh, ledger } = built(slitSquare(false));
        expect(mesh.faces.size).toBe(4);
        expect(mesh.vertices.size).toBe(10);
        expect(borderEdgesAlong(mesh, [0.1, 0.1], [0.1, 0])).toBe(2);
        const centers = [...mesh.vertices.values()].filter((v) => Math.hypot(v.position.x - 0.1, v.position.y - 0.1) < 1e-9);
        expect(centers.length).toBe(1);
        expect(ledger.find((e) => e.subject === 'cuts')).toMatchObject({ effect: 'kept', count: 1 });
    });

    it('gives each side of a cut its own copy of the vertex at its open end, in index space', async () => {
        const doc = slitSquare(false);
        const { faces, copies } = cutApart(doc.faces_vertices!, doc.edges_vertices as [number, number][], doc.edges_assignment!, 9, null);
        expect(copies).toEqual([5]);
        expect(faces).toEqual([[0, 5, 4, 8], [9, 1, 6, 4], [4, 6, 2, 7], [8, 4, 7, 3]]);
    });

    it('reads a sheet cut through from side to side as two pieces', async () => {
        // A 200 × 100 sheet cut across its middle: the two halves share the cut's two vertices.
        const { mesh } = built({
            file_spec: 1.1, frame_unit: 'mm',
            vertices_coords: [[0, 0], [100, 0], [200, 0], [200, 100], [100, 100], [0, 100]],
            edges_vertices: [[0, 1], [1, 2], [2, 3], [3, 4], [4, 5], [5, 0], [1, 4]],
            edges_assignment: ['B', 'B', 'B', 'B', 'B', 'B', 'C'],
            faces_vertices: [[0, 1, 4, 5], [1, 2, 3, 4]],
        });
        expect(mesh.faces.size).toBe(2);
        expect(mesh.vertices.size).toBe(8);
    });
});

describe('FOLD face loops with slits', () => {
    it('takes a spike out of a loop, at its start and at its end', async () => {
        const taken = new Set<string>();
        expect(stripSpikes([0, 9, 8, 9, 4, 5, 0, 1], taken)).toEqual([9, 4, 5, 0]);
        expect([...taken].sort()).toEqual(['0,1', '8,9']);
        expect(stripSpikes([1, 2, 3, 4], new Set())).toEqual([1, 2, 3, 4]);
        // A spike two edges long.
        expect(stripSpikes([0, 1, 2, 3, 2, 1, 4, 5], new Set())).toEqual([0, 1, 4, 5]);
    });

    it('reads a face whose loop runs out along a crease ending inside it and back, and leaves that crease out', async () => {
        // A diamond halved by a valley from top to bottom. The right half's
        // loop runs out from its right corner along a mountain that ends
        // inside it (0 → 1 → 0), and the left half's from its left corner (2 → 3 → 2).
        const { mesh, ledger } = built({
            file_spec: 1.1, frame_unit: 'mm',
            vertices_coords: [[200, 0], [100, 0], [-100, 0], [-200, 0], [0, 200], [0, -200]],
            edges_vertices: [[0, 1], [2, 3], [4, 5], [0, 4], [4, 3], [3, 5], [5, 0]],
            edges_assignment: ['M', 'M', 'V', 'B', 'B', 'B', 'B'],
            faces_vertices: [[0, 1, 0, 4, 5], [3, 2, 3, 5, 4]],
        });
        expect(mesh.faces.size).toBe(2);
        let marks = 0;
        for (const h of mesh.halfEdges.values()) if (h.crease && h.twin && h.id < h.twin.id) { marks++; expect(h.crease.kind).toBe('valley'); }
        expect(marks).toBe(1);
        expect(ledger.find((e) => e.subject === 'edges' && e.effect === 'lost')).toMatchObject({ count: 2 });
    });
});

describe('FOLD faces with corners in line', () => {
    it('keeps two faces apart across a crease that runs on in line with their sides, at any turn of the sheet', async () => {
        // Four points on one line (0–3), the crease 1–2 between them; face A
        // has 0–1–2 in line, face B 1–2–3. Triangulated, A can leave a
        // triangle of no area on the crease that joined A to B.
        for (let deg = 0; deg < 180; deg += 5) {
            for (const scale of [1, 3, 7]) {
                const t = (deg * Math.PI) / 180;
                const u = [Math.cos(t), Math.sin(t)], n = [Math.sin(t), -Math.cos(t)];
                const P = (s: number, w: number) => [scale * (100 * s * u[0] + w * n[0]), scale * (100 * s * u[1] + w * n[1])];
                const coords = [P(0, 0), P(0.36, 0), P(1.74, 0), P(1.95, 0), P(0.3, 40), P(1.9, 50), P(1.9, -40), P(1.3, -70), P(0.2, -50)];
                const area = (f: number[]) => f.reduce((a, v, i) => { const p = coords[v], q = coords[f[(i + 1) % f.length]]; return a + p[0] * q[1] - p[1] * q[0]; }, 0);
                const ccw = (f: number[]) => (area(f) > 0 ? f : [...f].reverse());
                const { mesh } = built({
                    file_spec: 1.1, frame_unit: 'mm', vertices_coords: coords,
                    edges_vertices: [[1, 2]], edges_assignment: ['V'],
                    faces_vertices: [ccw([4, 5, 2, 1, 0]), ccw([1, 2, 3, 6, 7, 8])],
                });
                expect(mesh.faces.size, `${deg}° × ${scale}`).toBe(2);
            }
        }
    });
});

describe('FOLD sheets that close on themselves', () => {
    it('reads a square tube as one band and does not write it as a crease pattern', async () => {
        // Four faces round a square tube, 100 mm on a side and 100 mm long.
        const ring = [[0, 0], [100, 0], [100, 100], [0, 100]];
        const doc: FoldDocument = {
            file_spec: 1.1, frame_classes: ['foldedForm'], frame_unit: 'mm',
            vertices_coords: [...ring.map(([x, y]) => [x, y, 0]), ...ring.map(([x, y]) => [x, y, 100])],
            faces_vertices: [[0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]],
        };
        const r = buildFold(JSON.stringify(doc), 'tube');
        if (!r.ok) throw new Error(r.why);
        const mesh = r.built[0].mesh as HalfEdgeMesh;
        expect(mesh.faces.size).toBe(4);
        expect(mesh.vertices.size).toBe(8);
        const written = foldTextFor(mesh, new Set(), {});
        expect(written.ok).toBe(false);
        if (!written.ok) expect(written.message).toMatch(/closes on itself/);
    });
});
