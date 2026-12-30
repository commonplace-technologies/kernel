/**
 * Hand-drawn solids close whatever order their edges are drawn in, right
 * side out, in every frame.
 *
 * Three mechanisms made the face census of a solid drawn edge by edge
 * (`makeFaceEdgeWithCrossings`, the Line tool's op) depend on the order:
 *
 * 1. The outer-boundary rule of `detectFace` refused the last face of a
 *    shell when a neighbor faced more than ~96° away from it (any
 *    dihedral under ~84°): a tetrahedron never got its fourth face. A flat
 *    candidate is now an outline only where an anti-parallel neighbor
 *    lies in its plane (`FaceDetection.ts`, `OutlinePlane`).
 * 2. Two sheets drawn apart with opposite windings (a box's floor and top
 *    both counter-clockwise about +Z) blocked every wall between them. A
 *    free sheet is turned over when the shortest flat loop through a new
 *    edge needs it (`SheetReorientation.ts`).
 * 3. A shell took its winding from its first face, so the house drawn
 *    outline first closed inside out. A draw that closes a polyhedral
 *    shell turns it right side out (`ShellClosure.ts`).
 *
 * Every result is checked with the opt-in validator rules (22 loop
 * membership, 23 face liveness, 14 Euler–Poincaré) and rule 10 with sign
 * `+1`. Line-tool coverage through real gestures with the W13 gate armed:
 * a host test.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell, addOrientedCuboidShell } from './CuboidBuilder';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import {
    BOX, CLOSED_STRICT, FRAMES, HIP_HOUSE, HOUSE, L_PRISM, OCTAHEDRON, OPEN_STRICT, TET, WEDGE,
    type Edge, type Frame,
    drawSolid, edgesOf, faceLoopOrder, fullCensus, growsByEdges, permutations, randomEdgeOrder, seeded,
} from './HandDrawnSolids.testutil';
import { kernelLine } from './KernelLine.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { reverseFreeSheet } from './MeshReverse';

/** Every order failing to close right side out, as `[order, census, errors]`, for a readable failure. */
function misses(
    solid: typeof TET, orders: readonly (readonly Edge[])[], frame: Frame, line: typeof kernelLine = kernelLine,
): [string, string[], string[]][] {
    const want = fullCensus(solid);
    const out: [string, string[], string[]][] = [];
    for (const order of orders) {
        const { mesh, census } = drawSolid(solid, order, frame, line);
        const errors = validateMesh(mesh, '+1', CLOSED_STRICT);
        if (errors.length > 0 || JSON.stringify(census) !== JSON.stringify(want)) {
            out.push([JSON.stringify(order), census, errors.slice(0, 2)]);
            if (out.length >= 3) break;
        }
    }
    return out;
}

