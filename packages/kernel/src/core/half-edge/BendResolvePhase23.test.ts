/**
 * ADR-100 Phases 2 and 3 — the re-solve past Phase 1, on the
 * decision of 2026-10-17: a corner of more than three faces stays
 * one point where it can and splits where it cannot (Q4, "split and
 * weld"), an edge that would shrink to nothing welds (Q4), coplanar faces
 * asked to part release one more ring and no more (Q5, "one ring"), and
 * a face with a hole changes plane with its hole (D5).
 *
 * Every case runs in the three frames of `PlaneResolve.testutil`, and
 * every result is put on the mesh (the topology first, then the
 * positions) and checked: every face flat with straight edges, every
 * face the solve did not release in its old plane, the counts as the
 * Euler operator says, and `validateMesh` clean.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { FRAMES, P, box, type Frame } from './PlaneResolve.testutil';
import { D, bossedBox, holedBox, pieceSheet, roofedBox, splitEll, toLocal, vertexAt } from './BendResolve.testutil';
import { validateMesh } from './MeshValidator';
import { planarStraightNormal } from './PlaneResolve';
import { resolveBend, resolveMoveBend, type MoveBendResult } from './BendResolve';
import { applyBendEdits } from './BendEdits';

type Resolved = Extract<MoveBendResult, { kind: 'resolved' }>;

const counts = (m: HalfEdgeMesh): [number, number, number] => [m.vertices.size, m.halfEdges.size / 2, m.faces.size];
const snapshot = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

function expectResolved(r: MoveBendResult): Resolved {
    if (r.kind !== 'resolved') {
        throw new Error(`expected a re-solve, got ${r.kind}${r.kind === 'refused' ? ` (${r.rejection.reason})` : ''}`);
    }
    return r;
}

/** Old planes of every face, by id. */
function planesOf(m: HalfEdgeMesh): Map<string, { n: Vector3; c: number }> {
    const out = new Map<string, { n: Vector3; c: number }>();
    for (const face of m.faces.values()) {
        const vs = m.getFaceVertices(face, 'outer');
        const n = m.computePathNormal(vs).normalize();
        out.set(face.id, { n, c: n.dot(vs[0].position) });
    }
    return out;
}

/**
 * Make the answer on the mesh and check it. `delta` is the change in
 * (V, E, F) the splits and welds make.
 */
function applyAndCheck(
    m: HalfEdgeMesh,
    f: Frame,
    r: Resolved,
    delta: [number, number, number] = [0, 0, 0],
    sign: '+1' | null = '+1',
): void {
    const before = planesOf(m);
    const size = counts(m);
    applyBendEdits(m, r);
    for (const [id, p] of r.positions) m.vertices.get(id)?.position.copy(p);
    const changed = new Set([...r.freeFaceIds, ...r.carriedFaceIds]);
    const tol = 1e-9 * f.s * 400;
    for (const face of m.faces.values()) {
        expect(planarStraightNormal(m, face), `face ${face.id} is flat`).not.toBeNull();
        if (changed.has(face.id)) continue;
        const p = before.get(face.id)!;
        for (const v of m.getFaceVertices(face, 'all')) {
            expect(Math.abs(p.n.dot(v.position) - p.c), `face ${face.id} keeps its plane`).toBeLessThan(tol);
        }
    }
    expect(counts(m)).toEqual(size.map((x, i) => x + delta[i]));
    expect(sign ? validateMesh(m, sign, { checkCoplanarFold: true }) : validateMesh(m)).toEqual([]);
}

const near = (f: Frame, p: Vector3, x: number, y: number, z: number): void => {
    const q = toLocal(f, p);
    expect(q.x).toBeCloseTo(x, 9);
    expect(q.y).toBeCloseTo(y, 9);
    expect(q.z).toBeCloseTo(z, 9);
};

/** Where a turn of `angle` about the local axis through local `pivot` takes `ids`. */
function turned(m: HalfEdgeMesh, f: Frame, ids: string[], pivot: [number, number, number], axis: Vector3, angle: number): Map<string, Vector3> {
    const local = new Matrix4().makeTranslation(...pivot)
        .multiply(new Matrix4().makeRotationAxis(axis.clone().normalize(), angle))
        .multiply(new Matrix4().makeTranslation(-pivot[0], -pivot[1], -pivot[2]));
    const out = new Map<string, Vector3>();
    for (const id of ids) {
        const q = toLocal(f, m.vertices.get(id)!.position).applyMatrix4(local);
        out.set(id, P(f, q.x, q.y, q.z));
    }
    return out;
}

