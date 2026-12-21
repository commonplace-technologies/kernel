/**
 * ADR-101 Phase 1 / ADR-100 Option A — the plane-move solve.
 *
 * Every geometric case runs in three frames (the axis-aligned-fixture
 * blind spot): axis-aligned at the origin; rotated, tilted and
 * off-origin; and building scale (× 25, ≈ 350 units out). Expected values
 * are closed-form in the fixture's own frame and never read back from the
 * solver.
 */
import { describe, it, expect } from 'vitest';
import { Euler, Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { addPolygonPrismShell, addCurvedPolygonPrismShell } from './CuboidBuilder';
import { FIXTURE_EPS, FRAMES, P, X, Y, Z, neg, box, hex, ell, frustum, pyramid, localNormal, pick, type Frame } from './PlaneResolve.testutil';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import {
    applyPlaneMove,
    isPlaneResolveRejection,
    offsetFaceSet,
    planPlaneMove,
    planeMoveLimitAt,
    planeMoveSegments,
    solvePlaneVertex,
    type PlaneResolveRejectionReason,
} from './PlaneResolve';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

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

/**
 * The contract of a joint offset: every selected face lies in its old
 * plane moved `d` along its normal, every other face lies in its old
 * plane, the counts are unchanged and the mesh is a valid solid.
 */
function expectJointOffset(
    m: HalfEdgeMesh, f: Frame, before: Map<string, PlaneRecord>, selected: ReadonlySet<string>,
    d: number, counts: [number, number, number],
): void {
    const tol = 1e-9 * f.s * 400;
    for (const face of m.faces.values()) {
        const p = before.get(face.id)!;
        const want = selected.has(face.id) ? d : 0;
        for (const v of m.getFaceVertices(face, 'all')) {
            expect(Math.abs(p.n.dot(v.position) - p.c - want)).toBeLessThan(tol);
        }
    }
    expect([m.vertices.size, m.halfEdges.size / 2, m.faces.size]).toEqual(counts);
    expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
}

const snapshot = (m: HalfEdgeMesh) => JSON.stringify(m.toJSON());

function reasonOf(run: () => unknown): PlaneResolveRejectionReason | 'did-not-throw' | 'other-error' {
    try { run(); } catch (e) { return isPlaneResolveRejection(e) ? e.reason : 'other-error'; }
    return 'did-not-throw';
}

describe.each(FRAMES)('offsetFaceSet — $name', (f) => {
    const d = 0.3 * f.s;
    const vol = (v: number) => v * f.s ** 3;

    it('box, top + right: both planes move d, the shared edge is mitered, the other four hold', () => {
        const m = box(f);
        const before = planesOf(m);
        const sel = [pick(m, f, Z), pick(m, f, X)];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [8, 12, 6]);
        expect(computeSignedVolume(m)).toBeCloseTo(vol(2.3 * 2 * 1.3), 6 - Math.log10(f.s ** 3));
    });

    it('box, the three faces of a corner (the group offset refuses this)', () => {
        const m = box(f);
        const before = planesOf(m);
        const sel = [pick(m, f, Z), pick(m, f, X), pick(m, f, neg(Y))];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [8, 12, 6]);
        expect(computeSignedVolume(m)).toBeCloseTo(vol(2.3 * 2.3 * 1.3), 6 - Math.log10(f.s ** 3));
    });

    it('box, the ring of four sides grows the box; it does not translate it', () => {
        const m = box(f);
        const before = planesOf(m);
        const sel = [pick(m, f, X), pick(m, f, neg(X)), pick(m, f, Y), pick(m, f, neg(Y))];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [8, 12, 6]);
        expect(computeSignedVolume(m)).toBeCloseTo(vol(2.6 * 2.6 * 1), 6 - Math.log10(f.s ** 3));
    });

    it('box, all six faces, outward and inward', () => {
        for (const sign of [1, -1]) {
            const m = box(f);
            const before = planesOf(m);
            const sel = [...m.faces.values()];
            offsetFaceSet(m, sel, sign * d);
            expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), sign * d, [8, 12, 6]);
            const k = 2 * sign * 0.3;
            expect(computeSignedVolume(m)).toBeCloseTo(vol((2 + k) * (2 + k) * (1 + k)), 6 - Math.log10(f.s ** 3));
        }
    });

    it('box, an opposite pair moves apart', () => {
        const m = box(f);
        const before = planesOf(m);
        const sel = [pick(m, f, Z), pick(m, f, neg(Z))];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [8, 12, 6]);
        expect(computeSignedVolume(m)).toBeCloseTo(vol(2 * 2 * 1.6), 6 - Math.log10(f.s ** 3));
    });

    it('hex prism, two adjacent sides: the neighbors are not perpendicular and still hold their planes', () => {
        const m = hex(f);
        const before = planesOf(m);
        const sel = [
            pick(m, f, new Vector3(Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0)),
            pick(m, f, Y),
        ];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [12, 18, 8]);
    });

    it('hex prism, a cap + a side (the group offset refuses this)', () => {
        const m = hex(f);
        const before = planesOf(m);
        const sel = [pick(m, f, Z), pick(m, f, Y)];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [12, 18, 8]);
    });

    it('L-prism, the two faces of the concave corner move into the notch', () => {
        const m = ell(f);
        const before = planesOf(m);
        const sel = [pick(m, f, Y, new Vector3(2, 1, 0.5)), pick(m, f, X, new Vector3(1, 2, 0.5))];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [12, 18, 8]);
        expect(computeSignedVolume(m)).toBeCloseTo(vol(5 + 2 * 0.3 + 1.7 * 0.3), 6 - Math.log10(f.s ** 3));
    });

    it('frustum, the top + one leaning side: leaning neighbors hold their planes', () => {
        const m = frustum(f);
        expect(validateMesh(m, '+1')).toEqual([]);
        const before = planesOf(m);
        const side = [...m.faces.values()].find((x) => localNormal(m, f, x).x > 0.5)!;
        const sel = [pick(m, f, Z), side];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [8, 12, 6]);
    });

    it('faces on two separate solids each offset by the same distance', () => {
        const m = box(f);
        addPolygonPrismShell(m, [P(f, 4, -1, 0), P(f, 6, -1, 0), P(f, 6, 1, 0), P(f, 4, 1, 0)], f.s);
        const before = planesOf(m);
        const sel = [pick(m, f, Z, new Vector3(0, 0, 1)), pick(m, f, X, new Vector3(6, 0, 0.5))];
        offsetFaceSet(m, sel, d);
        expectJointOffset(m, f, before, new Set(sel.map((x) => x.id)), d, [16, 24, 12]);
    });

    it('vertices that no moved face touches are bit-identical, and t = 0 restores the mesh byte for byte', () => {
        const m = hex(f);
        const pristine = snapshot(m);
        const sel = [pick(m, f, Y)];
        const rates = new Map(sel.map((x) => [x.id, 1]));
        const plan = planPlaneMove(m, rates);
        const movedIds = new Set(plan.vertices.map((v) => v.vertex.id));
        const still = new Map([...m.vertices.values()].filter((v) => !movedIds.has(v.id)).map((v) => [v.id, v.position.clone()]));
        expect(movedIds.size).toBe(4);
        applyPlaneMove(plan, d);
        for (const [id, p] of still) expect(m.vertices.get(id)!.position.equals(p)).toBe(true);
        applyPlaneMove(plan, -0.5 * d);
        applyPlaneMove(plan, 0);
        expect(snapshot(m)).toBe(pristine);
    });

    it('the plan is linear in t: preview positions equal the applied ones, and it is deterministic', () => {
        const build = () => {
            const m = box(f);
            return { m, sel: [pick(m, f, Z), pick(m, f, X)] };
        };
        const { m, sel } = build();
        const plan = planPlaneMove(m, new Map(sel.map((x) => [x.id, 1])));
        const preview = plan.vertices.map((v) => [v.vertex.id, v.origin.clone().addScaledVector(v.rate, d)] as const);
        applyPlaneMove(plan, d);
        for (const [id, p] of preview) expect(m.vertices.get(id)!.position.equals(p)).toBe(true);
        // A corner on the shared edge moves d along both normals: the miter.
        const inv = f.m.clone().invert();
        const locals = [...m.vertices.values()].map((v) => v.position.clone().applyMatrix4(inv));
        expect(locals.some((p) => p.distanceTo(new Vector3(1.3, 1, 1.3)) < 1e-9)).toBe(true);
        expect(locals.some((p) => p.distanceTo(new Vector3(-1, 1, 1.3)) < 1e-9)).toBe(true);
        expect(locals.some((p) => p.distanceTo(new Vector3(1.3, 1, 0)) < 1e-9)).toBe(true);
        // Same input, same rates, twenty times.
        const rateKey = (x: ReturnType<typeof planPlaneMove>) =>
            x.vertices.map((v) => v.rate.toArray().join(',')).sort().join('|');
        const first = rateKey(plan);
        for (let i = 0; i < 20; i++) {
            const again = build();
            expect(rateKey(planPlaneMove(again.m, new Map(again.sel.map((x) => [x.id, 1]))))).toBe(first);
        }
    });

    it('rates from one vector move a face as ADR-100 Option A does: it slides along its held neighbors', () => {
        // The top carried by a vector that leans: its plane moves by n·v;
        // the sides hold, so the top stays over the same footprint.
        const m = box(f);
        const before = planesOf(m);
        const top = pick(m, f, Z);
        const dir = new Vector3(0.6, 0, 0.8).transformDirection(f.m);
        const n = before.get(top.id)!.n;
        const plan = planPlaneMove(m, new Map([[top.id, n.dot(dir)]]));
        applyPlaneMove(plan, d);
        expectJointOffset(m, f, before, new Set([top.id]), 0.8 * d, [8, 12, 6]);
    });

    describe('the feasible range', () => {
        it('all six faces inward: the shortest edges collapse at half the height', () => {
            const m = box(f);
            const pristine = snapshot(m);
            const plan = planPlaneMove(m, new Map([...m.faces.keys()].map((id) => [id, 1])));
            expect(plan.max).toBeNull();
            expect(plan.min!.reason).toBe('edge-collapses');
            expect(plan.min!.t).toBeCloseTo(-0.5 * f.s, 5 - Math.log10(f.s));
            expect(planeMoveLimitAt(plan, -0.49 * f.s)).toBeNull();
            expect(reasonOf(() => applyPlaneMove(plan, -0.6 * f.s))).toBe('edge-collapses');
            expect(snapshot(m)).toBe(pristine);
            expect(reasonOf(() => offsetFaceSet(m, [...m.faces.values()], -0.6 * f.s))).toBe('edge-collapses');
            expect(snapshot(m)).toBe(pristine);
        });

        it('one face: inward it stops at the opposite face; outward nothing stops it', () => {
            const m = box(f);
            const plan = planPlaneMove(m, new Map([[pick(m, f, Z).id, 1]]));
            expect(plan.max).toBeNull();
            expect(plan.min!.t).toBeCloseTo(-1 * f.s, 5 - Math.log10(f.s));
        });

        it('the concave pair outward: the notch closes when its faces reach the arms\' ends', () => {
            const m = ell(f);
            const sel = [pick(m, f, Y, new Vector3(2, 1, 0.5)), pick(m, f, X, new Vector3(1, 2, 0.5))];
            const plan = planPlaneMove(m, new Map(sel.map((x) => [x.id, 1])));
            expect(plan.max!.reason).toBe('edge-collapses');
            expect(plan.max!.t).toBeCloseTo(2 * f.s, 5 - Math.log10(f.s));
            expect(plan.min!.t).toBeCloseTo(-1 * f.s, 5 - Math.log10(f.s));
        });

        it('the frustum top outward: its edges shrink to the apex of the leaning sides', () => {
            // Sides lean inward by 0.5 over a height of 1, from half-width
            // 0.5 at the top: the top vanishes 1 above itself.
            const m = frustum(f);
            const plan = planPlaneMove(m, new Map([[pick(m, f, Z).id, 1]]));
            expect(plan.max!.t).toBeCloseTo(1 * f.s, 5 - Math.log10(f.s));
        });
    });

    describe('refusals leave the mesh untouched', () => {
        it('coplanar-neighbor: half of a split face cannot rise without a new face between the halves', () => {
            const m = box(f);
            const top = pick(m, f, Z);
            const edges = m.getFaceEdges(top, 'outer');
            const mid = (he: typeof edges[number]) =>
                he.vertex.position.clone().add(he.twin!.vertex.position).multiplyScalar(0.5);
            const a = m.splitEdge(edges[0], mid(edges[0]));
            const b = m.splitEdge(edges[2], mid(edges[2]));
            m.makeFaceEdge(a, b);
            expect(m.faces.size).toBe(7);
            expect(validateMesh(m, '+1')).toEqual([]);
            const pristine = snapshot(m);
            const halves = [...m.faces.values()].filter((x) => localNormal(m, f, x).z > 0.999);
            expect(halves.length).toBe(2);
            expect(reasonOf(() => offsetFaceSet(m, [halves[0]], d))).toBe('coplanar-neighbor');
            expect(snapshot(m)).toBe(pristine);
            // Both halves together are one plane and move as one.
            const before = planesOf(m);
            offsetFaceSet(m, halves, d);
            expectJointOffset(m, f, before, new Set(halves.map((x) => x.id)), d, [10, 15, 7]);
        });

        it('four faces at a corner, an adjacent pair moved: on a right pyramid the four planes stay concurrent (r₁ + r₃ = r₂ + r₄)', () => {
            const { mesh: m, apex } = pyramid(f);
            const before = planesOf(m);
            const sides = [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').includes(apex));
            const adjacent = [sides[0], sides.find((x) => x !== sides[0]
                && m.getFaceEdges(x, 'outer').some((he) => he.twin?.face === sides[0]))!];
            offsetFaceSet(m, adjacent, 0.1 * f.s);
            expectJointOffset(m, f, before, new Set(adjacent.map((x) => x.id)), 0.1 * f.s, [5, 8, 5]);
        });

        it('…and all four move together: their normals lie on one cone (the conical condition)', () => {
            const { mesh: m, apex } = pyramid(f);
            const before = planesOf(m);
            const sides = [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').includes(apex));
            offsetFaceSet(m, sides, 0.1 * f.s);
            expectJointOffset(m, f, before, new Set(sides.map((x) => x.id)), 0.1 * f.s, [5, 8, 5]);
        });

        it('a side bulged into an arc: the cap moves, the wall and its tangent sides cannot', () => {
            const m = new HalfEdgeMesh();
            // A square with one side bulged into a half circle, extruded.
            const line = { type: 'line' } as const;
            const dir = (v: Vector3) => v.clone().transformDirection(f.m).toArray() as [number, number, number];
            addCurvedPolygonPrismShell(
                m,
                [P(f, -1, -1, 0), P(f, 1, -1, 0), P(f, 1, 1, 0), P(f, -1, 1, 0)],
                [line, {
                    type: 'arc',
                    center: P(f, 1, 0, 0).toArray() as [number, number, number],
                    normal: dir(Z),
                    radius: f.s,
                    startAngle: 0,
                    sweepAngle: Math.PI,
                    refAxis: dir(neg(Y)),
                }, line, line],
                f.s,
            );
            expect(validateMesh(m)).toEqual([]);
            const pristine = snapshot(m);
            const wall = [...m.faces.values()].find((x) => x.surface.kind === 'ruled'
                && m.getFaceHalfEdges(x, 'all').filter((he) => he.curve.type === 'arc').length === 2
                && m.getFaceVertices(x, 'outer').length === 4)!;
            const sideAt = (n: Vector3) => [...m.faces.values()].find((x) =>
                m.getFaceHalfEdges(x, 'all').every((he) => he.curve.type === 'line')
                && localNormal(m, f, x).dot(n) > 0.999999)!;
            // The wall meets the two sides beside it tangentially: moving it
            // or either of them would open a step between them.
            expect(reasonOf(() => offsetFaceSet(m, [wall], d))).toBe('curved-neighbor');
            expect(reasonOf(() => offsetFaceSet(m, [sideAt(Y)], d))).toBe('curved-neighbor');
            expect(snapshot(m)).toBe(pristine);
            // The far side touches no curve.
            offsetFaceSet(m, [sideAt(neg(X))], d);
            expect(validateMesh(m)).toEqual([]);
            // A cap carries its arc with it.
            const top = [...m.faces.values()].find((x) =>
                m.getFaceVertices(x, 'outer').every((v) => Math.abs(v.position.clone().applyMatrix4(f.m.clone().invert()).z - 1) < FIXTURE_EPS))!;
            offsetFaceSet(m, [top], d);
            expect(validateMesh(m)).toEqual([]);
            for (const he of m.getFaceHalfEdges(top, 'outer')) {
                if (he.curve.type !== 'arc') continue;
                expect(he.curve.center.clone().applyMatrix4(f.m.clone().invert()).z).toBeCloseTo(1 + d / f.s, 9);
            }
        });

        it('unsupported-face / curved-neighbor: a Bezier edge has no exact offset', () => {
            const m = new HalfEdgeMesh();
            const line = { type: 'line' } as const;
            const c = (x: number, y: number) => P(f, x, y, 0).toArray() as [number, number, number];
            addCurvedPolygonPrismShell(
                m,
                [P(f, -1, -1, 0), P(f, 1, -1, 0), P(f, 1, 1, 0), P(f, -1, 1, 0)],
                [line, { type: 'bezier-cubic', controls: [c(1, -1), c(1.6, -0.4), c(1.6, 0.4), c(1, 1)] }, line, line],
                f.s,
            );
            const pristine = snapshot(m);
            const curved = [...m.faces.values()].filter((x) =>
                m.getFaceHalfEdges(x, 'all').some((he) => he.curve && he.curve.type !== 'line'));
            const straight = [...m.faces.values()].filter((x) => !curved.includes(x));
            expect(curved.length).toBeGreaterThan(0);
            expect(straight.length).toBeGreaterThan(0);
            // The wall runs the Bézier twice (top and bottom); a cap, once, stays flat and is read as its plane.
            const wall = curved.find((x) => m.getFaceHalfEdges(x, 'all').filter((he) => he.curve.type === 'bezier-cubic').length === 2)!;
            expect(reasonOf(() => offsetFaceSet(m, [wall], d))).toBe('unsupported-face');
            // A straight face whose corner touches the curved wall cannot be re-solved against it.
            const beside = straight.find((x) => m.getFaceEdges(x, 'outer').some((he) => he.twin?.face === wall))!;
            expect(reasonOf(() => offsetFaceSet(m, [beside], d))).toBe('curved-neighbor');
            expect(snapshot(m)).toBe(pristine);
        });

        it('nothing-to-move / unknown-face', () => {
            const m = box(f);
            expect(reasonOf(() => offsetFaceSet(m, [], d))).toBe('nothing-to-move');
            expect(reasonOf(() => offsetFaceSet(m, [pick(m, f, Z)], 0))).toBe('nothing-to-move');
            expect(reasonOf(() => planPlaneMove(m, new Map([['nope', 1]])))).toBe('unknown-face');
            expect(reasonOf(() => planPlaneMove(m, new Map([[pick(m, f, Z).id, 0]])))).toBe('nothing-to-move');
        });
    });

    describe('a corner where four faces meet splits when they cannot stay at one point (decision 2026-10-01)', () => {
        const K = Math.sqrt(5);
        const side = (m: HalfEdgeMesh, apex: Vertex, n: Vector3) =>
            [...m.faces.values()].find((x) => m.getFaceVertices(x, 'outer').includes(apex)
                && localNormal(m, f, x).dot(n.clone().normalize()) > 0.999999)!;
        const has = (m: HalfEdgeMesh, x: number, y: number, z: number) => {
            const inv = f.m.clone().invert();
            return [...m.vertices.values()].some((v) => v.position.clone().applyMatrix4(inv).distanceTo(new Vector3(x, y, z)) < 1e-9);
        };
        const dd = 0.1; // local

        it('one face moved out: the apex stays, and a ridge grows from it between the face\'s two neighbors', () => {
            const { mesh: m, apex } = pyramid(f);
            const before = planesOf(m);
            const moved = side(m, apex, new Vector3(2, 0, 1));
            const plan = planPlaneMove(m, new Map([[moved.id, 1]]));
            expect(plan.splits).toHaveLength(1);
            expect(plan.splits[0].vertex).toBe(apex);
            // A plan that splits is committed, not applied.
            expect(reasonOf(() => applyPlaneMove(plan, dd * f.s))).toBe('needs-new-edge');
            // The preview carries the new edge: from the apex to the ridge's new end.
            const segments = planeMoveSegments(m, plan, dd * f.s);
            const inv = f.m.clone().invert();
            const ends = segments.map((p) => p.clone().applyMatrix4(inv));
            const ridgeEnd = new Vector3(0.5 + dd * K / 2, 0.5, 1);
            expect(ends.some((p, i) => i % 2 === 0
                && ((p.distanceTo(new Vector3(0.5, 0.5, 1)) < 1e-9 && ends[i + 1].distanceTo(ridgeEnd) < 1e-9)
                    || (ends[i + 1].distanceTo(new Vector3(0.5, 0.5, 1)) < 1e-9 && p.distanceTo(ridgeEnd) < 1e-9)))).toBe(true);

            offsetFaceSet(m, [moved], dd * f.s);
            expectJointOffset(m, f, before, new Set([moved.id]), dd * f.s, [6, 9, 5]);
            expect(has(m, 0.5, 0.5, 1)).toBe(true);
            expect(has(m, ridgeEnd.x, ridgeEnd.y, ridgeEnd.z)).toBe(true);
            // The moved triangle and the far triangle no longer touch; the
            // two neighbors are quads now and share the ridge.
            const sizes = [...m.faces.values()].map((x) => m.getFaceVertices(x, 'outer').length).sort();
            expect(sizes).toEqual([3, 3, 4, 4, 4]);
        });

        it('the same face moved in: the other pairing — the edge forms between the face and the one opposite', () => {
            const { mesh: m, apex } = pyramid(f);
            const before = planesOf(m);
            const moved = side(m, apex, new Vector3(2, 0, 1));
            offsetFaceSet(m, [moved], -dd * f.s);
            expectJointOffset(m, f, before, new Set([moved.id]), -dd * f.s, [6, 9, 5]);
            const q = (2 - dd * K) / 4;
            expect(has(m, q, q, 2 * q)).toBe(true);
            expect(has(m, q, 1 - q, 2 * q)).toBe(true);
            expect(has(m, 0.5, 0.5, 1)).toBe(false); // the old apex is cut off
        });

        it('an opposite pair moved out: a ridge between them, centered on the old apex', () => {
            const { mesh: m, apex } = pyramid(f);
            const before = planesOf(m);
            const pair = [side(m, apex, new Vector3(2, 0, 1)), side(m, apex, new Vector3(-2, 0, 1))];
            offsetFaceSet(m, pair, dd * f.s);
            expectJointOffset(m, f, before, new Set(pair.map((x) => x.id)), dd * f.s, [6, 9, 5]);
            expect(has(m, 0.5 + dd * K / 2, 0.5, 1)).toBe(true);
            expect(has(m, 0.5 - dd * K / 2, 0.5, 1)).toBe(true);
        });

        it('an irregular pyramid, all four sides moved the same distance: not conical, so the apex splits', () => {
            const { mesh: m, apex } = pyramid(f);
            apex.position.copy(P(f, 0.3, 0.62, 1));
            expect(validateMesh(m, '+1')).toEqual([]);
            const before = planesOf(m);
            const sides = [...m.faces.values()].filter((x) => m.getFaceVertices(x, 'outer').includes(apex));
            for (const sign of [1, -1]) {
                const copy = m.clone();
                const copySides = sides.map((x) => copy.faces.get(x.id)!);
                offsetFaceSet(copy, copySides, sign * 0.05 * f.s);
                expectJointOffset(copy, f, before, new Set(sides.map((x) => x.id)), sign * 0.05 * f.s, [6, 9, 5]);
            }
        });

        it('too far: the split move still has a limit, and a refusal restores the mesh byte for byte', () => {
            const { mesh: m, apex } = pyramid(f);
            const pristine = snapshot(m);
            const moved = side(m, apex, new Vector3(2, 0, 1));
            const plan = planPlaneMove(m, new Map([[moved.id, 1]]));
            // Inward, the face reaches the base's far edge: 2x + z = 2 + t√5 through (0, y, 0).
            expect(plan.min!.t).toBeCloseTo(-2 / K * f.s, 5 - Math.log10(f.s));
            expect(reasonOf(() => offsetFaceSet(m, [moved], -1 * f.s))).not.toBe('did-not-throw');
            expect(snapshot(m)).toBe(pristine);
        });
    });

    it('an inscribed pane rides its host when both are selected, and blocks it when only the host is', () => {
        const m = box(f);
        const top = pick(m, f, Z);
        const vs = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([x, y]) => m.addVertex(P(f, x, y, 1)));
        for (let i = 0; i < 4; i++) sketchDrawSegment(m, vs[i], vs[(i + 1) % 4]);
        expect(top.innerLoops.length).toBe(1);
        expect(validateMesh(m, '+1')).toEqual([]);
        const pane = [...m.faces.values()].find((x) => m.getFaceVertices(x, 'outer').every((v) => vs.includes(v)))!;
        expect(reasonOf(() => offsetFaceSet(m, [top], d))).toBe('coplanar-neighbor');
        const before = planesOf(m);
        offsetFaceSet(m, [top, pane], d);
        expectJointOffset(m, f, before, new Set([top.id, pane.id]), d, [12, 16, 7]);
    });

    it('the spatial index follows the moved vertices', () => {
        const m = box(f);
        const top = pick(m, f, Z);
        offsetFaceSet(m, [top], d);
        for (const v of m.getFaceVertices(top, 'outer')) {
            const hits = m.spatialIndex.query(v.position, 1e-6 * f.s);
            expect(hits.some((h) => h.id === v.id)).toBe(true);
        }
    });
});

