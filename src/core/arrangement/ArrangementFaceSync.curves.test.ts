/**
 * ADR-108 K6 — curves drawn on a face go through the ADR-080 arrangement,
 * the same path as a drawn line.
 *
 * Each case is checked against closed forms (circular-segment, lens and
 * disc areas; an independent dense quadrature for the Bézier), exact
 * V / E / F / H, and `validateMesh` with the opt-in rules 20 (coplanar
 * fold), 22 (loop membership) and 23 (face liveness). "Routed" is
 * established by the legacy arc entry point (`makeArcEdgeWithCrossings`)
 * never being called.
 *
 * Frames: the z = 0 sketch plane (sketch route), and a plane tilted and
 * moved off the origin, at unit and at building scale (the coplanar-cluster
 * route). A circle crossing a SHEET's own boundary is a sketch-plane case
 * only: off z = 0 the bulge falls outside every face cluster and the draw
 * goes to the legacy route (pinned below).
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { densifyLoop, newellNormal } from '../half-edge/ShortCurvedLoop';
import { arcFromThreePoints } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { eraseEdges } from '../controller/EraseController';
import { resolveDrawVertex, commitCircle } from '../controller/DrawCommit';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { sketchDrawCurve, sketchDrawSegment, legacyRoute } from './ArrangementFaceSync';
import { makeBezierEdgeWithCrossings } from '../half-edge/BezierCrossings';
import { kernelLine } from '../half-edge/KernelLine.testutil';

beforeAll(async () => {
    await loadCurveIntersectionSolver();
});

afterEach(() => {
    vi.restoreAllMocks();
});

type Frame = { name: string; m: Matrix4; s: number };
const SKETCH: Frame = { name: 'z = 0 sketch plane', m: new Matrix4(), s: 1 };
const TILTED: Frame = {
    name: 'tilted, off-origin plane',
    m: new Matrix4().compose(
        new Vector3(-21.3, 8.9, 4.4),
        new Quaternion().setFromAxisAngle(new Vector3(-0.6, 0.2, 0.77).normalize(), 2.05),
        new Vector3(1, 1, 1),
    ),
    s: 1,
};
const BUILDING: Frame = {
    name: 'building scale, tilted, off-origin plane',
    m: new Matrix4().compose(
        new Vector3(1412.5, -836.25, 311.75),
        new Quaternion().setFromAxisAngle(new Vector3(0.3, -0.85, 0.42).normalize(), 0.93),
        new Vector3(40, 40, 40),
    ),
    s: 40,
};

const P = (f: Frame, x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(f.m);
const segmentArea = (r: number, d: number) => r * r * Math.acos(d / r) - d * Math.sqrt(r * r - d * d);

function strict(mesh: HalfEdgeMesh, sign?: '+1') {
    return validateMesh(mesh, sign, { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true });
}

/** Net area of a face, read on its curves (outer loop minus holes). */
function faceArea(mesh: HalfEdgeMesh, face: Face): number {
    const outer = newellNormal(densifyLoop(mesh.getFaceHalfEdges(face, 'outer') as HalfEdge[], 1e-6)).length() / 2;
    let holes = 0;
    for (let i = 0; i < face.innerLoops.length; i++) {
        holes += newellNormal(densifyLoop(mesh.getFaceHalfEdges(face, i) as HalfEdge[], 1e-6)).length() / 2;
    }
    return outer - holes;
}

function expectAreas(mesh: HalfEdgeMesh, expected: number[], scale: number) {
    const actual = [...mesh.faces.values()].map((f) => faceArea(mesh, f) / (scale * scale)).sort((a, b) => a - b);
    const e = [...expected].sort((a, b) => a - b);
    expect(actual.length).toBe(e.length);
    actual.forEach((a, i) => expect(Math.abs(a - e[i])).toBeLessThan(5e-6 * Math.max(1, e[i])));
}

/**
 * Three 120° arcs of a circle, through `sketchDrawCurve` (the Circle tool's
 * fallback), or through the legacy cutter called directly when `legacy`.
 */