describe.each(FRAMES)('hand-drawn solids close in every draw order — $name', (frame) => {
    it('a tetrahedron: every order of its six edges, every edge either way', () => {
        // 720 orders; the k-th takes direction pattern k mod 64, so each of
        // the 64 patterns is drawn in more than ten orders.
        const edges = edgesOf(TET);
        const orders = permutations([0, 1, 2, 3, 4, 5]).map((perm, k) =>
            perm.map((i) => ((k >> i) & 1 ? [edges[i][1], edges[i][0]] : edges[i]) as Edge));
        expect(misses(TET, orders, frame)).toEqual([]);
    }, 300_000);

    it('a tetrahedron drawn base first: all 64 direction patterns', () => {
        const base: Edge[] = [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]];
        const orders = Array.from({ length: 64 }, (_, mask) =>
            base.map(([a, b], i) => ((mask >> i) & 1 ? [b, a] : [a, b]) as Edge));
        expect(misses(TET, orders, frame)).toEqual([]);
    });

    it('a box: every order of its six faces, each drawn as a loop either way', () => {
        const next = seeded(1749);
        const orders = permutations([0, 1, 2, 3, 4, 5]).map((perm) =>
            faceLoopOrder(BOX.faces, perm, perm.map(() => next() < 0.5)));
        expect(misses(BOX, orders, frame)).toEqual([]);
    }, 300_000);

    it('a box: floor and top drawn the same way round +Z, then the posts in every order', () => {
        const floorTop: Edge[] = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4]];
        const posts: Edge[] = [[0, 4], [1, 5], [2, 6], [3, 7]];
        const orders = permutations([0, 1, 2, 3]).flatMap((perm) => [
            [...floorTop, ...perm.map((i) => posts[i])],
            [...floorTop, ...perm.map((i) => [posts[i][1], posts[i][0]] as Edge)],
        ]);
        expect(misses(BOX, orders, frame)).toEqual([]);
    });

    it('the house: every seventh order of its seven faces, each drawn as a loop either way', () => {
        // 720 of the 5040 orders here; all of them in the main-only sweep.
        const next = seeded(1487);
        const orders = permutations([0, 1, 2, 3, 4, 5, 6])
            .filter((_, k) => k % 7 === 0)
            .map((perm) => faceLoopOrder(HOUSE.faces, perm, perm.map(() => next() < 0.5)));
        expect(misses(HOUSE, orders, frame)).toEqual([]);
    }, 300_000);

    it.each([
        ['outline first (the golden path)', [0, 3, 4, 1, 2, 5, 6], [true, true, true, true, true, true, true]],
        ['gables first, wound the same way round +Y', [1, 2, 0, 3, 4, 5, 6], [true, true, true, true, true, true, true]],
        ['side walls first, wound the same way round +X', [3, 4, 0, 1, 2, 5, 6], [true, true, true, true, true, true, true]],
        ['the roof, then the outline, then the rest', [5, 6, 0, 1, 2, 3, 4], [true, true, false, true, true, true, true]],
        ['the roof, then the outline the other way round', [5, 6, 0, 1, 2, 3, 4], [true, true, true, true, true, true, true]],
    ] as const)('the house: %s', (_label, perm, forward) => {
        const order = faceLoopOrder(HOUSE.faces, perm, forward);
        const { mesh, census } = drawSolid(HOUSE, order, frame);
        expect(census).toEqual(fullCensus(HOUSE));
        expect(validateMesh(mesh, '+1', CLOSED_STRICT)).toEqual([]);
    });

    it('the house drawn as on the golden path, edge by edge, closes right side out at the kernel', () => {
        const natural: Edge[] = [
            [0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7],
            [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9],
        ];
        for (const order of [natural, natural.map(([a, b]) => [b, a] as Edge)]) {
            const { mesh, census } = drawSolid(HOUSE, order, frame);
            expect(census).toEqual(fullCensus(HOUSE));
            expect(validateMesh(mesh, '+1', CLOSED_STRICT)).toEqual([]);
        }
    });

    it('random edge orders: nothing corrupts, and every order closes right side out', () => {
        // The orders that did not close were the family retired on
        // 2026-10-24 (`limitations/hand-drawn-solids-a-skew-loop-closed-before-the-edges-that-divide-it.test.ts`):
        // a loop of more than four corners not in one plane was minted as
        // one face early, and the edges drawn across it later did not
        // divide it. Face detection now leaves such a loop open.
        const next = seeded(2026);
        for (const solid of [TET, BOX, HOUSE]) {
            let closed = 0;
            for (let k = 0; k < 60; k++) {
                const order = randomEdgeOrder(solid, next);
                let mesh: HalfEdgeMesh;
                let census: string[];
                try {
                    ({ mesh, census } = drawSolid(solid, order, frame));
                } catch (e) {
                    // A refused edge (typed, mesh untouched) is a separate
                    // family, seen only after a skew face; it fails the
                    // count below.
                    expect(String(e)).toMatch(/NonManifoldRejection/);
                    continue;
                }
                expect(validateMesh(mesh, undefined, OPEN_STRICT), JSON.stringify(order)).toEqual([]);
                if (JSON.stringify(census) === JSON.stringify(fullCensus(solid))) {
                    closed++;
                    expect(validateMesh(mesh, '+1', CLOSED_STRICT), JSON.stringify(order)).toEqual([]);
                }
            }
            expect(closed, solid.name).toBe(60);
        }
    }, 300_000);
});