describe('solvePlaneVertex', () => {
    const rate = (planes: Array<[Vector3, number]>) =>
        solvePlaneVertex(planes.map(([normal, r]) => ({ normal: normal.clone().normalize(), rate: r })));
    const R = new Matrix4().makeRotationFromEuler(new Euler(0.4, 1.1, -0.7));
    const rot = (v: Vector3) => v.clone().applyMatrix4(R);

    it('one plane: along its normal', () => {
        const s = rate([[rot(Z), 2]]);
        expect(s.ok && s.rate.distanceTo(rot(Z).multiplyScalar(2))).toBeLessThan(1e-12);
    });

    it('two planes: the least-norm solution, with nothing along their shared line', () => {
        const s = rate([[rot(X), 1], [rot(Y), 0]]);
        expect(s.ok && s.rate.distanceTo(rot(X))).toBeLessThan(1e-12);
        const t = rate([[rot(X), 1], [rot(new Vector3(1, 1, 0)), 1]]);
        expect(t.ok && Math.abs(t.rate.dot(rot(Z)))).toBeLessThan(1e-12);
        expect(t.ok && Math.abs(t.rate.dot(rot(X)) - 1)).toBeLessThan(1e-12);
    });

    it('three planes: each is met exactly, held planes included', () => {
        const a = rot(new Vector3(1, 0.2, 0.1));
        const b = rot(new Vector3(-0.3, 1, 0.4));
        const c = rot(new Vector3(0.2, -0.5, 1));
        const s = rate([[a, 1], [b, 0], [c, -2.5]]);
        expect(s.ok).toBe(true);
        if (!s.ok) return;
        expect(Math.abs(a.normalize().dot(s.rate) - 1)).toBeLessThan(1e-12);
        expect(Math.abs(b.normalize().dot(s.rate))).toBeLessThan(1e-12);
        expect(Math.abs(c.normalize().dot(s.rate) + 2.5)).toBeLessThan(1e-12);
    });

    it('coplanar planes merge when they agree and refuse when they do not; an opposite-facing plane agrees on the negative', () => {
        expect(rate([[rot(Z), 1], [rot(Z), 1], [rot(X), 0]]).ok).toBe(true);
        expect(rate([[rot(Z), 1], [rot(Z), 0]])).toEqual({ ok: false, reason: 'coplanar-neighbor' });
        expect(rate([[rot(Z), 1], [rot(neg(Z)), -1]]).ok).toBe(true);
        expect(rate([[rot(Z), 1], [rot(neg(Z)), 1]])).toEqual({ ok: false, reason: 'coplanar-neighbor' });
    });

    it('four planes: concurrent when the rates are consistent, needs-new-edge when they are not', () => {
        const side = (ax: number, ay: number) => rot(new Vector3(ax, ay, 0.5));
        const four: Vector3[] = [side(1, 0), side(0, 1), side(-1, 0), side(0, -1)];
        const all = rate(four.map((n) => [n, 1]));
        expect(all.ok).toBe(true);
        // Opposite faces of this fan satisfy n₁ + n₃ = n₂ + n₄, so the rates
        // are consistent exactly when r₁ + r₃ = r₂ + r₄.
        expect(rate([[four[0], 1], [four[1], 1], [four[2], 0], [four[3], 0]]).ok).toBe(true);
        expect(rate([[four[0], 1], [four[1], 0], [four[2], 0], [four[3], 0]])).toEqual({ ok: false, reason: 'needs-new-edge' });
        expect(rate([[four[0], 1], [four[1], 0], [four[2], 1], [four[3], 0]])).toEqual({ ok: false, reason: 'needs-new-edge' });
    });

    it('three planes through one line are rank 2: solved when consistent, refused when not', () => {
        const a = rot(X);
        const b = rot(Y);
        const c = rot(new Vector3(1, 1, 0));
        const s = rate([[a, 1], [b, 1], [c, Math.SQRT2]]);
        expect(s.ok && s.rate.distanceTo(rot(new Vector3(1, 1, 0)))).toBeLessThan(1e-12);
        expect(rate([[a, 1], [b, 1], [c, 0]])).toEqual({ ok: false, reason: 'needs-new-edge' });
    });

    it('nearly parallel planes are refused, not solved into a huge displacement', () => {
        expect(rate([[rot(Z), 1], [rot(new Vector3(7e-5, 0, 1)), 0]])).toEqual({ ok: false, reason: 'ill-conditioned' });
        // Closer than that they are one plane, and one plane cannot move two ways.
        expect(rate([[rot(Z), 1], [rot(new Vector3(1e-5, 0, 1)), 0]])).toEqual({ ok: false, reason: 'coplanar-neighbor' });
        expect(rate([[rot(X), 1], [rot(Y), 0], [rot(new Vector3(1, 1, 1e-8)), 0]])).toEqual({ ok: false, reason: 'ill-conditioned' });
    });
});