function drawCircle(mesh: HalfEdgeMesh, f: Frame, cx: number, cy: number, r: number, phaseDeg: number, legacy = false): HalfEdge[] {
    const at = (deg: number) => {
        const t = ((deg + phaseDeg) * Math.PI) / 180;
        return P(f, cx + r * Math.cos(t), cy + r * Math.sin(t));
    };
    const starts = [-90, 30, 150];
    const vs = starts.map((d) => resolveDrawVertex(mesh, at(d)));
    const out: HalfEdge[] = [];
    for (let k = 0; k < 3; k++) {
        const arc = arcFromThreePoints(at(starts[k]), at(starts[k] + 60), at(starts[k] + 120));
        if (!arc) throw new Error('degenerate arc fixture');
        out.push(...(legacy
            ? mesh.makeArcEdgeWithCrossings(vs[k], vs[(k + 1) % 3], arc, true)
            : sketchDrawCurve(mesh, vs[k], vs[(k + 1) % 3], arc, true)));
    }
    return out;
}

function drawPolyline(mesh: HalfEdgeMesh, f: Frame, pts: Array<[number, number]>, closed: boolean, legacy = false): Vertex[] {
    const vs = pts.map(([x, y]) => resolveDrawVertex(mesh, P(f, x, y)));
    const seg = (a: Vertex, b: Vertex) => (legacy ? kernelLine(mesh, a, b) : sketchDrawSegment(mesh, a, b));
    for (let i = 0; i + 1 < vs.length; i++) seg(vs[i], vs[i + 1]);
    if (closed) seg(vs[vs.length - 1], vs[0]);
    return vs;
}

function spyLegacyArc() {
    return vi.spyOn(HalfEdgeMesh.prototype, 'makeArcEdgeWithCrossings');
}

describe('ADR-108 K6 — a circle across a rectangle edge on the sketch plane (fixtures)', () => {
    const RIGHT: [number, number] = [0.8, 0];
    const BOTTOM: [number, number] = [-0.5, -0.8];
    for (const [edge, c, phases] of [['right', RIGHT, [0, 30, 45, 60, 75, 90, 105]], ['bottom', BOTTOM, [0, 15, 30, 45, 60, 90]]] as const) {
        for (const phase of phases) {
            it(`${edge}-edge circle, phase ${phase}°: routed; remainder, lens and bulge are the segment areas`, () => {
                const spy = spyLegacyArc();
                const mesh = new HalfEdgeMesh();
                drawPolyline(mesh, SKETCH, [[-2, -1], [1, -1], [1, 1], [-2, 1]], true);
                drawCircle(mesh, SKETCH, c[0], c[1], 0.5, phase);
                expect(spy).not.toHaveBeenCalled();
                expect(strict(mesh)).toEqual([]);
                const { V, E, F, H, C } = computeEulerPoincareCounts(mesh);
                expect({ V, E, F, H, C }).toEqual({ V: 9, E: 11, F: 3, H: 0, C: 1 });
                const outside = segmentArea(0.5, 0.2);
                const lens = Math.PI * 0.25 - outside;
                expectAreas(mesh, [6 - lens, lens, outside], 1);
                for (const face of mesh.faces.values()) {
                    // Every face faces +z (the sheet's side): no fold.
                    const n = newellNormal(densifyLoop(mesh.getFaceHalfEdges(face, 'outer') as HalfEdge[], 1e-4));
                    expect(n.z).toBeGreaterThan(0);
                }
            });
        }
    }

    it('the legacy route gives the same faces (legacy control)', () => {
        const mesh = new HalfEdgeMesh();
        drawPolyline(mesh, SKETCH, [[-2, -1], [1, -1], [1, 1], [-2, 1]], true, true);
        drawCircle(mesh, SKETCH, 0.8, 0, 0.5, 45, true);
        const outside = segmentArea(0.5, 0.2);
        expectAreas(mesh, [6 - (Math.PI * 0.25 - outside), Math.PI * 0.25 - outside, outside], 1);
    });

    it('erasing the circle\'s arcs gives the rectangle back (V 4, E 4, F 1), through the arrangement', () => {
        const mesh = new HalfEdgeMesh();
        drawPolyline(mesh, SKETCH, [[-2, -1], [1, -1], [1, 1], [-2, 1]], true);
        drawCircle(mesh, SKETCH, 0.8, 0, 0.5, 45);
        const arcIds = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc').map((h) => h.id);
        const legacyErase = vi.spyOn(HalfEdgeMesh.prototype, 'killEdge');
        eraseEdges(mesh, new Set(arcIds));
        expect(legacyErase).not.toHaveBeenCalled();
        expect(strict(mesh)).toEqual([]);
        const { V, E, F, H } = computeEulerPoincareCounts(mesh);
        expect({ V, E, F, H }).toEqual({ V: 4, E: 4, F: 1, H: 0 });
        expectAreas(mesh, [6], 1);
        expect([...mesh.faces.values()][0].surface.kind).toBe('ruled');
    });

    it('erasing the rectangle edge the circle crosses leaves the circle and the open rectangle', () => {
        const mesh = new HalfEdgeMesh();
        drawPolyline(mesh, SKETCH, [[-2, -1], [1, -1], [1, 1], [-2, 1]], true);
        drawCircle(mesh, SKETCH, 0.8, 0, 0.5, 45);
        // The middle piece of the right edge: the chord inside the circle.
        const chord = [...mesh.halfEdges.values()].find((h) => {
            const a = h.twin!.vertex.position;
            const b = h.vertex.position;
            return h.curve.type === 'line' && Math.abs(a.x - 1) < 1e-9 && Math.abs(b.x - 1) < 1e-9
                && Math.abs(a.y) < 0.5 && Math.abs(b.y) < 0.5;
        })!;
        eraseEdges(mesh, new Set([chord.id]));
        expect(strict(mesh)).toEqual([]);
        // The lens and the bulge merge into the disc; the remainder stays.
        const outside = segmentArea(0.5, 0.2);
        const lens = Math.PI * 0.25 - outside;
        expectAreas(mesh, [6 - lens, Math.PI * 0.25], 1);
    });
});

