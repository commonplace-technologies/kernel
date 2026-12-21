import { describe, expect, it } from 'vitest';
import { RigidFoldSolver } from './RigidFoldSolver';
import { MOUNTAIN_SIGN, readFoldSheet } from './FoldSheet';
import { singleVertex, drawPattern, halvedSquare, miuraSheet, type PatternFixture } from './FoldSheet.testutil';

const deg = (d: number) => (d * Math.PI) / 180;

/** Every panel's edges keep their lengths and every panel stays flat. */
function expectRigid(f: PatternFixture, positions: Float64Array): void {
    const { sheet } = f;
    const p0 = sheet.positions;
    const len = (p: Float64Array, a: number, b: number) =>
        Math.hypot(p[b * 3] - p[a * 3], p[b * 3 + 1] - p[a * 3 + 1], p[b * 3 + 2] - p[a * 3 + 2]);
    for (const outline of sheet.panelVertices) {
        for (let i = 0; i < outline.length; i++) {
            for (let j = i + 1; j < outline.length; j++) {
                expect(len(positions, outline[i], outline[j])).toBeCloseTo(len(p0, outline[i], outline[j]), 9);
            }
        }
    }
}

describe('readFoldSheet', () => {
    it('reads a halved square: two panels, one crease, no interior vertex', () => {
        const { sheet } = halvedSquare();
        expect(sheet.panelIds).toHaveLength(2);
        expect(sheet.creases).toHaveLength(1);
        expect(sheet.interior).toHaveLength(0);
        expect(sheet.creases[0].angle0).toBeCloseTo(0, 12);
    });

    it('reads a degree-4 vertex as one interior vertex with its four creases in ring order', () => {
        const { sheet } = singleVertex();
        expect(sheet.interior).toHaveLength(1);
        expect(sheet.rings[0]).toHaveLength(4);
        // consecutive entries share the panel between them
        const ring = sheet.rings[0];
        for (let k = 0; k < ring.length; k++) {
            const c = sheet.creases[ring[k].crease];
            const next = sheet.creases[ring[(k + 1) % ring.length].crease];
            expect([c.out, c.in]).toContain(ring[k].after);
            expect([next.out, next.in]).toContain(ring[k].after);
        }
    });

    it('reads a 4 × 4 Miura sheet: 16 panels, 9 interior vertices', () => {
        const { sheet } = miuraSheet(4, 4);
        expect(sheet.panelIds).toHaveLength(16);
        expect(sheet.interior).toHaveLength(9);
        expect(sheet.creases).toHaveLength(24);
    });

    it('reads a sheet with a hole in it (an annulus of panels), which folds along a diagonal', () => {
        // Outer square with an inner square cut out, as four trapezoid panels.
        const f = drawPattern(
            [[-2, -2], [2, -2], [2, 2], [-2, 2], [-1, -1], [1, -1], [1, 1], [-1, 1]],
            [0, 1, 2, 3],
            [[0, 4], [1, 5], [2, 6], [3, 7], [4, 5], [5, 6], [6, 7], [7, 4]],
        );
        const ring = f.q.faceIds().filter((id) => {
            const face = f.q.face(id)!;
            return !face.outline.every((v) => [4, 5, 6, 7].some((i) => f.vertices[i].id === v));
        });
        const read = readFoldSheet(f.q, ring);
        // A hole is read, with the loop of creases round it.
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.sheet.holeLoops).toHaveLength(1);
        expect(read.sheet.holeLoops[0].entries).toHaveLength(4);
        // The miters at opposite corners lie on one diagonal: folding one,
        // the loop round the hole folds its partner with it and keeps the
        // other two flat.
        const { sheet } = read;
        const p = sheet.positions;
        const onDiagonal = (c: number) => Math.abs(p[sheet.creases[c].start * 3] - p[sheet.creases[c].start * 3 + 1]) < 1e-12;
        const first = sheet.creases.findIndex((_, c) => onDiagonal(c));
        const solver = new RigidFoldSolver(sheet);
        expect(solver.drive(new Map([[first, Math.PI / 4]])).outcome).toBe('reached');
        sheet.creases.forEach((_, c) => {
            expect(Math.abs(solver.angle(c))).toBeCloseTo(onDiagonal(c) ? Math.PI / 4 : 0, 9);
        });
        expect(solver.spread()).toBeLessThan(1e-9);
    });
});

