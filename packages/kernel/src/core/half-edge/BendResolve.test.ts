/**
 * ADR-100 Phase 1 — a Move, a Rotate or a Scale that would bend a planar
 * face re-solves its neighbors.
 *
 * Every geometric case runs in three frames (the axis-aligned-fixture
 * blind spot): axis-aligned at the origin; rotated, tilted and
 * off-origin; and building scale (× 25, ≈ 350 units out). Expected values
 * are closed-form in the fixture's own frame, or independent properties
 * of the answer (planarity, the held planes, optimality against
 * perturbed planes); they are never read back from the solver.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { FRAMES, P, X, Y, Z, box, hex, neg, pick, round, type Frame } from './PlaneResolve.testutil';
import { D, bossedBox, house, roofedBox, sheet, toLocal, vertexAt } from './BendResolve.testutil';
import { validateMesh } from './MeshValidator';
import { planarStraightNormal } from './PlaneResolve';
import {
    fitPlaneThroughPinned,
    resolveBend,
    resolveMoveBend,
    type BendResolveRejectionReason,
    type MoveBendResult,
} from './BendResolve';

type Resolved = Extract<MoveBendResult, { kind: 'resolved' }>;

const snapshot = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());
const counts = (m: HalfEdgeMesh): [number, number, number] => [m.vertices.size, m.halfEdges.size / 2, m.faces.size];

interface PlaneRecord { n: Vector3; c: number }
const planesOf = (m: HalfEdgeMesh): Map<string, PlaneRecord> => {
    const out = new Map<string, PlaneRecord>();
    for (const face of m.faces.values()) {
        const vs = m.getFaceVertices(face, 'outer');
        const n = m.computePathNormal(vs).normalize();
        out.set(face.id, { n, c: n.dot(vs[0].position) });
    }
    return out;
};

function expectResolved(r: MoveBendResult): Resolved {
    if (r.kind !== 'resolved') {
        throw new Error(`expected a re-solve, got ${r.kind}${r.kind === 'refused' ? ` (${r.rejection.reason})` : ''}`);
    }
    return r;
}

/**
 * Put the answer on the mesh and check what every re-solve promises:
 * each face is still planar with straight edges, every face the solve
 * did not release or carry lies in its old plane, the counts are
 * unchanged and the mesh is valid.
 */
function applyAndCheck(m: HalfEdgeMesh, f: Frame, r: Resolved, sign: '+1' | null = '+1'): void {
    const before = planesOf(m);
    const size = counts(m);
    for (const [id, p] of r.positions) m.vertices.get(id)!.position.copy(p);
    const changed = new Set([...r.freeFaceIds, ...r.carriedFaceIds]);
    const tol = 1e-9 * f.s * 400;
    for (const face of m.faces.values()) {
        expect(planarStraightNormal(m, face), `face ${face.id} is flat`).not.toBeNull();
        if (changed.has(face.id)) continue;
        const p = before.get(face.id)!;
        for (const v of m.getFaceVertices(face, 'outer')) {
            expect(Math.abs(p.n.dot(v.position) - p.c)).toBeLessThan(tol);
        }
    }
    expect(counts(m)).toEqual(size);
    expect(sign ? validateMesh(m, sign, { checkCoplanarFold: true }) : validateMesh(m)).toEqual([]);
}

const localOf = (m: HalfEdgeMesh, f: Frame, r: Resolved, id: string): Vector3 =>
    toLocal(f, r.positions.get(id) ?? m.vertices.get(id)!.position);