describe('ADR-108 K6 — curves on the sketch plane', () => {
    it('two crossing circles: two crescents and the lens; erasing one circle leaves a disc', () => {
        const spy = spyLegacyArc();
        const mesh = new HalfEdgeMesh();
        const first = drawCircle(mesh, SKETCH, 0, 0, 1, 10);
        drawCircle(mesh, SKETCH, 1.2, 0, 1, 20);
        expect(spy).not.toHaveBeenCalled();
        expect(strict(mesh)).toEqual([]);
        const lens = 2 * segmentArea(1, 0.6);
        expectAreas(mesh, [Math.PI - lens, Math.PI - lens, lens], 1);
        void first;
        // Erase every arc of the first circle (all its pieces).
        const ids = [...mesh.halfEdges.values()]
            .filter((h) => h.curve.type === 'arc' && h.curve.center.length() < 1e-9)
            .map((h) => h.id);
        eraseEdges(mesh, new Set(ids));
        expect(strict(mesh)).toEqual([]);
        expectAreas(mesh, [Math.PI], 1);
    });

    it('a line across a circle drawn as one self-loop (makeCircleEdge) splits the disc', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));
        const a = resolveDrawVertex(mesh, new Vector3(-2, 0.4, 0));
        const b = resolveDrawVertex(mesh, new Vector3(2, 0.4, 0));
        const legacyLine = vi.spyOn(legacyRoute, 'draw');
        sketchDrawSegment(mesh, a, b);
        expect(legacyLine).not.toHaveBeenCalled();
        expect(strict(mesh)).toEqual([]);
        const seg = segmentArea(1, 0.4);
        expectAreas(mesh, [seg, Math.PI - seg], 1);
        const { V, E, F } = computeEulerPoincareCounts(mesh);
        // The circle's own vertex, 2 crossings, 2 line ends; 3 arcs + 3 line pieces.
        expect({ V, E, F }).toEqual({ V: 5, E: 6, F: 2 });
    });

    it('a clockwise self-loop is rewound counter-clockwise when the plane is adopted', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, -1));
        const a = resolveDrawVertex(mesh, new Vector3(3, 0, 0));
        // The segment passes the circle without meeting it, its box over
        // the circle's: the draw is adopted with the circle (a draw whose
        // box meets nothing of it leaves the circle out of the adoption).
        const b = resolveDrawVertex(mesh, new Vector3(0, 2, 0));
        sketchDrawSegment(mesh, a, b); // routes: the plane (with its circle) is adopted
        expect(strict(mesh)).toEqual([]);
        const disc = [...mesh.faces.values()][0];
        const n = newellNormal(densifyLoop(mesh.getFaceHalfEdges(disc, 'outer') as HalfEdge[], 1e-4));
        expect(n.z).toBeGreaterThan(0);
        expectAreas(mesh, [Math.PI], 1);
    });

    it('a cubic Bézier between two points of a face\'s edge divides the face, on either route', () => {
        const ctrl: [Vector3, Vector3, Vector3, Vector3] = [
            new Vector3(1, 0, 0), new Vector3(1.2, 1.5, 0), new Vector3(2.6, 1.7, 0), new Vector3(3, 0, 0),
        ];
        const bez: BezierCurve = { type: 'bezier-cubic', controls: ctrl };
        const build = (legacy = false) => {
            const mesh = new HalfEdgeMesh();
            drawPolyline(mesh, SKETCH, [[0, 0], [4, 0], [4, 2], [0, 2]], true, legacy);
            const v1 = resolveDrawVertex(mesh, ctrl[0]);
            const v2 = resolveDrawVertex(mesh, ctrl[3]);
            return { mesh, v1, v2 };
        };
        // Truth: the area under the curve, by a dense independent quadrature.
        const N = 200_000;
        let under = 0;
        const B = (t: number) => {
            const s = 1 - t;
            return new Vector3()
                .addScaledVector(ctrl[0], s * s * s).addScaledVector(ctrl[1], 3 * s * s * t)
                .addScaledVector(ctrl[2], 3 * s * t * t).addScaledVector(ctrl[3], t * t * t);
        };
        let prev = B(0);
        for (let i = 1; i <= N; i++) {
            const q = B(i / N);
            under += ((q.x - prev.x) * (q.y + prev.y)) / 2;
            prev = q;
        }
        const { mesh, v1, v2 } = build();
        const chain = sketchDrawCurve(mesh, v1, v2, bez);
        expect(chain.length).toBe(1);
        expect(chain[0].curve.type).toBe('bezier-cubic');
        expect(strict(mesh)).toEqual([]);
        expectAreas(mesh, [under, 8 - under], 1);

        // The legacy route (`makeBezierEdgeWithCrossings`, ADR-108 K7) lays
        // the curve beside the straight edge already joining the two points
        // and cuts the same lens off the face. (Before K7 it returned that
        // straight edge and drew no curve at all.)
        const legacy = build(true);
        const out = makeBezierEdgeWithCrossings(legacy.mesh, legacy.v1, legacy.v2, bez);
        expect(out.length).toBe(1);
        expect(out[0].curve.type).toBe('bezier-cubic');
        expect(strict(legacy.mesh)).toEqual([]);
        expectAreas(legacy.mesh, [under, 8 - under], 1);
    });

    it('Circle commit on a face, crossing its edge (DrawCommit.commitCircle → three arcs) is routed', () => {
        const spy = spyLegacyArc();
        const mesh = new HalfEdgeMesh();
        drawPolyline(mesh, SKETCH, [[-2, -1], [1, -1], [1, 1], [-2, 1]], true);
        const host = [...mesh.faces.values()][0];
        commitCircle(mesh, host, new Vector3(0.8, 0, 0), 0.5, new Vector3(0, 0, 1));
        expect(spy).not.toHaveBeenCalled();
        expect(strict(mesh)).toEqual([]);
        const outside = segmentArea(0.5, 0.2);
        const lens = Math.PI * 0.25 - outside;
        expectAreas(mesh, [6 - lens, lens, outside], 1);
    });
});

