/**
 * splitFace — a chord from a vertex that carries wires leaves through the
 * right sector.
 *
 * A face's threaded loop visits a vertex once per sector the face has
 * there, so a vertex with wires attached is visited more than once: the
 * foot of a T drawn stem-first twice, a boundary vertex with a slit
 * hanging off it twice. `splitFace` used to look the endpoint up on the
 * simple loop (which sees such a vertex once, or not at all) and, failing
 * that, accepted only a degree-1 slit tip.
 *
 *  - The foot of a T (bar drawn in two halves, the stem attached at the
 *    middle vertex before the second half) matched neither, fell to the
 *    `detectFace` fallback, and the face was NOT divided: F 1, the face's
 *    loop running round one half only, the other half's half-edges still
 *    labeled with the face but on none of its loops. `validateMesh`
 *    passed. On a solid the closed check reported a half-integer genus.
 *  - A chord from a boundary vertex with a slit hanging off it dropped
 *    the slit out of both sub-loops' `.next` chains.
 *  - A chord from a slit tip to a boundary vertex with a slit hanging off
 *    it threaded that slit into whichever sub-face the loop order gave,
 *    not the one it lies in.
 *
 * The arrival is now chosen by the sector the chord leaves through
 * (`resolveSplitArrivalsBySector`). These are the legacy draw path
 * (`makeFaceEdgeWithCrossings`, called directly), which the arrangement
 * route falls back to when it declines.
 *
 * One thing the sector splice needed with it: `promoteFaceSeparatorSlits`
 * took any labeled wire with both ends on the simple boundary for a face
 * separator. A rectangle closed on the tip of a stem leaves the stem a
 * BRIDGE between the outline and the rectangle; promoting it made two
 * faces of one region. A bridge is now left threaded.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import { outerRegionCycle } from './FaceRegion.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type P = [number, number];
type At = (x: number, y: number) => Vector3;
interface Frame { name: string; at: At; scale: number }

const tilted = (scale: number, o: Vector3): At => {
    const u = new Vector3(0.62, 0.71, 0.33).normalize();
    const n = u.clone().cross(new Vector3(-0.4, 0.2, 0.9)).normalize();
    const v = n.clone().cross(u).normalize();
    return (x, y) => o.clone().addScaledVector(u, x * scale).addScaledVector(v, y * scale);
};

const FRAMES: Frame[] = [
    { name: 'z = 0 plane', at: (x, y) => new Vector3(x, y, 0), scale: 1 },
    { name: 'z = 1 plane', at: (x, y) => new Vector3(x, y, 1), scale: 1 },
    { name: 'tilted, off-origin plane', at: tilted(1, new Vector3(13.75, -6.25, 4.5)), scale: 1 },
    { name: 'tilted, off-origin, building scale', at: tilted(40, new Vector3(1375, -625, 450)), scale: 40 },
];

const ORDERS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

/** A 4 × 3 rectangle with a vertex at y = 1 on its left and right edges. */
const RING: P[] = [[0, 0], [4, 0], [4, 1], [4, 3], [0, 3], [0, 1]];
/** The plain rectangle. */
const RING_PLAIN: P[] = [[0, 0], [4, 0], [4, 3], [0, 3]];
/** The same as RING without the vertex on the right edge. */
const RING_LEFT: P[] = [[0, 0], [4, 0], [4, 3], [0, 3], [0, 1]];

const counts = (mesh: HalfEdgeMesh) => [mesh.vertices.size, mesh.halfEdges.size / 2, mesh.faces.size];

/** Rule 22 (loop membership) and rule 11 (rotation closure) are opt-in. */
const validate = (mesh: HalfEdgeMesh, sign?: '+1', closed = false) =>
    validateMesh(mesh, sign, { expectClosed: closed, checkRotationClosure: true, checkLoopMembership: true });

/** Every outgoing half-edge at a vertex is reached by its rotation (the stored ring, ADR-109). */
const rotationReachesEveryEdge = (mesh: HalfEdgeMesh): boolean => {
    const degree = new Map<string, number>();
    for (const h of mesh.halfEdges.values()) {
        const from = h.twin!.vertex.id;
        degree.set(from, (degree.get(from) ?? 0) + 1);
    }
    for (const v of mesh.vertices.values()) {
        if (!v.halfEdge) { if (degree.get(v.id)) return false; continue; }
        let h = v.halfEdge;
        let n = 0;
        do { n++; h = h.rotationNext!; } while (h !== v.halfEdge && n <= mesh.halfEdges.size);
        if (n !== degree.get(v.id)) return false;
    }
    return true;
};