describe.each(FRAMES)('more solids, drawn a face at a time — $name', (frame) => {
    it('a wedge (a 22° dihedral): every order of its five faces, each either way, and random edge orders', () => {
        // The floor edge drawn at the foot of the slope projects onto the
        // slope's side edge: the fan sort used to thread it into the slope.
        const next = seeded(22);
        const orders: Edge[][] = permutations([0, 1, 2, 3, 4]).flatMap((perm) => [
            faceLoopOrder(WEDGE.faces, perm, perm.map(() => true)),
            faceLoopOrder(WEDGE.faces, perm, perm.map(() => next() < 0.5)),
        ]);
        for (let k = 0; k < 60; k++) orders.push(randomEdgeOrder(WEDGE, next));
        expect(misses(WEDGE, orders, frame)).toEqual([]);
    }, 300_000);

    it('an octahedron (four faces at a corner): face orders that grow it edge to edge', () => {
        // 200 of the 8640 orders in which every face shares an edge with one
        // drawn before it. The upper half drawn first closes its equator as
        // a provisional lid, which goes when the lower half closes round it.
        const grows = permutations([0, 1, 2, 3, 4, 5, 6, 7]).filter((p) => growsByEdges(OCTAHEDRON, p));
        const next = seeded(8);
        const orders = Array.from({ length: 200 }, () => {
            const perm = grows[Math.floor(next() * grows.length)];
            return faceLoopOrder(OCTAHEDRON.faces, perm, perm.map(() => next() < 0.5));
        });
        orders.push(faceLoopOrder(OCTAHEDRON.faces, [0, 1, 2, 3, 4, 5, 6, 7], [true, true, true, true, true, true, true, true]));
        expect(misses(OCTAHEDRON, orders, frame, sketchDrawSegment)).toEqual([]);
    }, 300_000);

    it('a hip roof drawn before its walls: the eaves lid goes when the house closes', () => {
        const roofs = permutations([0, 1, 2, 3]).filter((p) => growsByEdges(HIP_HOUSE, p));
        const orders = roofs.flatMap((roof) => [[4, 5, 6, 7, 8], [6, 4, 7, 5, 8]].flatMap((rest) => [true, false].map((fw) =>
            faceLoopOrder(HIP_HOUSE.faces, [...roof, ...rest], [...roof, ...rest].map(() => fw)))));
        expect(misses(HIP_HOUSE, orders, frame, sketchDrawSegment)).toEqual([]);
    }, 300_000);

    it('an L-shaped prism: two edge orders whose second side meets a sheet the first side just closed', () => {
        const orders: Edge[][] = [
            [[9, 8], [9, 3], [4, 10], [7, 8], [4, 3], [0, 6], [5, 4], [5, 0], [10, 9], [11, 6], [3, 2], [7, 6], [0, 1], [1, 7], [2, 1], [2, 8], [11, 10], [5, 11]],
            [[9, 10], [1, 0], [3, 2], [10, 11], [5, 11], [4, 10], [2, 1], [3, 9], [7, 6], [8, 9], [5, 4], [8, 2], [4, 3], [8, 7], [1, 7], [0, 6], [0, 5], [6, 11]],
        ];
        expect(misses(L_PRISM, orders, frame)).toEqual([]);
    }, 300_000);
});

describe.each(FRAMES)('provisional lids — $name', (frame) => {
    const at = (m: HalfEdgeMesh, p: readonly number[]) => {
        const w = new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m);
        let best = [...m.vertices.values()][0];
        for (const v of m.vertices.values()) if (v.position.distanceToSquared(w) < best.position.distanceToSquared(w)) best = v;
        return best;
    };

    it('the last face of a tetrahedron is a lid; the top of a box closed over its walls is not', () => {
        const tet = drawSolid(TET, [[0, 1], [1, 2], [2, 0], [0, 3], [1, 3], [2, 3]], frame).mesh;
        expect([...tet.faces.values()].filter((f) => f.lid)).toHaveLength(1);
        const box = drawSolid(BOX, faceLoopOrder(BOX.faces, [0, 2, 3, 4, 5, 1], [true, true, true, true, true, true]), frame).mesh;
        expect(box.faces.size).toBe(6);
        expect([...box.faces.values()].filter((f) => f.lid)).toHaveLength(0);
    });

    it('a lid survives a save and load, stays while the walls are drawn under it, and goes with the floor', () => {
        const roof = faceLoopOrder(HIP_HOUSE.faces, [0, 1, 2, 3], [true, true, true, true]);
        const drawn = drawSolid(HIP_HOUSE, roof, frame).mesh;
        expect(drawn.faces.size).toBe(5);
        const lid = [...drawn.faces.values()].find((f) => f.lid);
        expect(lid && drawn.getFaceVertices(lid, 'outer')).toHaveLength(4);
        const m = new HalfEdgeMesh();
        m.fromJSON(JSON.parse(JSON.stringify(drawn.toJSON())));
        expect([...m.faces.values()].filter((f) => f.lid)).toHaveLength(1);
        const id = [...m.faces.values()].find((f) => f.lid)!.id;
        for (const [a, b] of faceLoopOrder(HIP_HOUSE.faces, [4, 5, 6, 7, 8], [true, true, true, true, true])) {
            expect(m.faces.has(id)).toBe(true);
            const from = at(m, HIP_HOUSE.points[a]), to = at(m, HIP_HOUSE.points[b]);
            if (!m.findHalfEdge(from, to)) sketchDrawSegment(m, from, to);
            if (m.faces.size === 9) break;
        }
        expect(m.faces.size).toBe(9);
        expect([...m.faces.values()].filter((f) => f.lid)).toHaveLength(0);
        expect(validateMesh(m, '+1', CLOSED_STRICT)).toEqual([]);
    });
});