describe('ADR-108 K6 — a circle across a chord inside a face (cluster route off z = 0)', () => {
    for (const f of [SKETCH, TILTED, BUILDING]) {
        it(`${f.name}: routed; the four regions are the segment areas`, () => {
            const mesh = new HalfEdgeMesh();
            drawPolyline(mesh, f, [[-2, -1], [2, -1], [2, 1], [-2, 1]], true);
            drawPolyline(mesh, f, [[0, -1], [0, 1]], false);
            expect(mesh.faces.size).toBe(2);
            const spy = spyLegacyArc();
            drawCircle(mesh, f, 0.3, 0, 0.5, 20);
            expect(spy).not.toHaveBeenCalled();
            expect(strict(mesh)).toEqual([]);
            const { V, E, F, H, C } = computeEulerPoincareCounts(mesh);
            expect({ V, E, F, H, C }).toEqual({ V: 11, E: 14, F: 4, H: 0, C: 1 });
            const left = segmentArea(0.5, 0.3);
            const right = Math.PI * 0.25 - left;
            expectAreas(mesh, [4 - left, 4 - right, left, right], f.s);
        });

        it(`${f.name}: a circle inside a face (no crossing) becomes its hole and a disc`, () => {
            const mesh = new HalfEdgeMesh();
            drawPolyline(mesh, f, [[-2, -1], [2, -1], [2, 1], [-2, 1]], true);
            drawPolyline(mesh, f, [[0, -1], [0, 1]], false);
            const spy = spyLegacyArc();
            drawCircle(mesh, f, 1, 0, 0.5, 20);
            expect(spy).not.toHaveBeenCalled();
            expect(strict(mesh)).toEqual([]);
            const { F, H } = computeEulerPoincareCounts(mesh);
            expect({ F, H }).toEqual({ F: 3, H: 1 });
            expectAreas(mesh, [4, 4 - Math.PI * 0.25, Math.PI * 0.25], f.s);
        });
    }

    it('off z = 0, a circle across a SHEET\'s own boundary goes to the legacy route (same faces)', () => {
        const spy = spyLegacyArc();
        const mesh = new HalfEdgeMesh();
        drawPolyline(mesh, TILTED, [[-2, -1], [1, -1], [1, 1], [-2, 1]], true);
        drawCircle(mesh, TILTED, 0.8, 0, 0.5, 45);
        expect(spy).toHaveBeenCalled();
        expect(strict(mesh)).toEqual([]);
        const outside = segmentArea(0.5, 0.2);
        expectAreas(mesh, [6 - (Math.PI * 0.25 - outside), Math.PI * 0.25 - outside, outside], 1);
    });
});