describe('splitFace — the chord leaves a wire-bearing vertex through the right sector', () => {
    for (const frame of FRAMES) {
        const { at, scale } = frame;
        const tol = 1e-6 * at(4, 3).distanceTo(at(0, 0));
        const pt = (p: P) => at(p[0], p[1]);
        const draw = (mesh: HalfEdgeMesh, a: P, b: P) => {
            const va = mesh.findVertexAt(pt(a), tol) ?? mesh.addVertex(pt(a));
            const vb = mesh.findVertexAt(pt(b), tol) ?? mesh.addVertex(pt(b));
            sketchDrawSegment(mesh, va, vb);
        };
        const build = (ring: P[], segments: [P, P][]) => {
            const mesh = new HalfEdgeMesh();
            const warnings: string[] = [];
            mesh.onWarning = (m) => warnings.push(m);
            for (let i = 0; i < ring.length; i++) draw(mesh, ring[i], ring[(i + 1) % ring.length]);
            for (const [a, b] of segments) draw(mesh, a, b);
            return { mesh, warnings };
        };
        /**
         * Area a face's outer region cycle encloses, in fixture units
         * (ADR-109 phase 4: the face's outline with the wires lying in it
         * run out and back, read off the rings — what the threaded loop
         * was while slits were threaded). A wire adds nothing to it,
         * whether it dangles or bridges to an island.
         */
        const area = (mesh: HalfEdgeMesh, face: Face) => {
            const vs = outerRegionCycle(mesh, face).map((h) => h.vertex.position);
            const sum = new Vector3();
            for (let i = 0; i < vs.length; i++) sum.add(new Vector3().crossVectors(vs[i], vs[(i + 1) % vs.length]));
            return sum.length() / 2 / (scale * scale);
        };
        const areas = (mesh: HalfEdgeMesh) =>
            [...mesh.faces.values()].map((f) => area(mesh, f)).sort((a, b) => a - b);
        /** The face whose region (its outer region cycle) carries the wire a → b, both halves. */
        const faceThreading = (mesh: HalfEdgeMesh, a: P, b: P): Face | null => {
            const va = mesh.findVertexAt(pt(a), tol)!;
            const vb = mesh.findVertexAt(pt(b), tol)!;
            for (const face of mesh.faces.values()) {
                const loop = outerRegionCycle(mesh, face);
                const there = loop.some((h) => h.twin!.vertex === va && h.vertex === vb);
                const back = loop.some((h) => h.twin!.vertex === vb && h.vertex === va);
                if (there && back) return face;
            }
            return null;
        };
        const expectSound = (mesh: HalfEdgeMesh, label: string) => {
            expect(validate(mesh), label).toEqual([]);
            expect(rotationReachesEveryEdge(mesh), `${label}: rotation reaches every edge`).toBe(true);
        };
        const expectAreas = (mesh: HalfEdgeMesh, want: number[], label: string) => {
            const got = areas(mesh);
            expect(got.length, label).toBe(want.length);
            got.forEach((a, i) => expect(a, label).toBeCloseTo(want[i], 9));
        };

        describe(frame.name, () => {
            it('a T across a face divides it in every draw order', () => {
                for (const stemTo of [[2, 2], [2, 0.5]] as P[]) for (const order of ORDERS) {
                    const t: [P, P][] = [[[0, 1], [2, 1]], [[2, 1], [4, 1]], [[2, 1], stemTo]];
                    const { mesh, warnings } = build(RING, order.map((i) => t[i]));
                    const label = `stem to y = ${stemTo[1]}, order ${order.join('')}`;
                    expect(counts(mesh), label).toEqual([8, 9, 2]);
                    expectAreas(mesh, [4, 8], label);
                    expectSound(mesh, label);
                    expect(warnings, label).toEqual([]);
                    // The stem is a dead-end wire of the half it lies in.
                    const host = faceThreading(mesh, [2, 1], stemTo);
                    expect(host, label).toBeTruthy();
                    expect(area(mesh, host!), label).toBeCloseTo(stemTo[1] > 1 ? 8 : 4, 9);
                }
            });

            it('wires on both sides of the foot, at the far end, and a T drawn floating first', () => {
                const cases: Record<string, [P, P][]> = {
                    'stems up and down': [[[0, 1], [2, 1]], [[2, 1], [2, 2]], [[2, 1], [2, 0.5]], [[2, 1], [4, 1]]],
                    'a slit above at the far end': [[[4, 1], [3, 2]], [[0, 1], [2, 1]], [[2, 1], [2, 2]], [[2, 1], [4, 1]]],
                    'a slit below at the far end': [[[4, 1], [3, 0.5]], [[0, 1], [2, 1]], [[2, 1], [2, 2]], [[2, 1], [4, 1]]],
                    'stem first, floating': [[[2, 1], [2, 2]], [[2, 1], [0, 1]], [[2, 1], [4, 1]]],
                    'two Ts joined foot to foot': [[[0, 1], [1, 1]], [[1, 1], [1, 2]], [[4, 1], [3, 1]], [[3, 1], [3, 0.5]], [[1, 1], [3, 1]]],
                };
                for (const [label, segments] of Object.entries(cases)) {
                    const { mesh, warnings } = build(RING, segments);
                    expect(mesh.faces.size, label).toBe(2);
                    expectAreas(mesh, [4, 8], label);
                    expectSound(mesh, label);
                    expect(warnings, label).toEqual([]);
                }
                // Each wire is threaded into the half it lies in.
                const far = build(RING, cases['a slit below at the far end']).mesh;
                expect(area(far, faceThreading(far, [4, 1], [3, 0.5])!)).toBeCloseTo(4, 9);
                expect(area(far, faceThreading(far, [2, 1], [2, 2])!)).toBeCloseTo(8, 9);
                const two = build(RING, cases['two Ts joined foot to foot']).mesh;
                expect(area(two, faceThreading(two, [1, 1], [1, 2])!)).toBeCloseTo(8, 9);
                expect(area(two, faceThreading(two, [3, 1], [3, 0.5])!)).toBeCloseTo(4, 9);
            });

            it('a slit hanging off a boundary vertex stays threaded when a chord leaves that vertex', () => {
                // Chord above the slit, then below it: the slit lies in
                // the other sub-face each time.
                const above = build(RING_LEFT, [[[0, 1], [2, 1]], [[0, 1], [4, 3]]]).mesh;
                expect(counts(above)).toEqual([6, 7, 2]);
                expectAreas(above, [4, 8], 'chord above');
                expectSound(above, 'chord above');
                expect(area(above, faceThreading(above, [0, 1], [2, 1])!)).toBeCloseTo(8, 9);

                const below = build(RING_LEFT, [[[0, 1], [2, 1]], [[0, 1], [4, 0]]]).mesh;
                expect(counts(below)).toEqual([6, 7, 2]);
                expectAreas(below, [2, 10], 'chord below');
                expectSound(below, 'chord below');
                expect(area(below, faceThreading(below, [0, 1], [2, 1])!)).toBeCloseTo(10, 9);
            });

            it('a chord from a slit tip to a vertex with its own slit puts that slit in the face it lies in', () => {
                for (const [tip, host] of [[[3, 0.5], 4], [[3, 2], 8]] as [P, number][]) {
                    const { mesh } = build(RING, [[[4, 1], tip], [[0, 1], [2, 1]], [[2, 1], [4, 1]]]);
                    const label = `far slit to y = ${tip[1]}`;
                    expect(counts(mesh), label).toEqual([8, 9, 2]);
                    expectAreas(mesh, [4, 8], label);
                    expectSound(mesh, label);
                    expect(area(mesh, faceThreading(mesh, [4, 1], tip)!), label).toBeCloseTo(host, 9);
                }
            });

            it('a rectangle closed on the tip of a stem: one new face, the stem stays a bridge', () => {
                // Every rotation of the rectangle's four strokes, so the
                // closing stroke starts or ends on the stem's tip, or
                // neither.
                const corners: P[] = [[2, 1], [3, 1], [3, 2], [2, 2]];
                for (let first = 0; first < 4; first++) {
                    const strokes: [P, P][] = [0, 1, 2, 3].map((k) =>
                        [corners[(first + k) % 4], corners[(first + k + 1) % 4]]);
                    const { mesh, warnings } = build(RING_PLAIN, [[[0, 0], [2, 1]], ...strokes]);
                    const label = `first stroke from corner ${first}`;
                    expect(counts(mesh), label).toEqual([8, 9, 2]);
                    expectAreas(mesh, [1, 11], label);
                    expectSound(mesh, label);
                    expect(warnings, label).toEqual([]);
                    // The stem is threaded, both ways, into the face around
                    // the rectangle.
                    expect(area(mesh, faceThreading(mesh, [0, 0], [2, 1])!), label).toBeCloseTo(11, 9);
                }
            });

            // Controls: these divided the face before and are unchanged.
            it('control: the bar in one stroke, the bar in two halves, a bent chain', () => {
                const one = build(RING, [[[0, 1], [4, 1]]]).mesh;
                expect(counts(one)).toEqual([6, 7, 2]);
                const halves = build(RING, [[[0, 1], [2, 1]], [[2, 1], [4, 1]]]).mesh;
                expect(counts(halves)).toEqual([7, 8, 2]);
                const bent = build(RING, [[[0, 1], [1, 2]], [[1, 2], [3, 2]], [[3, 2], [4, 1]]]).mesh;
                expect(counts(bent)).toEqual([8, 9, 2]);
                for (const mesh of [one, halves, bent]) expectSound(mesh, 'control');
            });
        });
    }

    describe('a cuboid', () => {
        it('a diagonal drawn across the top keeps a wire hanging off the diagonal\'s end', () => {
            // Each wire hangs off a corner of the top, off the line of
            // either diagonal; one of the two diagonals ends at that
            // corner, so the chord leaves a wire-bearing vertex there.
            const wires: [P, P][] = [[[0, 0], [1.5, 0.5]], [[4, 0], [2.5, 0.5]], [[4, 3], [2.5, 2.5]], [[0, 3], [1.5, 2.5]]];
            const diagonals: [P, P][] = [[[0, 0], [4, 3]], [[4, 0], [0, 3]], [[4, 3], [0, 0]], [[0, 3], [4, 0]]];
            const top = (p: P) => new Vector3(p[0], p[1], 2);
            for (const [from, to] of wires) for (const [a, b] of diagonals) {
                const mesh = new HalfEdgeMesh();
                addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 2) });
                const tip = mesh.addVertex(top(to));
                sketchDrawSegment(mesh, mesh.findVertexAt(top(from), 1e-6)!, tip);
                // The diagonal, as the Line tool draws it.
                sketchDrawSegment(mesh, mesh.findVertexAt(top(a), 1e-6)!, mesh.findVertexAt(top(b), 1e-6)!);

                const label = `wire from (${from}), diagonal (${a}) → (${b})`;
                expect(counts(mesh), label).toEqual([9, 14, 7]);
                expect(validate(mesh), label).toEqual([]);
                expect(rotationReachesEveryEdge(mesh), label).toBe(true);
            }
        });

        it('a T on the top divides it in every draw order, and the solid stays closed', () => {
            const half = new Vector3(0.5, 0, 0);
            const at: At = (x, y) => new Vector3(x, y, 2);
            for (const order of ORDERS) {
                const mesh = new HalfEdgeMesh();
                addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 2) });
                /** A vertex at `p`, splitting the edge it lies on (as the Line tool does). */
                const endpoint = (p: Vector3) =>
                    mesh.findVertexAt(p, 1e-6)
                    ?? mesh.splitEdgesBySegment(p.clone().sub(half), p.clone().add(half))[0]
                    ?? mesh.addVertex(p);
                const t = [[at(0, 1), at(2, 1)], [at(2, 1), at(4, 1)], [at(2, 1), at(2, 2)]];
                for (const i of order) sketchDrawSegment(mesh, endpoint(t[i][0]), endpoint(t[i][1]));

                const label = `draw order ${order.join('')}`;
                expect(counts(mesh), label).toEqual([12, 17, 7]);
                expect(validate(mesh, '+1', true), label).toEqual([]);
                expect(rotationReachesEveryEdge(mesh), label).toBe(true);
            }
        });
    });
});