describe.each(FRAMES)('a loop meeting a solid only at a corner stays lines (ADR-110 ruling 5) — $name', (frame) => {
    // The open-fan sort's shallow-wire rule (a wire off a face's plane by
    // less than 30°, projecting into its sector, goes in the gap) is for an
    // open flat fan. At a solid's corner the chord "normal" is no face's
    // plane and there is no gap; applied there, it threaded a triangle
    // hanging off the corner into the box top and closed one face through
    // the corner twice (box top + triangle), validator-clean.
    const k = frame.m.getMaxScaleOnAxis();
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(frame.m);
    const box = () => {
        const m = new HalfEdgeMesh();
        addOrientedCuboidShell(m, [P(0, 0, 0), P(2, 0, 0), P(2, 2, 0), P(0, 2, 0)], 2 * k);
        return m;
    };
    const triangles: [string, Vector3[]][] = [
        ['steep', [P(2, 2, 2), P(3, 3, 3), P(2, 3, 3)]],
        ['shallow', [P(2, 2, 2), P(3, 2.4, 2.5), P(3, 3, 2.3)]],
        ['along the top', [P(2, 2, 2), P(3, 2.5, 2.4), P(2.5, 3, 2.4)]],
    ];
    for (const [label, tri] of triangles) {
        for (const route of ['sketchDrawSegment', 'kernelLine'] as const) {
            it(`${label}, through ${route}`, () => {
                const m = box();
                for (let i = 0; i < 3; i++) {
                    const a = resolveDrawVertex(m, tri[i]);
                    const b = resolveDrawVertex(m, tri[(i + 1) % 3]);
                    if (route === 'sketchDrawSegment') sketchDrawSegment(m, a, b);
                    else kernelLine(m, a, b);
                }
                expect(m.faces.size).toBe(6);
                expect(m.vertices.size).toBe(10);
                expect(validateMesh(m, '+1', { ...OPEN_STRICT, checkPinchedLoops: true, checkRadialRing: true })).toEqual([]);
            });
        }
    }
});

describe.each(FRAMES)('the outline rule still refuses an outline — $name', (frame) => {
    const at = (m: HalfEdgeMesh, x: number, y: number, z: number) =>
        m.addVertex(new Vector3(x, y, z).applyMatrix4(frame.m));

    it('a flat sheet of two triangles gets no face on its back, in any draw order', () => {
        const edges: Edge[] = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2]];
        for (const perm of permutations([0, 1, 2, 3, 4])) {
            const m = new HalfEdgeMesh();
            const v = [at(m, 0, 0, 0), at(m, 3, 0, 0), at(m, 3, 2, 0), at(m, 0, 2, 0)];
            for (const i of perm) kernelLine(m, v[edges[i][0]], v[edges[i][1]]);
            expect(m.faces.size).toBe(2);
            expect(validateMesh(m, undefined, OPEN_STRICT)).toEqual([]);
        }
    }, 300_000);

    it('a folded sheet (two triangles on a hinge) gets no skew face over its outline', () => {
        // The outline 0-1-3-2 is not flat, so it keeps the angle test.
        const edges: Edge[] = [[0, 1], [1, 2], [2, 0], [1, 3], [3, 2]];
        for (const perm of permutations([0, 1, 2, 3, 4])) {
            const m = new HalfEdgeMesh();
            const v = [at(m, 0, 0, 0), at(m, 2, 0, 0), at(m, 1, 2, 0), at(m, 2.5, 1.5, 1.8)];
            for (const i of perm) kernelLine(m, v[edges[i][0]], v[edges[i][1]]);
            expect(m.faces.size).toBe(2);
            expect(validateMesh(m, undefined, OPEN_STRICT)).toEqual([]);
        }
    }, 300_000);

    it('a pyramid drawn sides first gets its base: the base edges close it', () => {
        // Steep sides: every side meets the base under 84°.
        const m = new HalfEdgeMesh();
        const v = [at(m, 0, 0, 0), at(m, 2, 0, 0), at(m, 2, 2, 0), at(m, 0, 2, 0), at(m, 1, 1, 4)];
        for (const [a, b] of [[0, 4], [1, 4], [2, 4], [3, 4], [0, 1], [1, 2], [2, 3], [3, 0]] as Edge[]) {
            kernelLine(m, v[a], v[b]);
        }
        expect(m.faces.size).toBe(5);
        expect(validateMesh(m, '+1', CLOSED_STRICT)).toEqual([]);
    });
});