describe('ADR-108 K6 — curves on a solid\'s face', () => {
    it('a circle across a chord on a cuboid top: routed; the solid stays closed', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-2, -1, 0), max: new Vector3(2, 1, 1) });
        const a = resolveDrawVertex(mesh, new Vector3(0, -1, 1));
        const b = resolveDrawVertex(mesh, new Vector3(0, 1, 1));
        sketchDrawSegment(mesh, a, b);
        const top = new Matrix4().makeTranslation(0, 0, 1);
        const spy = spyLegacyArc();
        drawCircle(mesh, { name: 'top', m: top, s: 1 }, 0.3, 0, 0.5, 20);
        expect(spy).not.toHaveBeenCalled();
        expect(strict(mesh, '+1')).toEqual([]);
        const { F, H, C } = computeEulerPoincareCounts(mesh);
        expect({ F, H, C }).toEqual({ F: 9, H: 0, C: 1 });
    });

    const topWithCircle = () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-2, -1, 0), max: new Vector3(2, 1, 1) });
        const top = [...mesh.faces.values()].find((f) => {
            const vs = mesh.getFaceVertices(f, 'outer');
            return vs.every((v) => Math.abs(v.position.z - 1) < 1e-12);
        })!;
        commitCircle(mesh, top, new Vector3(-1, 0, 1), 0.5, new Vector3(0, 0, 1)); // one self-loop, a hole and a disc
        return mesh;
    };

    it('a line beside an imprinted circle (a self-loop on the plane) is routed', () => {
        const mesh = topWithCircle();
        expect([...mesh.halfEdges.values()].some((h) => h.curve.type === 'arc' && h.twin!.vertex === h.vertex)).toBe(true);
        const a = resolveDrawVertex(mesh, new Vector3(1, -1, 1));
        const b = resolveDrawVertex(mesh, new Vector3(1, 1, 1));
        const legacyLine = vi.spyOn(legacyRoute, 'draw');
        sketchDrawSegment(mesh, a, b);
        expect(legacyLine).not.toHaveBeenCalled();
        expect(strict(mesh, '+1')).toEqual([]);
        const { F, H, C } = computeEulerPoincareCounts(mesh);
        expect({ F, H, C }).toEqual({ F: 8, H: 1, C: 1 });
    });

    it('a chord across an imprinted circle splits the disc into its two segments', () => {
        const mesh = topWithCircle();
        const a = resolveDrawVertex(mesh, new Vector3(-1.3, -0.4, 1));
        const b = resolveDrawVertex(mesh, new Vector3(-1.3, 0.4, 1));
        sketchDrawSegment(mesh, a, b);
        expect(strict(mesh, '+1')).toEqual([]);
        const discs = [...mesh.faces.values()]
            .filter((f) => mesh.getFaceHalfEdges(f, 'outer').some((h) => h.curve.type === 'arc') && f.innerLoops.length === 0)
            .map((f) => faceArea(mesh, f))
            .sort((x, y) => x - y);
        const seg = segmentArea(0.5, 0.3);
        expect(discs.length).toBe(2);
        expect(Math.abs(discs[0] - seg)).toBeLessThan(5e-6);
        expect(Math.abs(discs[1] - (Math.PI * 0.25 - seg))).toBeLessThan(5e-6);
    });
});