describe.each(FRAMES)('resolveMoveBend — $name', (f) => {
    describe('a vertex operand: the faces it pulls out of plane lean, least change', () => {
        it('a box corner lifted straight up tilts the top; the closed form', () => {
            const m = box(f);
            const pristine = snapshot(m);
            const h = 0.3;
            const v = vertexAt(m, f, 1, 1, 1);
            const ids = {
                a: vertexAt(m, f, 1, -1, 1).id,
                b: vertexAt(m, f, -1, 1, 1).id,
                c: vertexAt(m, f, -1, -1, 1).id,
            };
            const r = expectResolved(resolveMoveBend(m, [v.id], D(f, 0, 0, h)));
            expect(snapshot(m)).toBe(pristine);
            expect(r.operand).toBe('vertex');
            // Only the top leaves its plane: the two sides through the
            // corner contain the lift direction and hold.
            expect(r.freeFaceIds).toEqual([pick(m, f, Z).id]);
            expect(r.bentFaceIds).toEqual([pick(m, f, Z).id]);

            // The top's new plane passes through the lifted corner
            // (1, 1, 1 + h). The other corners slide on their vertical
            // edges (the sides hold), by za, zb, zc with zc = za + zb − h
            // (one plane). Least motion minimizes za² + zb² + zc²:
            // za = zb = h/3 and zc = −h/3.
            const want = { a: [1, -1, 1 + h / 3], b: [-1, 1, 1 + h / 3], c: [-1, -1, 1 - h / 3] };
            for (const key of ['a', 'b', 'c'] as const) {
                expect(localOf(m, f, r, ids[key]).distanceTo(new Vector3(...want[key]))).toBeLessThan(1e-9);
            }
            expect(localOf(m, f, r, v.id).distanceTo(new Vector3(1, 1, 1 + h))).toBeLessThan(1e-9);
            expect(r.positions.size).toBe(4);
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([8, 12, 6]);
        });

        it('the answer is linear in the lift, and holds until the far corner reaches the bottom', () => {
            const m = box(f);
            const v = vertexAt(m, f, 1, 1, 1);
            const far = vertexAt(m, f, -1, -1, 1);
            const at = (h: number) => expectResolved(resolveMoveBend(m, [v.id], D(f, 0, 0, h)));
            const one = at(0.4);
            const two = at(0.8);
            for (const [id, p] of one.positions) {
                const origin = m.vertices.get(id)!.position;
                const twice = origin.clone().addScaledVector(p.clone().sub(origin), 2);
                expect(two.positions.get(id)!.distanceTo(twice)).toBeLessThan(1e-9 * f.s);
            }
            // A lift of more than the box's own height still re-solves:
            // the far corner has come down 2.5 / 3 of the way.
            const tall = at(2.5);
            expect(toLocal(f, tall.positions.get(far.id)!).z).toBeCloseTo(1 - 2.5 / 3, 9);
            applyAndCheck(m, f, tall);
            // At a lift of 3 the far corner meets the bottom: its edge is gone.
            const m2 = box(f);
            const past = resolveMoveBend(m2, [vertexAt(m2, f, 1, 1, 1).id], D(f, 0, 0, 3.5));
            expect(past.kind === 'refused' && past.rejection.reason).toBe('edge-collapses');
        });

        it('a box corner dragged off all three of its faces: each leans, and no nearby plane does better', () => {
            const m = box(f);
            const v = vertexAt(m, f, 1, 1, 1);
            const d = D(f, 0.2, -0.1, 0.3);
            const target = v.position.clone().add(d);
            // Each free face's other corners, where they were, and its old normal.
            const others = new Map<string, Vector3[]>();
            const oldNormal = new Map<string, Vector3>();
            for (const face of m.faces.values()) {
                const loop = m.getFaceVertices(face, 'outer');
                if (!loop.includes(v)) continue;
                others.set(face.id, loop.filter((x) => x !== v).map((x) => x.position.clone()));
                oldNormal.set(face.id, planarStraightNormal(m, face)!);
            }
            const r = expectResolved(resolveMoveBend(m, [v.id], d));
            expect([...r.freeFaceIds].sort()).toEqual([...others.keys()].sort());
            expect(r.positions.get(v.id)!.distanceTo(target)).toBe(0);
            applyAndCheck(m, f, r);

            // Optimality, checked without the solver: among planes through
            // the target, tilting the solved one either way only raises
            // the summed squared height of the plane over the face's other
            // corners, measured along the face's old normal.
            for (const [faceId, corners] of others) {
                const face = m.faces.get(faceId)!;
                const n = planarStraightNormal(m, face)!;
                const up = oldNormal.get(faceId)!;
                const cost = (normal: Vector3) =>
                    corners.reduce((sum, p) => sum + (normal.dot(target.clone().sub(p)) / normal.dot(up)) ** 2, 0);
                const solved = cost(n);
                const u = new Vector3().crossVectors(n, Math.abs(n.x) < 0.9 ? X : Y).normalize();
                const w = new Vector3().crossVectors(n, u);
                for (const axis of [u, w]) {
                    for (const angle of [1e-3, -1e-3]) {
                        expect(cost(n.clone().applyAxisAngle(axis, angle))).toBeGreaterThan(solved);
                    }
                }
            }
        });

        it('a ridge end slid along the ridge keeps the gable pentagon flat', () => {
            const m = house(f);
            const v = vertexAt(m, f, 0, 0, 2);
            const gable = [...m.faces.values()].find((x) =>
                m.getFaceVertices(x, 'outer').length === 5 && m.getFaceVertices(x, 'outer').includes(v))!;
            const r = expectResolved(resolveMoveBend(m, [v.id], D(f, 0, 0.4, 0)));
            expect(r.freeFaceIds).toEqual([gable.id]);
            expect(r.bentFaceIds).toEqual([gable.id]);
            expect(localOf(m, f, r, v.id).distanceTo(new Vector3(0, 0.4, 2))).toBeLessThan(1e-9);
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([10, 15, 7]);
        });

        it('a free-standing pentagon follows a lifted corner as one plane', () => {
            const ring: Array<[number, number]> = [0, 1, 2, 3, 4].map((i) =>
                [Math.cos(i * 2 * Math.PI / 5), Math.sin(i * 2 * Math.PI / 5)]);
            const { mesh: m, vertices } = sheet(f, ring);
            const r = expectResolved(resolveMoveBend(m, [vertices[0].id], D(f, 0, 0, 0.3)));
            expect(localOf(m, f, r, vertices[0].id).distanceTo(new Vector3(1, 0, 0.3))).toBeLessThan(1e-9);
            applyAndCheck(m, f, r, null);
        });
    });

    describe('an edge operand', () => {
        it('lifted straight up, nothing bends: the plain translate stands', () => {
            const m = box(f);
            const pristine = snapshot(m);
            const r = resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id, vertexAt(m, f, -1, 1, 1).id], D(f, 0, 0, 0.3));
            expect(r.kind).toBe('translate');
            expect(r.operand).toBe('edge');
            expect(r.counts.planeFits).toBe(0);
            expect(snapshot(m)).toBe(pristine);
        });

        it('moved with a component along itself, the end quads would bend: every face stays flat', () => {
            const m = box(f);
            const a = vertexAt(m, f, 1, 1, 1);
            const b = vertexAt(m, f, -1, 1, 1);
            const far = [vertexAt(m, f, 1, -1, 1).id, vertexAt(m, f, -1, -1, 1).id];
            const r = expectResolved(resolveMoveBend(m, [a.id, b.id], D(f, 0.4, 0, 0.3)));
            expect(r.operand).toBe('edge');
            // The two end quads, each holding one end of the edge.
            expect([...r.bentFaceIds].sort()).toEqual([pick(m, f, X).id, pick(m, f, X.clone().negate()).id].sort());
            expect(localOf(m, f, r, a.id).distanceTo(new Vector3(1.4, 1, 1.3))).toBeLessThan(1e-9);
            expect(localOf(m, f, r, b.id).distanceTo(new Vector3(-0.6, 1, 1.3))).toBeLessThan(1e-9);
            applyAndCheck(m, f, r);
            // The top holds the whole edge and only leans: its far corners stay on its far edge's line.
            for (const id of far) {
                const p = toLocal(f, m.vertices.get(id)!.position);
                expect(Math.abs(p.y + 1)).toBeLessThan(1e-9);
                expect(Math.abs(p.z - 1)).toBeLessThan(1e-9);
            }
        });
    });

    describe('a face operand keeps its shape; its neighbors lean (decision 2026-10-17, Q2)', () => {
        const roofOf = (m: HalfEdgeMesh): Face => pick(m, f, new Vector3(1, 0, 1));
        const gablesOf = (m: HalfEdgeMesh): string[] =>
            [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').length === 5).map((x) => x.id).sort();

        it('a roof plane slid along the ridge leans both gables; the closed form', () => {
            const m = house(f);
            const pristine = snapshot(m);
            const roof = roofOf(m);
            const ids = m.getFaceVertices(roof, 'outer').map((v) => v.id);
            const d = D(f, 0, 0.5, 0);
            const r = expectResolved(resolveMoveBend(m, ids, d));
            expect(snapshot(m)).toBe(pristine);
            expect(r.operand).toBe('face');
            expect(r.carriedFaceIds).toEqual([roof.id]);
            // The ridge direction leaves only the gables' planes: the
            // other roof plane, the walls and the floor all contain it.
            expect([...r.bentFaceIds].sort()).toEqual(gablesOf(m));
            expect([...r.freeFaceIds].sort()).toEqual(gablesOf(m));
            // The roof goes where it was taken, whole.
            for (const id of ids) {
                expect(r.positions.get(id)!.distanceTo(m.vertices.get(id)!.position.clone().add(d))).toBeLessThan(1e-9 * f.s);
            }
            // Each gable takes the plane through its moved eave and ridge
            // corners that carries its other three corners least far in
            // y. Across the eave-ridge line those sit at w = −2, −3, −1
            // (in units of 1/√2), so the slope is 3 / (7√2) and they move
            // 1/14, −1/7 and 2/7, each along the one line its two held
            // planes leave it (an eave, or the foot of a wall).
            const moves: Array<[number, number, number]> = [[-1, 1, 1 / 14], [-1, 0, -1 / 7], [1, 0, 2 / 7]];
            for (const y of [0, -3]) {
                for (const [x, z, dy] of moves) {
                    const id = vertexAt(m, f, x, y, z).id;
                    expect(localOf(m, f, r, id).distanceTo(new Vector3(x, y + dy, z))).toBeLessThan(1e-9);
                }
            }
            expect(r.positions.size).toBe(10);
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([10, 15, 7]);
        });

        it('moved along its normal and along the ridge, it keeps its shape and the wall below leans too', () => {
            const m = house(f);
            const roof = roofOf(m);
            const ids = m.getFaceVertices(roof, 'outer').map((v) => v.id);
            const d = D(f, 0.2, 0.5, 0.2);
            const r = expectResolved(resolveMoveBend(m, ids, d));
            expect(r.carriedFaceIds).toEqual([roof.id]);
            expect(r.bentFaceIds.length).toBe(2);
            // The gables (bent) and the wall x = 1 (the eave leaves it, but
            // it holds a whole edge and only leans).
            expect([...r.freeFaceIds].sort()).toEqual([...gablesOf(m), pick(m, f, X).id].sort());
            for (const id of ids) {
                expect(r.positions.get(id)!.distanceTo(m.vertices.get(id)!.position.clone().add(d))).toBeLessThan(1e-9 * f.s);
            }
            // The wall leans about its foot: its foot stays on the floor
            // line x = 1, z = 0.
            for (const y of [0, -3]) {
                const foot = localOf(m, f, r, vertexAt(m, f, 1, y, 0).id);
                expect(Math.abs(foot.x - 1) + Math.abs(foot.z)).toBeLessThan(1e-9);
            }
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([10, 15, 7]);
        });

        it('along its normal only, nothing bends: the plain translate stands', () => {
            const m = house(f);
            const ids = m.getFaceVertices(roofOf(m), 'outer').map((v) => v.id);
            const r = resolveMoveBend(m, ids, D(f, 0.2, 0, 0.2));
            expect(r.kind).toBe('translate');
            expect(r.operand).toBe('face');
        });

        it('a pentagon cap along its normal is no solve at all', () => {
            const m = house(f);
            const cap = pick(m, f, Y);
            const r = resolveMoveBend(m, m.getFaceVertices(cap, 'outer').map((v) => v.id), D(f, 0, 0.5, 0));
            expect(r.kind).toBe('translate');
            expect(r.counts).toEqual({ bendTests: 5, planeFits: 0, vertexSolves: 0 });
        });

        it('a box top moved anywhere, and a hexagonal cap moved sideways, never bend their sides', () => {
            const m = box(f);
            expect(resolveMoveBend(m, m.getFaceVertices(pick(m, f, Z), 'outer').map((v) => v.id), D(f, 0.4, 0.1, 0.3)).kind)
                .toBe('translate');
            const h = hex(f);
            expect(resolveMoveBend(h, h.getFaceVertices(pick(h, f, Z), 'outer').map((v) => v.id), D(f, 0.3, -0.2, 0)).kind)
                .toBe('translate');
        });
    });

    describe('refusals: typed, and the mesh is untouched', () => {
        const refusal = (
            m: HalfEdgeMesh,
            ids: string[],
            d: Vector3,
            options = {},
        ): { reason: BendResolveRejectionReason | null; faces: number } => {
            const pristine = snapshot(m);
            const r = resolveMoveBend(m, ids, d, options);
            expect(snapshot(m)).toBe(pristine);
            if (r.kind !== 'refused') return { reason: null, faces: 0 };
            expect(r.rejection.message.length).toBeGreaterThan(0);
            return { reason: r.rejection.reason, faces: r.rejection.faceIds.length };
        };

        it('needs-new-edge: four planes at a corner would not stay at one point, nor split that way', () => {
            // Phase 2 keeps a corner of four faces where it is, and Phase 3
            // splits one that cannot stay (BendResolvePhase23.test.ts); a
            // side under a pyramid roof turned 1.2 rad in plan has no
            // valid split at its top corners.
            const m = roofedBox(f);
            expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
            const pristine = snapshot(m);
            const turn = new Matrix4().makeTranslation(1, 0, 0)
                .multiply(new Matrix4().makeRotationZ(1.2))
                .multiply(new Matrix4().makeTranslation(-1, 0, 0));
            const targets = new Map<string, Vector3>();
            for (const [x, y] of [[1, 1], [1, -1]]) {
                const q = new Vector3(x, y, 0).applyMatrix4(turn);
                targets.set(vertexAt(m, f, x, y, 0).id, P(f, q.x, q.y, q.z));
            }
            const r = resolveBend(m, targets);
            expect(snapshot(m)).toBe(pristine);
            expect(r.kind === 'refused' && r.rejection.reason).toBe('needs-new-edge');
            expect(r.kind === 'refused' && r.rejection.faceIds.length).toBe(4);
        });

        it('edge-collapses: a corner pushed down past the bottom of its own edge', () => {
            const m = box(f);
            expect(refusal(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, -1.5)).reason).toBe('edge-collapses');
        });

        it('face-inverts: a sheet corner dragged across the sheet', () => {
            const { mesh: m, vertices } = sheet(f, [[0, 0], [2, 0], [2, 2], [0, 2]]);
            expect(refusal(m, [vertices[0].id], D(f, 3, 3, 0.2)).reason).toBe('face-inverts');
        });

        // over-constrained (two faces in one plane would have to part) is
        // answered by Phase 2's one-ring growth since the Q5 ruling; the
        // released ring is tested in BendResolvePhase23.test.ts.

        it('curved-neighbor: a cone cap\'s corner lifted off its ruling', () => {
            // A face with an arc edge holds its plane, or tilts on a
            // cylinder or a cone (BendResolve.curvedHold.test.ts), while
            // each corner on the wall stays on its ruling.
            const m = round(f, false, 0.5);
            expect(refusal(m, [vertexAt(m, f, 0.5, 0, 1).id], D(f, 0, 0, 0.3)).reason).toBe('curved-neighbor');
        });

        it('holed-face: a face with a hole whose sides cannot follow it would have to change plane', () => {
            // An island, a boss or a pocket held by nothing else rides its
            // face (BendResolvePhase23.test.ts); one the gesture also takes cannot.
            const m = bossedBox(f);
            expect(refusal(m, [vertexAt(m, f, 1, 1, 1).id, vertexAt(m, f, 0.5, 0.5, 1.25).id], D(f, 0, 0, 0.3)).reason).toBe('holed-face');
        });

        it('classifying writes nothing into the mesh: its journal records no entity and no position write', () => {
            // The classifier used to move the corners into place, test the
            // faces, and move them back: a write either way, so an undo
            // step replayed after it no longer stood at its state.
            for (const [m, ids, d] of [
                [box(f), (m: HalfEdgeMesh) => [vertexAt(m, f, 1, 1, 1).id], D(f, 0.2, 0.1, 0.3)],
                [bossedBox(f), (m: HalfEdgeMesh) => [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, 0.3)],
            ] as const) {
                const reader = m.journal.listen();
                reader.read();
                const writes = m.journal.positionWrites;
                resolveMoveBend(m, ids(m), d);
                resolveMoveBend(m, ids(m), d, { letItBend: true });
                expect(m.journal.positionWrites).toBe(writes);
                expect(reader.read()).toEqual({ untracked: false, entities: [] });
                reader.close();
            }
        });
    });

    describe('a Rotate or a Scale goes through the same solve (decision 2026-10-17, Q3)', () => {
        /** Where a local affine map takes the vertices `ids`, in world space. */
        const imageOf = (m: HalfEdgeMesh, ids: readonly string[], local: Matrix4): Map<string, Vector3> => {
            const world = f.m.clone().multiply(local).multiply(f.m.clone().invert());
            return new Map(ids.map((id) => [id, m.vertices.get(id)!.position.clone().applyMatrix4(world)]));
        };
        /** A local turn about the vertical line through (x, y). */
        const turnAbout = (x: number, y: number, angle: number) => new Matrix4().makeTranslation(x, y, 0)
            .multiply(new Matrix4().makeRotationZ(angle)).multiply(new Matrix4().makeTranslation(-x, -y, 0));
        const sorted = (ids: readonly string[]) => [...ids].sort();

        it('a box top turned about its axis: the sides twist by default, and kept flat they lean', () => {
            const m = box(f);
            const top = pick(m, f, Z);
            const sides = [X, Y, neg(X), neg(Y)].map((n) => pick(m, f, n).id);
            const ids = m.getFaceVertices(top, 'outer').map((v) => v.id);
            const targets = imageOf(m, ids, turnAbout(0, 0, 0.2));

            const twist = resolveBend(m, targets, { letItBend: true });
            expect(twist.kind).toBe('translate');
            expect(twist.kind === 'translate' && sorted(twist.twistedFaceIds)).toEqual(sorted(sides));

            const r = expectResolved(resolveBend(m, targets));
            expect(r.operand).toBe('face');
            expect(r.carriedFaceIds).toEqual([top.id]);
            expect(sorted(r.freeFaceIds)).toEqual(sorted(sides));
            for (const [id, p] of targets) expect(r.positions.get(id)!.equals(p)).toBe(true);
            // Four-fold symmetric, so the bottom corners stay at one
            // distance from the axis.
            const bottom = [[1, 1], [-1, 1], [-1, -1], [1, -1]].map(([x, y]) => localOf(m, f, r, vertexAt(m, f, x, y, 0).id));
            for (const p of bottom) {
                expect(Math.abs(Math.hypot(p.x, p.y) - Math.hypot(bottom[0].x, bottom[0].y))).toBeLessThan(1e-9);
            }
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([8, 12, 6]);
        });

        it('a roof plane turned about a plumb line bends the gables: they twist as ruled faces, and kept flat they re-solve', () => {
            const m = house(f);
            const roof = pick(m, f, new Vector3(1, 0, 1));
            const ids = m.getFaceVertices(roof, 'outer').map((v) => v.id);
            const targets = imageOf(m, ids, turnAbout(0.5, -1.5, 0.05));
            // Decided 2026-10-19: the default deforms to a ruled surface.
            const twist = resolveBend(m, targets, { letItBend: true });
            expect(twist.kind).toBe('translate');
            if (twist.kind !== 'translate') return;
            const pentagons = [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').length === 5).map((x) => x.id);
            expect(sorted((twist.chains ?? []).map((c) => c.faceId))).toEqual(sorted(pentagons));
            const r = expectResolved(resolveBend(m, targets));
            // The gables, and two quads the twist would otherwise take: the
            // other roof plane (the ridge leaves it askew) and the wall
            // below the eave.
            const gables = [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').length === 5).map((x) => x.id);
            expect(sorted(r.bentFaceIds)).toEqual(sorted([...gables, pick(m, f, new Vector3(-1, 0, 1)).id, pick(m, f, X).id]));
            for (const [id, p] of targets) expect(r.positions.get(id)!.equals(p)).toBe(true);
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([10, 15, 7]);
        });

        it('a hexagonal cap stretched along x: the four slanted sides twist by default, and kept flat they lean', () => {
            const m = hex(f);
            const cap = pick(m, f, Z);
            const ids = m.getFaceVertices(cap, 'outer').map((v) => v.id);
            const stretch = new Matrix4().makeScale(1.5, 1, 1);
            const targets = imageOf(m, ids, stretch);

            const twist = resolveBend(m, targets, { letItBend: true });
            expect(twist.kind === 'translate' && twist.twistedFaceIds.length).toBe(4);

            const r = expectResolved(resolveBend(m, targets));
            expect(r.bentFaceIds.length).toBe(4);
            for (const [id, p] of targets) expect(r.positions.get(id)!.equals(p)).toBe(true);
            applyAndCheck(m, f, r);
            expect(counts(m)).toEqual([12, 18, 8]);
        });

        it('a Move is the translation case: resolveMoveBend and resolveBend agree', () => {
            const m = box(f);
            const v = vertexAt(m, f, 1, 1, 1);
            const d = D(f, 0.2, -0.1, 0.3);
            const a = expectResolved(resolveMoveBend(m, [v.id], d));
            const b = expectResolved(resolveBend(m, new Map([[v.id, v.position.clone().add(d)]])));
            expect([...b.positions.keys()]).toEqual([...a.positions.keys()]);
            for (const [id, p] of a.positions) expect(b.positions.get(id)!.equals(p)).toBe(true);
        });
    });

    it('"let it bend": a bent pentagon twists as a ruled-chain face, beside its quads; kept flat it re-solves', () => {
        // Along the ridge only the gable pentagon bends; with a rise the
        // two roof quads bend with it and twist as quads.
        for (const [d, quads] of [[D(f, 0, 0.4, 0), 0], [D(f, 0, 0.4, 0.2), 2]] as const) {
            const m = house(f);
            const id = vertexAt(m, f, 0, 0, 2).id;
            const flat = resolveMoveBend(m, [id], d);
            expect(flat.kind).not.toBe('translate');
            const bend = resolveMoveBend(m, [id], d, { letItBend: true });
            expect(bend.kind).toBe('translate');
            if (bend.kind !== 'translate') continue;
            expect(bend.chains).toHaveLength(1);
            expect(bend.twistedFaceIds).toHaveLength(1 + quads);
            expect(bend.counts.planeFits).toBe(0);
        }
    });

    it('"let it bend": a flat quad is left to the plain translate (ADR-003\'s twist)', () => {
        const m = box(f);
        const r = resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], D(f, 0, 0, 0.3), { letItBend: true });
        expect(r.kind).toBe('translate');
        if (r.kind !== 'translate') return;
        expect(r.twistedFaceIds).toEqual([pick(m, f, Z).id]);
        expect(r.counts.planeFits).toBe(0);
    });

    it('is deterministic, and its cost is a fixed number of closed-form evaluations', () => {
        const m = box(f);
        const id = vertexAt(m, f, 1, 1, 1).id;
        const d = D(f, 0.2, -0.1, 0.3);
        const first = expectResolved(resolveMoveBend(m, [id], d));
        // Three faces tested, three planes fitted, six corners intersected: no iteration.
        expect(first.counts).toEqual({ bendTests: 3, planeFits: 3, vertexSolves: 6 });
        const bytes = (r: Resolved) => JSON.stringify([...r.positions].map(([k, p]) => [k, p.toArray()]));
        for (let i = 0; i < 20; i++) {
            expect(bytes(expectResolved(resolveMoveBend(m, [id], d)))).toBe(bytes(first));
        }
    });

    it('a zero move, a move of loose wire and an unknown id are the plain translate', () => {
        const m = box(f);
        expect(resolveMoveBend(m, [vertexAt(m, f, 1, 1, 1).id], new Vector3()).kind).toBe('translate');
        expect(resolveMoveBend(m, ['nope'], D(f, 0, 0, 1)).kind).toBe('translate');
        const wire = m.addVertex(P(f, 5, 5, 5));
        expect(resolveMoveBend(m, [wire.id], D(f, 0, 0, 1)).kind).toBe('translate');
    });
});