describe.each(FRAMES)('turning a free sheet over — $name', (frame) => {
    const P = (x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(frame.m);

    it('a sheet of two faces with a wire at a corner keeps every ring and loop', () => {
        const m = new HalfEdgeMesh();
        const v = [P(0, 0, 0), P(3, 0, 0), P(3, 2, 0), P(0, 2, 0), P(0, 2, 2), P(3, 0, 2)].map((p) => m.addVertex(p));
        for (const [a, b] of [[0, 1], [1, 2], [2, 3], [3, 0], [0, 2], [3, 4], [1, 5]] as Edge[]) {
            kernelLine(m, v[a], v[b]);
        }
        const faces = [...m.faces.values()];
        expect(faces).toHaveLength(2);
        const normals = faces.map((f) => m.computePathNormal(m.getFaceVertices(f, 'outer')));
        expect(reverseFreeSheet(m, faces[0])).toBe(true);
        faces.forEach((f, i) => {
            expect(m.computePathNormal(m.getFaceVertices(f, 'outer')).dot(normals[i])).toBeLessThan(-0.99);
        });
        expect(validateMesh(m, undefined, { ...OPEN_STRICT, checkRotationRing: true })).toEqual([]);
        // And back.
        expect(reverseFreeSheet(m, faces[1])).toBe(true);
        expect(validateMesh(m, undefined, { ...OPEN_STRICT, checkRotationRing: true })).toEqual([]);
    });

    it('one of two triangles touching at a corner (a bowtie) is turned over alone on request, in place at the corner', () => {
        const m = new HalfEdgeMesh();
        const v = [P(0, 0, 0), P(2, 1, 0), P(2, -1, 0), P(-2, 1, 0.5), P(-2, -1, 0.5)].map((p) => m.addVertex(p));
        for (const [a, b] of [[0, 1], [1, 2], [2, 0], [0, 3], [3, 4], [4, 0]] as Edge[]) {
            kernelLine(m, v[a], v[b]);
        }
        const faces = [...m.faces.values()];
        expect(faces).toHaveLength(2);
        const normals = faces.map((f) => m.computePathNormal(m.getFaceVertices(f, 'outer')));
        // Only on request (closing a loop, `SheetReorientation.ts`): by
        // default a sheet meeting another face at a corner stays as it is.
        const before = JSON.stringify(m.toJSON());
        expect(reverseFreeSheet(m, faces[0])).toBe(false);
        expect(JSON.stringify(m.toJSON())).toBe(before);
        const strict = { ...OPEN_STRICT, checkRotationRing: true };
        expect(reverseFreeSheet(m, faces[0], true)).toBe(true);
        expect(m.computePathNormal(m.getFaceVertices(faces[0], 'outer')).dot(normals[0])).toBeLessThan(-0.99);
        expect(m.computePathNormal(m.getFaceVertices(faces[1], 'outer')).dot(normals[1])).toBeGreaterThan(0.99);
        expect(validateMesh(m, undefined, strict)).toEqual([]);
        expect(reverseFreeSheet(m, faces[1], true)).toBe(true);
        expect(reverseFreeSheet(m, faces[0], true)).toBe(true);
        expect(validateMesh(m, undefined, strict)).toEqual([]);
    });

    it('a triangle touching a sheet of two faces at a corner is turned over, and the sheet with it back', () => {
        // The sheet's edges at the corner are three in a row (two faces on
        // a hinge), the triangle's two: each is one run of the ring.
        const m = new HalfEdgeMesh();
        const v = [P(0, 0, 0), P(2, 1, 0), P(2, -1, 0), P(-2, 1, 0.5), P(-2, -1, 0.5), P(1, 0, 2)].map((p) => m.addVertex(p));
        for (const [a, b] of [[0, 1], [1, 2], [2, 0], [0, 3], [3, 4], [4, 0], [0, 5], [5, 1]] as Edge[]) {
            kernelLine(m, v[a], v[b]);
        }
        expect(m.faces.size).toBe(3);
        const strict = { ...OPEN_STRICT, checkRotationRing: true };
        expect(validateMesh(m, undefined, strict)).toEqual([]);
        const lone = [...m.faces.values()].find((f) => m.getFaceVertices(f).includes(v[3]))!;
        const hinged = [...m.faces.values()].find((f) => f !== lone)!;
        expect(reverseFreeSheet(m, lone, true)).toBe(true);
        expect(validateMesh(m, undefined, strict)).toEqual([]);
        expect(reverseFreeSheet(m, hinged, true)).toBe(true);
        expect(validateMesh(m, undefined, strict)).toEqual([]);
    });

    it('a closed shell touching nothing is turned over whole', () => {
        const m = new HalfEdgeMesh();
        const k = frame.m.getMaxScaleOnAxis();
        const lo = P(0, 0, 0);
        addCuboidShell(m, { min: lo, max: lo.clone().add(new Vector3(2 * k, k, k)) });
        expect(validateMesh(m, '+1', CLOSED_STRICT)).toEqual([]);
        expect(reverseFreeSheet(m, [...m.faces.values()][0])).toBe(true);
        expect(validateMesh(m, '-1', { ...CLOSED_STRICT, checkRotationRing: true })).toEqual([]);
    });
});

describe.each(FRAMES)('a draw that closes a shell orients only that shell — $name', (frame) => {
    const natural: Edge[] = [
        [0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7],
        [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9],
    ];

    it('a house drawn inside a closed box is left as drawn (two overlapping shells)', () => {
        const m = new HalfEdgeMesh();
        const corners = HOUSE.points.map((p) => new Vector3(p[0], p[1], p[2]).applyMatrix4(frame.m));
        const lo = new Vector3(Infinity, Infinity, Infinity);
        const hi = new Vector3(-Infinity, -Infinity, -Infinity);
        for (const c of corners) { lo.min(c); hi.max(c); }
        const pad = hi.clone().sub(lo).multiplyScalar(0.5);
        addCuboidShell(m, { min: lo.clone().sub(pad), max: hi.clone().add(pad) });
        const vs = corners.map((c) => m.addVertex(c));
        for (const [a, b] of natural) kernelLine(m, vs[a], vs[b]);
        expect(m.faces.size).toBe(13);
        // The house closed inside out (as drawn) and stays that way: the
        // two shells' signed volumes cancel part of each other.
        const alone = drawSolid(HOUSE, natural, frame).mesh;
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: lo.clone().sub(pad), max: hi.clone().add(pad) });
        const vol = (mesh: HalfEdgeMesh) => signedVolume(mesh);
        expect(vol(m)).toBeCloseTo(vol(box) - vol(alone), 3);
    });

    it('a line drawn across a face of a shell already closed inside out does not turn it over', () => {
        const m = new HalfEdgeMesh();
        const lo = P3(frame, 0, 0, 0);
        const hi = P3(frame, 0, 0, 0).add(new Vector3(2, 2, 2).multiplyScalar(frame.m.getMaxScaleOnAxis()));
        addCuboidShell(m, { min: lo, max: hi }, { reverseWinding: true });
        const before = signedVolume(m);
        expect(before).toBeLessThan(0);
        const top = [...m.faces.values()].find((f) => m.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.z - hi.z) < 1e-9))!;
        const [p, , r] = m.getFaceVertices(top, 'outer');
        kernelLine(m, p, r);
        expect(m.faces.size).toBe(7);
        expect(signedVolume(m)).toBeCloseTo(before, 6);
    });
});

function P3(frame: Frame, x: number, y: number, z: number): Vector3 {
    return new Vector3(x, y, z).applyMatrix4(frame.m);
}

/** Corner-fan signed volume of every face (a polyhedral mesh). */
function signedVolume(m: HalfEdgeMesh): number {
    let v6 = 0;
    for (const f of m.faces.values()) {
        const p = m.getFaceVertices(f, 'outer').map((v) => v.position);
        for (let i = 1; i + 1 < p.length; i++) v6 += p[0].dot(p[i].clone().cross(p[i + 1]));
    }
    return v6 / 6;
}
