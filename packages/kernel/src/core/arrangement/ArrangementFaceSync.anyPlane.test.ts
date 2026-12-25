/**
 * ADR-080 Phase 3 — the arrangement adopts any plane a draw closes a loop
 * in (decision 2026-10-17, "every plane"). A loop drawn edge by edge
 * in a plane other than z = 0 gets its faces from the arrangement, not
 * from `detectFace`, and they match the legacy route's faces in count,
 * area and plane.
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face, Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import {
    enableEdgeConstructionValidation,
    disableEdgeConstructionValidation,
} from '../half-edge/DevEdgeConstructionValidation';
import { canonicalizePlaneNormal } from '../math/CanonicalPlaneOrientation';
import { addCuboidShell, addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { halfEdgesOfEdge } from '../half-edge/RadialRingCore';
import { isDetachedWire } from '../half-edge/VertexRing';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { sketchDrawCurve, sketchDrawSegment, plainRoute } from './ArrangementFaceSync';

type P = [number, number, number];

function weld(mesh: HalfEdgeMesh, p: P): Vertex {
    const pos = new Vector3(...p);
    return mesh.findVertexAt(pos, 1e-6) ?? mesh.addVertex(pos);
}

type Draw = (mesh: HalfEdgeMesh, a: P, b: P) => unknown;

function draw(mesh: HalfEdgeMesh, a: P, b: P) {
    return sketchDrawSegment(mesh, weld(mesh, a), weld(mesh, b));
}

/** The legacy cutter, called directly. */
function legacyDraw(mesh: HalfEdgeMesh, a: P, b: P) {
    return sketchDrawSegment(mesh, weld(mesh, a), weld(mesh, b));
}

function drawLoop(mesh: HalfEdgeMesh, pts: P[], d: Draw = draw) {
    for (let i = 0; i < pts.length; i++) d(mesh, pts[i], pts[(i + 1) % pts.length]);
}

/** Newell normal of a face's outline; its length is twice the area. */
function newell(mesh: HalfEdgeMesh, face: Face): Vector3 {
    const vs = mesh.getFaceVertices(face).map((v) => v.position);
    const n = new Vector3();
    for (let i = 0; i < vs.length; i++) {
        const p = vs[i];
        const q = vs[(i + 1) % vs.length];
        n.x += (p.y - q.y) * (p.z + q.z);
        n.y += (p.z - q.z) * (p.x + q.x);
        n.z += (p.x - q.x) * (p.y + q.y);
    }
    return n;
}

function areas(mesh: HalfEdgeMesh): number[] {
    return [...mesh.faces.values()].map((f) => newell(mesh, f).length() / 2).sort((a, b) => a - b);
}

/**
 * Build `script` on the arrangement route (counting legacy calls) and
 * with the legacy cutter called directly.
 */
function both(script: (mesh: HalfEdgeMesh, d: Draw) => void) {
    const spy = vi.spyOn(plainRoute, 'draw');
    const on = new HalfEdgeMesh();
    script(on, draw);
    const legacyCalls = spy.mock.calls.length;
    spy.mockRestore();
    const off = new HalfEdgeMesh();
    script(off, legacyDraw);
    return { on, off, legacyCalls };
}

/** A unit square spanned by `u`, `v` at `o`, and the plane's unit normal. */
function square(o: Vector3, u: Vector3, v: Vector3, s = 1): P[] {
    const c = (a: number, b: number): P => {
        const p = o.clone().addScaledVector(u, a * s).addScaledVector(v, b * s);
        return [p.x, p.y, p.z];
    };
    return [c(0, 0), c(1, 0), c(1, 1), c(0, 1)];
}