describe('fitPlaneThroughPinned', () => {
    const flat = { n: new Vector3(0, 0, 1), c: 0 };
    // The same cases in a tilted, off-origin frame.
    const tilt = FRAMES[1];
    const T = (x: number, y: number, z: number) => P(tilt, x, y, z);
    const tilted = (() => {
        const n = D(tilt, 0, 0, 1).normalize();
        return { n, c: n.dot(T(0, 0, 0)) };
    })();

    it('one pinned point: the plane through it that lifts the other corners least', () => {
        // A 2 × 2 square with one corner lifted by h: the two slopes are
        // h/3 each, so the neighbors rise h/3 and the far corner drops h/3.
        const h = 0.3;
        for (const [at, old] of [[(x: number, y: number, z: number) => new Vector3(x, y, z), flat], [T, tilted]] as const) {
            const fit = fitPlaneThroughPinned([at(1, 1, h)], [at(1, -1, 0), at(-1, 1, 0), at(-1, -1, 0)], old);
            expect(fit.ok).toBe(true);
            if (!fit.ok) return;
            const onPlane = (p: Vector3) => Math.abs(fit.plane.n.dot(p) - fit.plane.c);
            expect(onPlane(at(1, 1, h))).toBeLessThan(1e-9);
            expect(onPlane(at(1, -1, h / 3))).toBeLessThan(1e-9);
            expect(onPlane(at(-1, 1, h / 3))).toBeLessThan(1e-9);
            expect(onPlane(at(-1, -1, -h / 3))).toBeLessThan(1e-9);
            expect(fit.plane.n.dot(old.n)).toBeGreaterThan(0);
        }
    });

    it('two pinned points and corners that can all be reached: the exact plane (a lean)', () => {
        for (const [at, old] of [[(x: number, y: number, z: number) => new Vector3(x, y, z), flat], [T, tilted]] as const) {
            const all = [at(1, 1, 0.5), at(-1, 1, 0.5), at(-1, -1, 0), at(1, -1, 0)];
            const fit = fitPlaneThroughPinned(all.slice(0, 2), all.slice(2), old);
            expect(fit.ok).toBe(true);
            if (!fit.ok) return;
            for (const p of all) expect(Math.abs(fit.plane.n.dot(p) - fit.plane.c)).toBeLessThan(1e-9);
        }
    });

    it('two pinned points and corners that cannot: the slope across the pinned line, by least squares', () => {
        // Pinned (±1, 1) lifted by 1; the others at y = −1 and y = −3 want
        // height 0. Across the line, h(y) = 1 + g·(y − 1): minimizing
        // (1 − 2g)² + (1 − 4g)² gives g = 3/10.
        const fit = fitPlaneThroughPinned(
            [new Vector3(1, 1, 1), new Vector3(-1, 1, 1)],
            [new Vector3(0, -1, 0), new Vector3(0, -3, 0)],
            flat,
        );
        expect(fit.ok).toBe(true);
        if (!fit.ok) return;
        const heightAt = (y: number) => (fit.plane.c - fit.plane.n.y * y) / fit.plane.n.z;
        expect(heightAt(-1)).toBeCloseTo(1 - 2 * 0.3, 12);
        expect(heightAt(-3)).toBeCloseTo(1 - 4 * 0.3, 12);
        expect(Math.abs(fit.plane.n.x)).toBeLessThan(1e-12);
    });

    it('three pinned points that span a plane: that plane', () => {
        const fit = fitPlaneThroughPinned(
            [new Vector3(0, 0, 1), new Vector3(1, 0, 1), new Vector3(0, 1, 1)],
            [new Vector3(1, 1, 0)],
            flat,
        );
        expect(fit.ok && fit.plane.n.distanceTo(flat.n)).toBeLessThan(1e-12);
        expect(fit.ok && fit.plane.c).toBeCloseTo(1, 12);
    });

    it('a long pull never turns the plane edge-on: it stays a height over the old plane', () => {
        const fit = fitPlaneThroughPinned(
            [new Vector3(1, 1, 500)],
            [new Vector3(1, -1, 0), new Vector3(-1, 1, 0), new Vector3(-1, -1, 0)],
            flat,
        );
        expect(fit.ok && fit.plane.n.z).toBeGreaterThan(0);
        expect(fit.ok && Math.abs((fit.plane.c - fit.plane.n.x - fit.plane.n.y * -1) / fit.plane.n.z - 500 / 3)).toBeLessThan(1e-9);
    });

    it('ill-conditioned: the corners that stay are on one line with the pinned ones', () => {
        expect(fitPlaneThroughPinned(
            [new Vector3(0, 0, 0.5)],
            [new Vector3(1, 0, 0), new Vector3(2, 0, 0)],
            flat,
        )).toEqual({ ok: false, reason: 'ill-conditioned' });
        expect(fitPlaneThroughPinned(
            [new Vector3(0, 0, 0.5), new Vector3(1, 0, 0.5)],
            [new Vector3(2, 0, 0), new Vector3(3, 0, 0)],
            flat,
        )).toEqual({ ok: false, reason: 'ill-conditioned' });
        expect(fitPlaneThroughPinned([new Vector3(0, 0, 0.5)], [], flat)).toEqual({ ok: false, reason: 'ill-conditioned' });
    });
});