describe('RigidFoldSolver', () => {
    it('folds a single crease to 90°, keeping both panels rigid', () => {
        const f = halvedSquare();
        const solver = new RigidFoldSolver(f.sheet);
        const result = solver.drive(new Map([[0, deg(90)]]));
        expect(result.outcome).toBe('reached');
        expect(solver.angle(0)).toBeCloseTo(deg(90), 12);
        const p = solver.positions();
        expectRigid(f, p);
        // The moving panel stands up: its far corners leave the plane by 1.
        const zs = Array.from({ length: p.length / 3 }, (_, i) => Math.abs(p[i * 3 + 2]));
        expect(Math.max(...zs)).toBeCloseTo(1, 9);
    });

    it('signs a mountain positive: the moved panel turns away from the front', () => {
        const f = halvedSquare();
        const solver = new RigidFoldSolver(f.sheet);
        solver.drive(new Map([[0, MOUNTAIN_SIGN * deg(30)]]));
        const p = solver.positions();
        const moving = f.sheet.panelVertices[f.sheet.creases[0].in === solver.ground ? f.sheet.creases[0].out : f.sheet.creases[0].in];
        const front = f.sheet.panelNormals[solver.ground * 3 + 2];
        for (const v of moving) expect(p[v * 3 + 2] * front).toBeLessThanOrEqual(1e-12);
        expect(Math.min(...moving.map((v) => p[v * 3 + 2] * front))).toBeLessThan(-0.1);
    });

    it('folds a flat-foldable degree-4 vertex with one freedom: opposite creases pair up, three share a sign', () => {
        const f = singleVertex();
        const solver = new RigidFoldSolver(f.sheet);
        // Flat, the three equations have rank 2 (every crease lies in one
        // plane): the vertex is at a bifurcation.
        expect(solver.degreesOfFreedom()).toBe(2);
        const [a, b, c, d] = f.sheet.rings[0].map((e) => e.crease);
        const result = solver.drive(new Map([[a, deg(60)]]));
        expect(result.outcome).toBe('reached');
        expect(result.residual).toBeLessThan(1e-10);
        // Opposite creases fold by the same amount (Huffman), and
        // Maekawa's three-to-one holds.
        expect(Math.abs(solver.angle(c))).toBeCloseTo(Math.abs(solver.angle(a)), 8);
        expect(Math.abs(solver.angle(d))).toBeCloseTo(Math.abs(solver.angle(b)), 8);
        const signs = [a, b, c, d].map((k) => Math.sign(solver.angle(k)));
        const positive = signs.filter((x) => x > 0).length;
        expect([1, 3]).toContain(positive);
        expect(solver.spread()).toBeLessThan(1e-9);
        expectRigid(f, solver.positions());
        expect(solver.degreesOfFreedom()).toBe(1);
    });

    it('folds a 4 × 4 Miura sheet as one mechanism when its marks ask for the Miura mode', () => {
        const f = miuraSheet(4, 4);
        const at = (i: number, j: number) => i * 5 + j;
        const index = new Map(f.vertices.map((v, k) => [v.id, k]));
        // Zig-zag columns alternate (even mountain); each straight row
        // alternates along its length, so every vertex is three to one.
        const prefer = Float64Array.from(f.sheet.creases, (c) => {
            const a = index.get(f.sheet.vertexIds[c.start])!, b = index.get(f.sheet.vertexIds[c.end])!;
            const [ia, ja, ib] = [Math.floor(a / 5), a % 5, Math.floor(b / 5)];
            const mountain = ia === ib ? ia % 2 === 0 : (Math.min(ia, ib) + ja) % 2 === 1;
            return mountain ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN;
        });
        const solver = new RigidFoldSolver(f.sheet);
        const driven = f.sheet.creases.findIndex((c) => {
            const ends = [index.get(f.sheet.vertexIds[c.start]), index.get(f.sheet.vertexIds[c.end])];
            return ends.includes(at(2, 1)) && ends.includes(at(2, 2));
        });
        const result = solver.drive(new Map([[driven, deg(120)]]), prefer);
        expect(result.outcome).toBe('reached');
        expect(solver.residualNorm()).toBeLessThan(1e-10);
        expect(solver.spread()).toBeLessThan(1e-8);
        expectRigid(f, solver.positions());
        expect(solver.degreesOfFreedom()).toBe(1);
        // Every crease moved, each the way its mark asks.
        for (let c = 0; c < f.sheet.creases.length; c++) {
            expect(Math.abs(solver.angle(c))).toBeGreaterThan(deg(5));
            expect(Math.sign(solver.angle(c))).toBe(Math.sign(prefer[c]));
        }
    });

    it('takes another branch from flat when nothing asks for one: a single zig-zag column folds', () => {
        const f = miuraSheet(4, 4);
        const index = new Map(f.vertices.map((v, k) => [v.id, k]));
        const solver = new RigidFoldSolver(f.sheet);
        const driven = f.sheet.creases.findIndex((c) => {
            const ends = [index.get(f.sheet.vertexIds[c.start]), index.get(f.sheet.vertexIds[c.end])];
            return ends.includes(11) && ends.includes(12);
        });
        expect(solver.drive(new Map([[driven, deg(120)]])).outcome).toBe('reached');
        expect(solver.residualNorm()).toBeLessThan(1e-10);
        const still = f.sheet.creases.filter((_, c) => Math.abs(solver.angle(c)) < 1e-9).length;
        expect(still).toBeGreaterThan(0);
    });

    it('reports a degree-3 interior vertex locked: it cannot fold rigidly', () => {
        // Three creases from the center of a triangle-ish sheet.
        const f = singleVertex([0, 120, 240]);
        const solver = new RigidFoldSolver(f.sheet);
        const result = solver.drive(new Map([[0, deg(20)]]));
        expect(result.outcome).toBe('locked');
        expect(Math.abs(solver.angle(0))).toBeLessThan(1e-4);
    });

    it('folds a marked Miura sheet half way and back to flat with the Fold slider drive', () => {
        const f = miuraSheet(4, 4);
        const index = new Map(f.vertices.map((v, k) => [v.id, k]));
        // Mark every crease on the model, both halves, as the crease verb does.
        for (const h of f.mesh.halfEdges.values()) {
            if (!h.twin || !h.face || !h.twin.face) continue;
            const a = index.get(h.twin.vertex.id)!, b = index.get(h.vertex.id)!;
            const [ia, ja, ib] = [Math.floor(a / 5), a % 5, Math.floor(b / 5)];
            const mountain = ia === ib ? ia % 2 === 0 : (Math.min(ia, ib) + ja) % 2 === 1;
            h.crease = { kind: mountain ? 'mountain' : 'valley' };
        }
        const read = readFoldSheet(f.q, f.q.faceIds());
        expect(read.ok).toBe(true);
        if (!read.ok) return;
        expect(read.sheet.creases.every((c) => c.mark)).toBe(true);
        const solver = new RigidFoldSolver(read.sheet);
        const half = solver.foldMarks(0.5);
        expect(half.outcome).toBe('reached');
        expect(solver.markProgress()).toBeCloseTo(0.5, 8);
        expect(solver.residualNorm()).toBeLessThan(1e-10);
        read.sheet.creases.forEach((c, i) => {
            expect(Math.sign(solver.angle(i))).toBe(c.mark!.kind === 'mountain' ? MOUNTAIN_SIGN : -MOUNTAIN_SIGN);
        });
        expectRigid(f, solver.positions());
        expect(solver.foldMarks(0).outcome).toBe('reached');
        for (let i = 0; i < read.sheet.creases.length; i++) expect(Math.abs(solver.angle(i))).toBeLessThan(1e-6);
    });
});