describe('ADR-108 K6 — a wire off the plane at a vertex the draw re-makes', () => {
    // Tool fuzzer pin `circle-vertex-ring`: a line from a vertex of the
    // sheet down out of it is a detached wire in the vertex's ring. An arc
    // across the two edges before it in the ring kills both in one sync;
    // released one at a time, the second handed the wire to the first,
    // already dead, and the wire's ring entry pointed at a deleted
    // half-edge.
    const k = Math.sqrt(3);
    it.each([
        ['down, then up', [[k, -1], [0, 0], [k, 1]]],
        ['up, then down', [[k, 1], [0, 0], [k, -1]]],
    ] as Array<[string, Array<[number, number]>]>)('a circle across both edges at a vertex carrying a line out of the plane keeps the vertex\'s ring (a V drawn %s)', (_name, L) => {
        const mesh = new HalfEdgeMesh();
        drawPolyline(mesh, SKETCH, [[-2, -1], [2, -1], [2, 1], [-2, 1]], true);
        // A V of two chords 60° apart and a third chord out of its corner
        // (0, 0), which is inside the sheet.
        const [, v] = drawPolyline(mesh, SKETCH, L, false);
        drawPolyline(mesh, SKETCH, [[0, 0], [0, 1]], false);
        sketchDrawSegment(mesh, v, resolveDrawVertex(mesh, new Vector3(0, 0, -2)));
        expect(mesh.faces.size).toBe(3);
        expect(strict(mesh)).toEqual([]);
        const spy = spyLegacyArc();
        drawCircle(mesh, SKETCH, 0, 0, 0.5, 90); // the first arc crosses the chords at 30° and 90°
        expect(spy).not.toHaveBeenCalled();
        expect(strict(mesh)).toEqual([]);
        const wedge = Math.PI * 0.25 / 6;
        expectAreas(mesh, [4 - k - wedge, k / 2 - wedge, 4 + k / 2 - 4 * wedge, wedge, wedge, 4 * wedge], 1);
    });
});