describe.each(FRAMES)('ADR-100 Phases 2 and 3 — $name', (f) => {
    describe('Phase 2: a corner of four faces stays one point', () => {
        it('the side under a pyramid roof leans about its top corners, which hold', () => {
            const m = roofedBox(f);
            const r = expectResolved(resolveMoveBend(m, [vertexAt(m, f, 1, 1, 0).id], D(f, 0.3, 0, 0)));
            expect(r.splits).toBeUndefined();
            // The roof's planes meet at the top corners, so the side
            // passes through them: they do not move, and the bottom edge
            // of the side goes out with the corner.
            const top = [vertexAt(m, f, 1, 1, 1), vertexAt(m, f, 1, -1, 1)];
            for (const v of top) expect(r.positions.has(v.id)).toBe(false);
            near(f, r.positions.get(vertexAt(m, f, 1, -1, 0).id)!, 1.3, -1, 0);
            applyAndCheck(m, f, r);
        });
    });

    describe('Phase 2: one more ring, then a refusal (decision 2026-10-17, Q5)', () => {
        it('a half of a flat top lifted: the coplanar half beside it is released and ramps down to its far edge', () => {
            const m = splitEll(f);
            const ids = [vertexAt(m, f, 0, 0, 1).id, vertexAt(m, f, 1, 3, 1).id, vertexAt(m, f, 0, 3, 1).id];
            const r = expectResolved(resolveMoveBend(m, ids, D(f, 0, 0, 0.3)));
            expect(r.grownFaceIds).toHaveLength(1);
            // The corners the two halves share rise with the lifted half;
            // the far corners of the released half hold.
            near(f, r.positions.get(vertexAt(m, f, 1, 0, 1).id)!, 1, 0, 1.3);
            near(f, r.positions.get(vertexAt(m, f, 1, 1, 1).id)!, 1, 1, 1.3);
            expect(r.positions.has(vertexAt(m, f, 3, 0, 1).id)).toBe(false);
            expect(r.positions.has(vertexAt(m, f, 3, 1, 1).id)).toBe(false);
            applyAndCheck(m, f, r);
        });

        // The pentagon of a flat sheet raised (its three corners off the
        // shared edge lifted): the face beside it is released.
        const raise = (m: HalfEdgeMesh) => [[-0.5, 1], [0, 0], [0, 2]].map(([x, y]) => vertexAt(m, f, x, y, 0).id);

        it('a sheet\'s pentagon raised: the face beside it is released and leans to meet it; its free far corners move', () => {
            const m = pieceSheet(f, false);
            expect(validateMesh(m)).toEqual([]);
            const r = expectResolved(resolveMoveBend(m, raise(m), D(f, 0, 0, 0.3)));
            expect(r.grownFaceIds).toHaveLength(1);
            near(f, r.positions.get(vertexAt(m, f, 1, 0, 0).id)!, 1, 0, 0.3);
            near(f, r.positions.get(vertexAt(m, f, 1, 2, 0).id)!, 1, 2, 0.3);
            applyAndCheck(m, f, r, [0, 0, 0], null);
        });

        it('a third coplanar face beyond the released one is not released: it holds its plane and its corners slide in it', () => {
            const m = pieceSheet(f, true);
            expect(validateMesh(m)).toEqual([]);
            const r = expectResolved(resolveMoveBend(m, raise(m), D(f, 0, 0, 0.3)));
            expect(r.grownFaceIds).toHaveLength(1);
            expect(r.freeFaceIds).toHaveLength(2);
            applyAndCheck(m, f, r, [0, 0, 0], null);
        });
    });

    describe('Phase 2: a face with a hole changes plane with its hole (D5)', () => {
        it('a box top with a square on it: the square turns with the top, about the line where the planes meet', () => {
            const m = holedBox(f);
            const r = expectResolved(resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, 0.3)));
            const island = vertexAt(m, f, -0.5, -0.5, 1);
            const corner = vertexAt(m, f, 0.5, 0.5, 1);
            expect(r.positions.has(corner.id)).toBe(true);
            // The square's corners keep their distances (a rotation).
            const a = r.positions.get(corner.id)!;
            const b = r.positions.get(island.id) ?? island.position;
            expect(a.distanceTo(b)).toBeCloseTo(corner.position.distanceTo(island.position), 9);
            applyAndCheck(m, f, r);
        });

        it.each([0.25, -0.25])('a boss or pocket (height %s) held by nothing else rides its face rigidly (2026-11-28)', (height) => {
            const m = bossedBox(f, height);
            expect(validateMesh(m, '+1')).toEqual([]);
            const pristine = snapshot(m);
            const r = resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, 0.3));
            expect(snapshot(m)).toBe(pristine);
            expect(r.kind).toBe('resolved');
            if (r.kind !== 'resolved') return;
            // The eight corners of the boss keep every distance between them.
            const boss = [...m.vertices.values()].filter((v) => {
                const p = toLocal(f, v.position);
                return Math.abs(p.x) < 0.75 && Math.abs(p.y) < 0.75;
            });
            expect(boss).toHaveLength(8);
            for (const a of boss) {
                for (const b of boss) {
                    const now = (r.positions.get(a.id) ?? a.position).distanceTo(r.positions.get(b.id) ?? b.position);
                    expect(now).toBeCloseTo(a.position.distanceTo(b.position), 9);
                }
            }
            applyAndCheck(m, f, r);
        });

        it('a boss whose corner the gesture also takes cannot ride: holed-face, the mesh untouched', () => {
            const m = bossedBox(f);
            const pristine = snapshot(m);
            const r = resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id, vertexAt(m, f, 0.5, 0.5, 1.25).id], D(f, 0, 0, 0.3));
            expect(r.kind === 'refused' && r.rejection.reason).toBe('holed-face');
            expect(snapshot(m)).toBe(pristine);
        });
    });

    describe('Phase 3: split (decision 2026-10-17, Q4)', () => {
        it('the bottom edge of a side under a pyramid roof turned in plan: each top corner splits into two of three planes', () => {
            const m = roofedBox(f);
            const ids = [vertexAt(m, f, 1, 1, 0).id, vertexAt(m, f, 1, -1, 0).id];
            const targets = turned(m, f, ids, [1, 0, 0], new Vector3(0, 0, 1), 0.2);
            const r = expectResolved(resolveBend(m, targets));
            expect(r.splits).toHaveLength(2);
            const roof = [vertexAt(m, f, 1, 1, 1), vertexAt(m, f, 1, -1, 1)].map((v) => v.id).sort();
            expect(r.splits!.map((s) => s.vertexId).sort()).toEqual(roof);
            // One more vertex and one more edge per split; no face is made or lost.
            applyAndCheck(m, f, r, [2, 2, 0]);
        });

        it('turned the other way: the other pair of faces gains the edge', () => {
            const m = roofedBox(f);
            const ids = [vertexAt(m, f, 1, 1, 0).id, vertexAt(m, f, 1, -1, 0).id];
            const ccw = expectResolved(resolveBend(m, turned(m, f, ids, [1, 0, 0], new Vector3(0, 0, 1), 0.2)));
            const cw = expectResolved(resolveBend(m, turned(m, f, ids, [1, 0, 0], new Vector3(0, 0, 1), -0.2)));
            const pairs = (r: Resolved) => r.splits!.map((s) => [...s.faceIds].sort().join('+')).sort();
            expect(pairs(ccw)).not.toEqual(pairs(cw));
            applyAndCheck(m, f, cw, [2, 2, 0]);
        });

        it('too far for a split either way: needs-new-edge, the mesh untouched', () => {
            const m = roofedBox(f);
            const pristine = snapshot(m);
            const ids = [vertexAt(m, f, 1, 1, 0).id, vertexAt(m, f, 1, -1, 0).id];
            const r = resolveBend(m, turned(m, f, ids, [1, 0, 0], new Vector3(0, 0, 1), 1.2));
            expect(r.kind === 'refused' && r.rejection.reason).toBe('needs-new-edge');
            expect(snapshot(m)).toBe(pristine);
        });
    });

    describe('Phase 3: weld (decision 2026-10-17, Q4)', () => {
        it('a box corner pushed down onto the bottom of its own edge: the edge closes up and its ends join', () => {
            const m = box(f);
            const moved = vertexAt(m, f, 1, 1, 1);
            const below = vertexAt(m, f, 1, 1, 0);
            const r = expectResolved(resolveMoveBend(m, [moved.id], D(f, 0, 0, -1)));
            expect(r.welds).toEqual([{ keepId: moved.id, dropId: below.id }]);
            expect(r.positions.has(below.id)).toBe(false);
            near(f, r.positions.get(moved.id)!, 1, 1, 0);
            // One vertex and one edge fewer; the two sides on the edge are triangles.
            applyAndCheck(m, f, r, [-1, -1, 0]);
            const triangles = [...m.faces.values()].filter((face) => m.getFaceVertices(face, 'outer').length === 3);
            expect(triangles).toHaveLength(2);
            for (const face of triangles) expect(face.surface.kind).toBe('planar');
        });

        it('pushed past it, the edge would turn round: still refused', () => {
            const m = box(f);
            const r = resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, -1.5));
            expect(r.kind === 'refused' && r.rejection.reason).toBe('edge-collapses');
        });

        it('a bottom corner under a pyramid roof pushed up onto the top: the edge closes up into the corner of four faces', () => {
            const m = roofedBox(f);
            const moved = vertexAt(m, f, 1, 1, 0);
            const above = vertexAt(m, f, 1, 1, 1);
            const r = expectResolved(resolveMoveBend(m, [moved.id], D(f, 0, 0, 1)));
            expect(r.welds).toEqual([{ keepId: moved.id, dropId: above.id }]);
            applyAndCheck(m, f, r, [-1, -1, 0]);
        });

        it('an edge of two triangles cannot weld (each would lose its area): edge-collapses, the mesh untouched', () => {
            const m = roofedBox(f);
            const pristine = snapshot(m);
            // A top corner pushed up its hip onto the apex.
            const r = resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, -1, -1, 1));
            expect(r.kind === 'refused' && r.rejection.reason).toBe('edge-collapses');
            expect(snapshot(m)).toBe(pristine);
        });
    });

    it('is deterministic: the same splits, welds and positions every time', () => {
        const m = roofedBox(f);
        const ids = [vertexAt(m, f, 1, 1, 0).id, vertexAt(m, f, 1, -1, 0).id];
        const targets = turned(m, f, ids, [1, 0, 0], new Vector3(0, 0, 1), 0.2);
        const first = JSON.stringify(resolveBend(m, targets));
        for (let i = 0; i < 20; i++) expect(JSON.stringify(resolveBend(m, targets))).toBe(first);
    });
});