describe('RigidFoldSolver refuses settings and targets it cannot honor', () => {
    it('refuses an infinite or zero tolerance or step, and a ground that is not a panel', () => {
        const { sheet } = halvedSquare();
        for (const bad of [Infinity, NaN, 0, -1]) {
            expect(() => new RigidFoldSolver(sheet, { tolerance: bad })).toThrow(RangeError);
            expect(() => new RigidFoldSolver(sheet, { maxStep: bad })).toThrow(RangeError);
        }
        for (const ground of [-1, 2, 0.5]) expect(() => new RigidFoldSolver(sheet, { ground })).toThrow(RangeError);
        expect(() => new RigidFoldSolver(sheet, { ground: 1 })).not.toThrow();
    });

    it('refuses a target on no crease or at no finite angle', () => {
        const { sheet } = halvedSquare();
        const s = new RigidFoldSolver(sheet);
        expect(() => s.drive(new Map([[1, deg(30)]]))).toThrow(RangeError);
        expect(() => s.drive(new Map([[0, NaN]]))).toThrow(RangeError);
        expect(() => s.drive(new Map([[0, Infinity]]))).toThrow(RangeError);
        expect(s.drive(new Map([[0, deg(30)]])).outcome).toBe('reached');
    });
});

describe('RigidFoldSolver at contact', () => {
    it('slides along a contact without growing back into it at every step', () => {
        // A crease that may turn no more than 0.3° a step, as a panel
        // sliding along another at a hair's clearance is refused any
        // larger step: the drive goes on, at the step that fits. Doubling
        // back into the refused size after every step taken costs a
        // refusal (a projection, a Newton close and a check) per step.
        const f = halvedSquare();
        let last = 0;
        let refused = 0;
        let taken = 0;
        const solver = new RigidFoldSolver(f.sheet, {
            blocked: (s) => {
                const met = Math.abs(s.angle(0) - last) > deg(0.3);
                if (met) refused++;
                else { last = s.angle(0); taken++; }
                return met;
            },
        });
        const result = solver.drive(new Map([[0, deg(60)]]));
        expect(result.outcome).toBe('reached');
        expect(Math.abs(solver.angle(0))).toBeCloseTo(deg(60), 9);
        // Without the ceiling, refused ≈ taken.
        expect(refused).toBeLessThan(taken / 2);
    });
});