describe('ADR-080 Phase 3 — the arrangement on any plane', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    const planes: Array<[string, Vector3, Vector3, Vector3]> = [
        ['a vertical wall (x = 2)', new Vector3(2, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)],
        ['a wall facing −y', new Vector3(0, 3, 1), new Vector3(-1, 0, 0), new Vector3(0, 0, 1)],
        ['a raised floor (z = 5)', new Vector3(1, 1, 5), new Vector3(1, 0, 0), new Vector3(0, 1, 0)],
        [
            'a tilted plane',
            new Vector3(0.3, -0.7, 2.1),
            new Vector3(1, 1, 0).normalize(),
            new Vector3(-1, 1, 2).normalize(),
        ],
    ];

    // A free line in space, then a loop drawn from it: the first segment
    // has nothing at its ends and is drawn in the upright plane through
    // it; the rest close in the plane the first two span.
    for (const [name, o, u, v] of planes) {
        it(`${name}: a loop drawn from a free line in space takes no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            const pts = square(o, u, v, 2.5);
            const spy = vi.spyOn(plainRoute, 'draw');
            draw(m, pts[0], pts[1]);
            expect(m.faces.size).toBe(0);
            expect(m.halfEdges.size).toBe(2);
            for (let i = 1; i < 4; i++) draw(m, pts[i], pts[(i + 1) % 4]);
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(validateMesh(m)).toEqual([]);
            expect(areas(m)).toEqual([expect.closeTo(6.25, 9)]);
        });
    }

    for (const [name, o, u, v] of planes) {
        it(`a square drawn on ${name} is one face, made by the arrangement`, () => {
            const pts = square(o, u, v, 2);
            const { on, off, legacyCalls } = both((m, d) => drawLoop(m, pts, d));
            // The first edge has no plane yet (one segment spans none),
            // so at most it goes to the legacy route (none when it lies
            // on z = 0).
            expect(legacyCalls).toBeLessThanOrEqual(1);
            expect(validateMesh(on)).toEqual([]);
            expect(on.faces.size).toBe(1);
            expect(areas(on)).toEqual(areas(off).map((a) => expect.closeTo(a, 9)));
            const n = newell(on, [...on.faces.values()][0]).normalize();
            const plane = new Vector3().crossVectors(u, v);
            // Wound about the plane's canonical normal, as every
            // wire fan in the plane is.
            expect(n.dot(canonicalizePlaneNormal(plane.clone()))).toBeCloseTo(1, 9);
            for (const vert of on.vertices.values()) {
                expect(vert.position.clone().sub(o).dot(plane)).toBeCloseTo(0, 9);
            }
        });
    }

    it('a chord across a wall splits it in two, the halves keeping the plane', () => {
        const o = new Vector3(2, 0, 0);
        const u = new Vector3(0, 1, 0);
        const v = new Vector3(0, 0, 1);
        const pts = square(o, u, v, 2);
        const { on, off, legacyCalls } = both((m, d) => {
            drawLoop(m, pts, d);
            d(m, pts[0], pts[2]);
        });
        expect(legacyCalls).toBe(0); // the first edge is on z = 0
        expect(validateMesh(on)).toEqual([]);
        expect(on.faces.size).toBe(2);
        expect(areas(on)).toEqual(areas(off).map((a) => expect.closeTo(a, 9)));
    });

    it('a wall standing on wires on the ground stays off the ground plane', () => {
        // The bottom edge is on z = 0 and is drawn there; the wall's
        // plane is adopted by the next edge.
        const pts: P[] = [[0, 0, 0], [3, 0, 0], [3, 0, 2], [0, 0, 2]];
        const { on, off } = both((m, d) => drawLoop(m, pts, d));
        expect(validateMesh(on)).toEqual([]);
        expect(on.faces.size).toBe(off.faces.size);
        expect(areas(on)).toEqual(areas(off).map((a) => expect.closeTo(a, 9)));
    });

    it('a wire leaving the wall at a corner keeps the plane from being adopted', () => {
        const o = new Vector3(2, 0, 0);
        const pts = square(o, new Vector3(0, 1, 0), new Vector3(0, 0, 1), 2);
        const { on, off } = both((m, d) => {
            d(m, pts[0], [5, 0, 0]); // off the wall's plane
            drawLoop(m, pts, d);
        });
        expect(validateMesh(on)).toEqual([]);
        expect(on.faces.size).toBe(off.faces.size);
        expect(areas(on)).toEqual(areas(off).map((a) => expect.closeTo(a, 9)));
    });
});

/**
 * Step 2 of the ruling: a plane whose vertices also carry edges off it.
 * The fin case: a wall standing on a corner of a ground face, its top
 * edge running from the corner across the face (the fuzz pin
 * `overlapping-rectangles-null-label`). The legacy route threads the
 * wall into the ground face's loop with no face (or refuses the last
 * edge); the arrangement keeps the ground face as it was and the wall's
 * edge lies on it as a free edge (ADR-110 phase 4's control).
 */
describe('ADR-080 Phase 3, step 2 — a plane that meets faces off it at a vertex', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    // The ground face's frame: its plane is z = 0 in the first frame, tilted
    // and off the origin in the second.
    const frames: Array<[string, (p: P) => P]> = [
        ['on the ground', (p) => p],
        ['tilted, off the origin', (p) => {
            const v = new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7));
            return [v.x, v.y, v.z];
        }],
    ];
    const ground: P[] = [[-2.4, 0, 0], [2.1, 0, 0], [2.1, 2.5, 0], [-2.4, 2.5, 0]];
    const corner: P = [-2.4, 0, 0];
    const inside: P = [0, 1.2, 0];
    const fin: P[] = [inside, [0, 1.2, -3.8], [-2.4, 0, -3.8], corner];

    for (const [name, at] of frames) {
        for (const [order, pts] of [['from inside the face', fin], ['from the corner', [corner, ...fin.slice(0, 3)]]] as const) {
            it(`${name}: a wall drawn ${order} closes as its own face; the ground face keeps its outline`, () => {
                const m = new HalfEdgeMesh();
                drawLoop(m, ground.map(at));
                const groundFace = [...m.faces.values()][0];
                drawLoop(m, pts.map(at));
                expect(validateMesh(m)).toEqual([]);
                expect(m.faces.size).toBe(2);
                expect(m.faces.get(groundFace.id)).toBe(groundFace);
                expect(m.getFaceVertices(groundFace)).toHaveLength(4);
                const wall = [...m.faces.values()].find((f) => f !== groundFace)!;
                expect(m.getFaceVertices(wall)).toHaveLength(4);
                const plane = new Vector3().crossVectors(
                    new Vector3(...at(fin[1])).sub(new Vector3(...at(fin[0]))),
                    new Vector3(...at(fin[3])).sub(new Vector3(...at(fin[0]))),
                ).normalize();
                expect(newell(m, wall).normalize().dot(canonicalizePlaneNormal(plane))).toBeCloseTo(1, 9);
                expect(newell(m, wall).length() / 2).toBeCloseTo(Math.hypot(2.4, 1.2) * 3.8, 9);
            });
        }
    }

    // A wall standing on an edge of the ground face: that edge is in both
    // planes. Whichever plane is drawn second, its face takes the free
    // half of the shared edge and the other face keeps its own.
    const wall: P[] = [[2.1, 0, 0], [2.1, 2.5, 0], [2.1, 2.5, 1.9], [2.1, 0, 1.9]];
    for (const [name, at] of frames) {
        for (const [order, first, second] of [['ground first', ground, wall], ['wall first', wall, ground]] as const) {
            it(`${name}: a wall on an edge of the ground face, ${order}: two faces sharing the edge`, () => {
                const m = new HalfEdgeMesh();
                drawLoop(m, first.map(at));
                const spy = vi.spyOn(plainRoute, 'draw');
                drawLoop(m, second.map(at));
                const legacy = spy.mock.calls.length;
                spy.mockRestore();
                // The shared edge, drawn again, is legacy's no-op.
                expect(legacy).toBeLessThanOrEqual(1);
                expect(validateMesh(m)).toEqual([]);
                expect(m.faces.size).toBe(2);
                expect(areas(m)).toEqual([expect.closeTo(2.5 * 1.9, 9), expect.closeTo(4.5 * 2.5, 9)]);
                for (const f of m.faces.values()) expect(m.getFaceVertices(f)).toHaveLength(4);
                const shared = [...m.halfEdges.values()].filter((h) => h.face && h.twin?.face && h.face !== h.twin.face);
                expect(shared).toHaveLength(2);
                // The second face may be wound against its plane's normal
                // (it suits the first); a chord across it still divides it.
                draw(m, at(second[0]), at(second[2]));
                expect(validateMesh(m)).toEqual([]);
                expect(m.faces.size).toBe(3);
            });
        }
    }

    // A line across the ground that crosses the wall's base: the base is
    // split there, the wall with it, and the ground face is divided where
    // the line runs across it.
    for (const [name, at] of frames) {
        for (const [order, first, second] of [['ground first', ground, wall], ['wall first', wall, ground]] as const) {
            it(`${name}, ${order}: a line crossing the wall's base splits the base and the wall`, () => {
                const m = new HalfEdgeMesh();
                drawLoop(m, first.map(at));
                drawLoop(m, second.map(at));
                const wallFace = [...m.faces.values()].find((f) => m.getFaceVertices(f).some((v) => v.position.distanceTo(new Vector3(...at([2.1, 0, 1.9]))) < 1e-9))!;
                const spy = vi.spyOn(plainRoute, 'draw');
                draw(m, at([1.1, -0.5, 0]), at([3.1, 2.0, 0]));
                const legacy = spy.mock.calls.length;
                spy.mockRestore();
                expect(legacy).toBe(0);
                expect(validateMesh(m)).toEqual([]);
                expect(m.faces.size).toBe(3);
                expect(m.faces.get(wallFace.id)).toBe(wallFace);
                expect(m.getFaceVertices(wallFace)).toHaveLength(5);
                expect(newell(m, wallFace).length() / 2).toBeCloseTo(2.5 * 1.9, 9);
                const foot = new Vector3(...at([2.1, 0.75, 0]));
                expect(m.getFaceVertices(wallFace).some((v) => v.position.distanceTo(foot) < 1e-9)).toBe(true);
                expect(areas(m)).toEqual([
                    expect.closeTo(0.6 * 0.75 / 2, 9), expect.closeTo(2.5 * 1.9, 9), expect.closeTo(4.5 * 2.5 - 0.6 * 0.75 / 2, 9),
                ]);
            });
        }
    }

    // A ground face drawn across a leaning wall's base, round one end of it:
    // the piece of the base inside the face would be the wall's edge lying
    // in the face, so the draw is left to the legacy path, which keeps the
    // mesh valid (found by the tool-fuzz soak, 2026-10-18).
    for (const [name, at] of frames) {
        it(`${name}: a face drawn round one end of a leaning wall's base leaves a valid mesh`, () => {
            const m = new HalfEdgeMesh();
            drawLoop(m, ([[-5.5, -4, 0], [-4.5, -5, 1.5], [-0.5, -1, 1.5], [-1.5, 0, 0]] as P[]).map(at));
            drawLoop(m, ([[4, -1, 0], [4, 3, 0], [-3.5, 3, 0], [-3.5, -1, 0]] as P[]).map(at));
            expect(validateMesh(m)).toEqual([]);
            expect(m.faces.size).toBe(2);
        });
    }

    // Two walls standing on one ground edge (a wall and a leaning one,
    // as two pushed faces leave between them): that edge has a wall on
    // each side, both halves off the ground. A rectangle drawn elsewhere
    // on the ground is the ground's (the whole plane declined before
    // 2026-10-18).
    for (const [name, at] of frames) {
        it(`${name}: a rectangle beside two walls on one ground edge takes no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            drawLoop(m, ([[0, 0, 0], [3, 0, 0], [3, 0, 2], [0, 0, 2]] as P[]).map(at));
            drawLoop(m, ([[0, 0, 0], [3, 0, 0], [3, 1, 2], [0, 1, 2]] as P[]).map(at));
            expect(m.faces.size).toBe(2);
            const spy = vi.spyOn(plainRoute, 'draw');
            drawLoop(m, ([[5, -1, 0], [7, -1, 0], [7, 2, 0], [5, 2, 0]] as P[]).map(at));
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(validateMesh(m)).toEqual([]);
            expect(m.faces.size).toBe(3);
        });
    }

    it('the ground face goes into the opening of the wall plane it points into', () => {
        // At the corner the wall's plane holds a sloping and a vertical edge
        // with the wall between them, and a wire going up. The ground face's
        // corner points along +d, between the wire and the sloping edge.
        const m = new HalfEdgeMesh();
        drawLoop(m, [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]]);
        const d = new Vector3(1, -0.3, 0).normalize();
        const tilt: P = [d.x, d.y, -1];
        const down: P = [0, 0, -1.5];
        draw(m, [0, 0, 0], [0, 0, 1.2]); // the wire up
        const spy = vi.spyOn(plainRoute, 'draw');
        drawLoop(m, [[0, 0, 0], tilt, down]);
        expect(spy).not.toHaveBeenCalled();
        spy.mockRestore();
        expect(validateMesh(m)).toEqual([]);
        expect(m.faces.size).toBe(2);
        const o = m.findVertexAt(new Vector3(0, 0, 0), 1e-9)!;
        const ring: Vertex[] = [];
        let h = o.halfEdge!;
        do {
            ring.push(h.vertex);
            h = h.rotationNext!;
        } while (h !== o.halfEdge);
        const name = (v: Vertex) => {
            const p = v.position;
            if (p.z > 1) return 'up';
            if (p.z < -1.2) return 'down';
            if (p.z < 0) return 'tilt';
            return p.x > 1 ? 'x' : 'y';
        };
        const names = ring.map(name);
        const ground = (n: string) => n === 'x' || n === 'y';
        const i = names.findIndex((n, k) => ground(n) && ground(names[(k + 1) % names.length]));
        const around = [names[(i + names.length - 1) % names.length], names[(i + 2) % names.length]];
        expect(names).toHaveLength(5);
        expect(new Set(around)).toEqual(new Set(['up', 'tilt']));
    });
});

// A draw from a solid's corner, every face round the corner off the
// draw's plane (the corner's fan is closed): the plane's members are
// placed together in one sector of the fan (before 2026-10-18 the whole
// plane declined to the legacy route).
describe("ADR-080 Phase 3, step 2 — a draw from a solid's corner", () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    function box(): HalfEdgeMesh {
        const m = new HalfEdgeMesh();
        addCuboidShell(m, { min: new Vector3(0, 0, 1), max: new Vector3(2, 2, 2) });
        return m;
    }

    it('a line out of the corner takes no legacy draw', () => {
        const m = box();
        const spy = vi.spyOn(plainRoute, 'draw');
        draw(m, [2, 2, 2], [3, 3.5, 2.5]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(validateMesh(m)).toEqual([]);
        expect(m.faces.size).toBe(6);
    });

    // A face with a corner on the solid's would be a second fan at that
    // vertex (ADR-034 property 4): the triangle stays lines, as on the
    // legacy route.
    it('a triangle out of the corner leaves a valid mesh and no new face', () => {
        const m = box();
        drawLoop(m, [[2, 2, 2], [3, 3.5, 2.5], [4, 2.5, 3]]);
        expect(validateMesh(m)).toEqual([]);
        expect(m.faces.size).toBe(6);
    });
});

// A loop through a wall, the wall off its plane: the closing edge passes
// through the wall unsplit, as on the legacy route (before 2026-10-18 an
// edge piercing the wall declined the plane).
describe('ADR-080 Phase 3, step 2 — a loop drawn through a face off its plane', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('a triangle from a wall\'s corner through the wall is its own face and takes no legacy draw', () => {
        const script = (m: HalfEdgeMesh, d: Draw) => {
            drawLoop(m, [[0, 0, 0], [2, 0, 0], [2, 0, 2], [0, 0, 2]], d);
            // From the wall's top corner, its far edge crossing the wall
            // at (1.5, 0, 1.5).
            drawLoop(m, [[2, 0, 2], [1.5, 1, 1.5], [1.5, -1, 1.5]], d);
        };
        const { on, off, legacyCalls } = both(script);
        expect(legacyCalls).toBe(0);
        expect(validateMesh(on)).toEqual([]);
        expect(on.faces.size).toBe(2);
        expect(areas(on)).toEqual(areas(off));
    });
});

// A draw is adopted with the part of its plane it can reach: geometry
// elsewhere in the plane that the arrangement cannot take (here two wires
// lying one on the other, not joined) no longer sends the draw to the
// legacy route (before 2026-10-18 the whole plane declined).
describe('ADR-080 Phase 3 — the part of the plane a draw can reach', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    function stacked(): HalfEdgeMesh {
        const m = new HalfEdgeMesh();
        for (let i = 0; i < 2; i++) {
            const v = m.addVertex(new Vector3(-6, -6, 0));
            m.makeEdgeVertex(v, new Vector3(-4, -5, 0));
        }
        return m;
    }

    it('a square far from two stacked wires takes no legacy draw', () => {
        const m = stacked();
        const spy = vi.spyOn(plainRoute, 'draw');
        drawLoop(m, [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(m.faces.size).toBe(1);
    });

    it('a square round the stacked wires still declines', () => {
        const m = stacked();
        const spy = vi.spyOn(plainRoute, 'draw');
        drawLoop(m, [[-8, -8, 0], [0, -8, 0], [0, 0, 0], [-8, 0, 0]]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBeGreaterThan(0);
    });
});

// Two edges off the plane at one vertex (each its own block: no face
// joins them), both in the opening the plane leaves there: they keep the
// order the vertex's ring gives them (before 2026-10-18 the plane
// declined to the legacy route).
describe('ADR-080 Phase 3, step 2 — two blocks off the plane in one opening', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    function fins(): HalfEdgeMesh {
        const m = new HalfEdgeMesh();
        draw(m, [0, 0, 0], [-1, 1, 1]);
        draw(m, [0, 0, 0], [-1, -1, 1]);
        draw(m, [0, 0, 0], [2, 0, 0]);
        return m;
    }

    it('a triangle cornered between them takes no legacy draw', () => {
        const m = fins();
        const spy = vi.spyOn(plainRoute, 'draw');
        draw(m, [0, 0, 0], [0, 2, 0]);
        draw(m, [0, 2, 0], [2, 0, 0]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(validateMesh(m)).toEqual([]);
        expect(m.faces.size).toBe(1);
    });
});

// A wire standing square to the plane at a vertex where the plane leaves
// more than one opening: it lies in none more than another, so the first
// takes it (before 2026-10-18 it had no direction in the plane and the
// plane declined to the legacy route).
describe('ADR-080 Phase 3, step 2 — a wire square to the plane at a vertex with two openings', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('a triangle cornered beside it takes no legacy draw', () => {
        const m = new HalfEdgeMesh();
        draw(m, [0, 0, 0], [0, 0, 1]);
        draw(m, [0, 0, 0], [-2, 0, 0]);
        draw(m, [0, 0, 0], [2, 0, 0]);
        const spy = vi.spyOn(plainRoute, 'draw');
        draw(m, [0, 0, 0], [0, 2, 0]);
        draw(m, [0, 2, 0], [2, 0, 0]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(validateMesh(m)).toEqual([]);
        expect(m.faces.size).toBe(1);
    });
});

// A line standing up from a point inside a face (the first edge of a wall
// drawn from inside a floor) touches the face only at its foot: it is a
// free line, drawn in the upright plane through it (before 2026-10-18 the
// touch counted as lying on the face, and the draw went to the legacy
// route).
describe('ADR-080 Phase 3, step 2 — a line standing up from inside a face', () => {
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    it('takes no legacy draw and leaves the face whole', () => {
        const m = new HalfEdgeMesh();
        drawLoop(m, [[0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0]]);
        const spy = vi.spyOn(plainRoute, 'draw');
        draw(m, [1, 1, 0], [1, 1, 2]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(validateMesh(m)).toEqual([]);
        expect(areas(m)).toEqual([expect.closeTo(6, 9)]);
        expect(m.halfEdges.size / 2).toBe(5);
    });
});

// A straight edge drawn again over one already there is that edge: the
// draw changes nothing and takes no legacy route (before 2026-10-19 it
// went to the legacy route). A straight edge between two vertices an arc
// joins is not an edge drawn again: it is a new edge beside the arc.
describe('ADR-080 Phase 3, step 2 — an edge drawn again, and a chord beside an arc', () => {
    beforeAll(async () => { await loadCurveIntersectionSolver(); });
    beforeEach(() => {
        enableEdgeConstructionValidation();
    });
    afterEach(() => {
        disableEdgeConstructionValidation();
    });

    // A plane tilted off z = 0, so the draw reaches the other planes' route.
    const o = new Vector3(1, -2, 3);
    const u = new Vector3(1, 0, 1).normalize();
    const v = new Vector3(0, 1, 0);
    const at = (x: number, y: number): P => o.clone().addScaledVector(u, x).addScaledVector(v, y).toArray() as P;

    it('a straight edge drawn again is the edge, and the face stays', () => {
        const m = new HalfEdgeMesh();
        drawLoop(m, [at(0, 0), at(3, 0), at(3, 2), at(0, 2)]);
        const edges = m.halfEdges.size;
        const spy = vi.spyOn(plainRoute, 'draw');
        const drawn = draw(m, at(3, 0), at(3, 2));
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(drawn).toHaveLength(1);
        expect(drawn[0].vertex.position.distanceTo(new Vector3(...at(3, 2)))).toBeLessThan(1e-9);
        expect(m.halfEdges.size).toBe(edges);
        expect(areas(m)).toEqual([expect.closeTo(6, 9)]);
        expect(validateMesh(m)).toEqual([]);
    });

    it('a chord between the ends of an arc of a disc divides the disc', () => {
        const m = new HalfEdgeMesh();
        const p = [0, 1, 2].map((i) => at(Math.cos((2 * Math.PI * i) / 3), Math.sin((2 * Math.PI * i) / 3)));
        const mid = (i: number) => at(Math.cos((2 * Math.PI * (i + 0.5)) / 3), Math.sin((2 * Math.PI * (i + 0.5)) / 3));
        const vs = p.map((q) => weld(m, q));
        for (let i = 0; i < 3; i++) {
            const arc = arcFromThreePoints(new Vector3(...p[i]), new Vector3(...mid(i)), new Vector3(...p[(i + 1) % 3]));
            sketchDrawCurve(m, vs[i], vs[(i + 1) % 3], arc, true);
        }
        expect(m.faces.size).toBe(1);
        const spy = vi.spyOn(plainRoute, 'draw');
        draw(m, p[0], p[1]);
        const legacy = spy.mock.calls.length;
        spy.mockRestore();
        expect(legacy).toBe(0);
        expect(m.faces.size).toBe(2);
        expect(validateMesh(m)).toEqual([]);
    });
});

describe("ADR-080 Phase 3, step 2 — ground drawn against the edge of a box sunk to its top", () => {
    // A box pushed down into the ground: its top is a face of the ground
    // plane, its sides hang below. A rectangle on the ground outside it,
    // with a side along part of the top's edge, needs a third use of that
    // edge: the arrangement leaves the rectangle's edges wires, and the
    // loop they close through the edge is a face of its own, joined to it
    // (ADR-110 phase 4). Before, the plane declined and the legacy route
    // laid a second edge over the box's.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['on the ground', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the rectangle is a face joined to the top's edge, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            addOrientedCuboidShell(m, [at([0, 0, 0]), at([2, 0, 0]), at([2, 2, 0]), at([0, 2, 0])], -1);
            expect(m.faces.size).toBe(6);
            const spy = vi.spyOn(plainRoute, 'draw');
            const c = ([[2, 0.5, 0], [4, 0.5, 0], [4, 1.5, 0], [2, 1.5, 0]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, c[i], c[(i + 1) % 4]);
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(m.faces.size).toBe(7);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a line on the ground from a point that only wires off it leave', () => {
    // Two lines standing up from one ground point, leaning apart: the
    // ground's first line from that point has no member of the plane
    // already there to count the two from. With only wires at the point
    // the vertex sort places the new line among them; before, the plane
    // declined and the draw went to the legacy route.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['on the ground', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the line is drawn with no legacy draw and the rings stay rings`, () => {
            const m = new HalfEdgeMesh();
            const o = resolveDrawVertex(m, at([0, 0, 0]));
            sketchDrawSegment(m, o, resolveDrawVertex(m, at([1, 0.2, 1])));
            sketchDrawSegment(m, o, resolveDrawVertex(m, at([-1, 0.3, 1])));
            sketchDrawSegment(m, resolveDrawVertex(m, at([0, 2, 0])), resolveDrawVertex(m, at([1, 2, 0])));
            const spy = vi.spyOn(plainRoute, 'draw');
            sketchDrawSegment(m, o, resolveDrawVertex(m, at([0, 2, 0])));
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(m.faces.size).toBe(0);
            expect(m.halfEdges.size / 2).toBe(4);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});

describe("ADR-080 Phase 3, step 2 — a line out from a box's corner along the line of one of its edges", () => {
    // Every corner round the box's top corner is a face's, one of them in
    // the plane of the side the line lies in: the fan is closed, so the
    // new wire goes where the vertex sort places it, as at a corner with
    // no face in the plane. Before, the plane declined (the block of faces
    // off it was joined to the plane's members on both sides).
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['on the ground', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the line is a wire, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            addOrientedCuboidShell(m, [at([0, 0, 0]), at([2, 0, 0]), at([2, 2, 0]), at([0, 2, 0])], 2);
            const spy = vi.spyOn(plainRoute, 'draw');
            sketchDrawSegment(m, resolveDrawVertex(m, at([2, 0, 2])), resolveDrawVertex(m, at([2, -1.5, 2])));
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(m.faces.size).toBe(6);
            expect(m.halfEdges.size / 2).toBe(13);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a line on the ground through the foot of a line standing on it', () => {
    // The foot has no edge in the ground plane, so the plane sees it only
    // as an anchor on the segment, where the arrangement would not split.
    // The draw is two draws, through the foot, as the kernel's cutter
    // welds it; before, it went to the legacy route.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['on the ground', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the line is split at the foot, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            const foot = resolveDrawVertex(m, at([1, 0, 0]));
            sketchDrawSegment(m, foot, resolveDrawVertex(m, at([1, 0.2, 1.5])));
            sketchDrawSegment(m, resolveDrawVertex(m, at([0, 1, 0])), resolveDrawVertex(m, at([0, 2, 0])));
            const spy = vi.spyOn(plainRoute, 'draw');
            const drawn = sketchDrawSegment(m, resolveDrawVertex(m, at([0, 0, 0])), resolveDrawVertex(m, at([2, 0, 0])));
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(drawn).toHaveLength(2);
            expect(drawn[0].vertex).toBe(foot);
            expect(m.halfEdges.size / 2).toBe(4);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a line leaving a point of a face off the plane where a wire also leaves', () => {
    // A pentagon standing upright, a wire out of the middle of its bottom
    // edge, and a line from there off the pentagon's plane: the plane of
    // the draw holds only the line, so the faces round the point decide
    // where it goes. It stands over the pentagon's corner there, or in
    // the opening, and goes in the gap the kernel's sorts would give it.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['on the ground', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    const pentagon: P[] = [[0, -1, 0], [0, 0, 0], [0, 1, 0], [0, 1, 1], [0, -1, 1]];
    const checks = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true };
    for (const [name, at] of frames) {
        for (const tip of [[1, 0, 0.5], [1, 0.5, -0.4], [-1, 0.2, -0.4]] as P[]) {
            it(`${name}: a line to (${tip.join(', ')}) is drawn with no legacy draw`, () => {
                const m = new HalfEdgeMesh();
                const loop = pentagon.map((p) => resolveDrawVertex(m, at(p)));
                for (let i = 0; i < loop.length; i++) sketchDrawSegment(m, loop[i], loop[(i + 1) % loop.length]);
                sketchDrawSegment(m, loop[1], resolveDrawVertex(m, at([-0.5, 0.3, 0.6])));
                const faces = m.faces.size;
                const spy = vi.spyOn(plainRoute, 'draw');
                sketchDrawSegment(m, loop[1], resolveDrawVertex(m, at(tip)));
                const legacy = spy.mock.calls.length;
                spy.mockRestore();
                expect(legacy).toBe(0);
                expect(m.faces.size).toBe(faces);
                expect(m.halfEdges.size / 2).toBe(7);
                expect(validateMesh(m, undefined, checks)).toEqual([]);
            });
        }
        it(`${name}: a triangle closed off the plane from that point is a face`, () => {
            const m = new HalfEdgeMesh();
            const loop = pentagon.map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < loop.length; i++) sketchDrawSegment(m, loop[i], loop[(i + 1) % loop.length]);
            sketchDrawSegment(m, loop[1], resolveDrawVertex(m, at([-0.5, 0.3, 0.6])));
            const faces = m.faces.size;
            const a = resolveDrawVertex(m, at([1, -0.5, 0.5]));
            const b = resolveDrawVertex(m, at([1, 0.5, 0.5]));
            sketchDrawSegment(m, loop[1], a);
            sketchDrawSegment(m, a, b);
            sketchDrawSegment(m, b, loop[1]);
            expect(m.faces.size).toBe(faces + 1);
            expect(validateMesh(m, undefined, checks)).toEqual([]);
        });
        it(`${name}: a triangle under a face's corner that holds a wire keeps the face's corner`, () => {
            // The triangle's plane sees the face's two edges and the wire as
            // members off it; the wire lies in the face's corner, and the
            // two edges stay together round it.
            const m = new HalfEdgeMesh();
            const sq = ([[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < sq.length; i++) sketchDrawSegment(m, sq[i], sq[(i + 1) % sq.length]);
            sketchDrawSegment(m, sq[0], resolveDrawVertex(m, at([0.6, 1.1, 0])));
            const faces = m.faces.size;
            for (const tips of [[[-1, 0.4, -1], [0.3, -1, -1.2]], [[1.2, 0.3, -1], [0.4, 1.4, -0.8]]] as P[][]) {
                const a = resolveDrawVertex(m, at(tips[0]));
                const b = resolveDrawVertex(m, at(tips[1]));
                sketchDrawSegment(m, sq[0], a);
                sketchDrawSegment(m, a, b);
                sketchDrawSegment(m, b, sq[0]);
            }
            expect(m.faces.size).toBe(faces + 2);
            expect(validateMesh(m, undefined, checks)).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a plane an arc stands on', () => {
    // Half a circle standing on the ground, its ends on it: it meets the
    // ground only at its ends, which are anchors, as a straight edge
    // leaving the plane would be. Before, any curve with both ends on the
    // plane that did not lie in it sent the draw to the legacy route.
    beforeAll(async () => { await loadCurveIntersectionSolver(); });
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['on the ground', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    const checks = { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true };
    for (const [name, at] of frames) {
        it(`${name}: a loop drawn through the arc's ends is a face, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            const a = resolveDrawVertex(m, at([0, 0, 0]));
            const b = resolveDrawVertex(m, at([2, 0, 0]));
            sketchDrawCurve(m, a, b, arcFromThreePoints(at([0, 0, 0]), at([1, 0, 1]), at([2, 0, 0])), true);
            const c = resolveDrawVertex(m, at([2, 2, 0]));
            const d = resolveDrawVertex(m, at([0, 2, 0]));
            const e = resolveDrawVertex(m, at([1, -1, 0]));
            const spy = vi.spyOn(plainRoute, 'draw');
            sketchDrawSegment(m, a, e);
            sketchDrawSegment(m, e, b);
            sketchDrawSegment(m, b, c);
            sketchDrawSegment(m, c, d);
            sketchDrawSegment(m, d, a);
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(m.halfEdges.size / 2).toBe(6);
            expect(m.faces.size).toBe(1);
            expect(validateMesh(m, undefined, checks)).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a loop that would touch a solid only at a corner', () => {
    // A face of the plane whose only contact with a box is one corner
    // would make a second fan at that vertex (ADR-034 property 4). The
    // arrangement refuses it itself (decision "Refuse explicitly",
    // 2026-10-21): the loop stays wires, as the legacy route leaves it,
    // and no draw is handed to the legacy route.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['axis-aligned', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the triangle is drawn as wires, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            const box = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, box[i], box[(i + 1) % 4]);
            const top = ([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, top[i], top[(i + 1) % 4]);
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, box[i], top[i]);
            expect(m.faces.size).toBe(6);
            const edges = m.halfEdges.size / 2;
            const pts = ([[2, 1.3, 1.6], [1.4, 2, 1.7]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            const spy = vi.spyOn(plainRoute, 'draw');
            sketchDrawSegment(m, top[2], pts[0]);
            sketchDrawSegment(m, pts[0], pts[1]);
            sketchDrawSegment(m, pts[1], top[2]);
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(m.faces.size).toBe(6);
            expect(m.halfEdges.size / 2).toBe(edges + 3);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a fin drawn on a solid\'s edge that lies in its plane', () => {
    // A triangle in the diagonal plane of a box, with one side on the
    // box's vertical edge: the edge is in the plane with both halves on
    // faces off it, so the new face is not a face of the plane beside a
    // face of the box but a sheet joined to the edge as another use
    // (ADR-110 phase 4). The arrangement makes it; no legacy draw.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['axis-aligned', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the fin is a face joined to the edge, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            const box = ([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, box[i], box[(i + 1) % 4]);
            const top = ([[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, top[i], top[(i + 1) % 4]);
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, box[i], top[i]);
            expect(m.faces.size).toBe(6);
            const apex = resolveDrawVertex(m, at([2, 2, 0.5]));
            const spy = vi.spyOn(plainRoute, 'draw');
            sketchDrawSegment(m, top[2], apex);
            sketchDrawSegment(m, apex, box[2]);
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            expect(m.faces.size).toBe(7);
            const e = m.findHalfEdge(box[2], top[2])!;
            expect(halfEdgesOfEdge(e).length).toBe(4);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});

describe('ADR-080 Phase 3, step 2 — a line to a point inside a floor where a wire stands', () => {
    // Faces of the plane all round the point once the line reaches it (a
    // slit into the floor): the wire standing there lies in the floor's
    // corner its direction in the plane falls in, as a detached wire; the
    // floor's loop does not run up it. No legacy draw.
    const frames: Array<[string, (p: P) => Vector3]> = [
        ['axis-aligned', (p) => new Vector3(...p)],
        ['tilted, off the origin', (p) => new Vector3(...p).applyAxisAngle(new Vector3(1, 2, 0.5).normalize(), 0.7).add(new Vector3(3.1, -2.2, 1.7))],
    ];
    for (const [name, at] of frames) {
        it(`${name}: the slit and then the chord through the point divide the floor, with no legacy draw`, () => {
            const m = new HalfEdgeMesh();
            const c = ([[0, 0, 0], [4, 0, 0], [4, 4, 0], [0, 4, 0]] as P[]).map((p) => resolveDrawVertex(m, at(p)));
            for (let i = 0; i < 4; i++) sketchDrawSegment(m, c[i], c[(i + 1) % 4]);
            const p = resolveDrawVertex(m, at([2, 1.5, 0]));
            const top = resolveDrawVertex(m, at([2.3, 1.2, 3]));
            sketchDrawSegment(m, p, top);
            const spy = vi.spyOn(plainRoute, 'draw');
            sketchDrawSegment(m, c[0], p);
            const legacy = spy.mock.calls.length;
            spy.mockRestore();
            expect(legacy).toBe(0);
            sketchDrawSegment(m, p, c[2]);
            expect(m.faces.size).toBe(2);
            for (const f of m.faces.values()) expect(m.getFaceVertices(f)).not.toContain(top);
            expect(isDetachedWire(m.findHalfEdge(p, top)!)).toBe(true);
            expect(validateMesh(m, undefined, { checkLoopMembership: true, checkFaceLiveness: true, checkRotationRing: true, checkRadialRing: true })).toEqual([]);
        });
    }
});
