/**
 * ADR-108 K7 — a Bézier drawn across a face is imprinted with its
 * crossings (`makeBezierEdgeWithCrossings`), and a Bézier between two
 * points of a face that does not lie in it is a wire, not a refusal.
 *
 * Ground truth is the curves' own Bernstein form and the edges' equations
 * in the fixture's local frame: a crossing with the edge `y = c` is a root
 * of `Σ wᵢ (yᵢ − c) Bᵢ(t)`, found here by bracketing and bisection, and a
 * face's area is Green's `½∮(x dy − y dx)` over its loop with each curved
 * edge integrated in closed form (Gauss–Legendre on the Bernstein form).
 * Every test runs in three frames (axis-aligned; skew and off-origin;
 * building scale, tilted and off-origin) and checks the mesh with
 * validator rules 20, 22 and 23 on.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { EdgeCurve } from './EdgeCurve';
import type { BezierKindCurve } from './CurvedEdgeGeometry';
import { validateMesh } from './MeshValidator';
import { isDetachedWire } from './VertexRing';
import { computeFaceSurfaceArea } from './FaceArea';
import { eulerCounts } from './ImprintMonogon.testutil';
import { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { loadBezierCrossings, makeBezierEdgeWithCrossings } from './BezierCrossings';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    _resetMeshPostconditionGate, setMeshPostconditionGate, setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
import { sketchDrawCurve } from '../arrangement/ArrangementFaceSync';

beforeAll(async () => {
    await loadBezierCrossings();
});

const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
const v3 = (x: number, y: number, z = 0) => new Vector3(x, y, z);
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(
        q.dot(f.dir(v3(1, 0, 0))), q.dot(f.dir(v3(0, 1, 0))), q.dot(f.dir(v3(0, 0, 1))),
    ).divideScalar(f.k);
}

// ─── Bernstein form (independent of the kernel's evaluators) ─────────

/** A Bézier of any kind in local coordinates: controls and weights (all 1 for the polynomial kinds). */
interface Local { controls: Vector3[]; weights: number[] }

function binom(n: number, k: number): number {
    let r = 1;
    for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
    return r;
}

/** Homogeneous point and derivative at `t`: [x w, y w, z w, w] and its derivative. */
function homog(c: Local, t: number): { H: number[]; D: number[] } {
    const n = c.controls.length - 1;
    const H = [0, 0, 0, 0], D = [0, 0, 0, 0];
    for (let i = 0; i <= n; i++) {
        const b = binom(n, i) * t ** i * (1 - t) ** (n - i);
        const db = binom(n, i) * ((i === 0 ? 0 : i * t ** (i - 1) * (1 - t) ** (n - i))
            - (i === n ? 0 : (n - i) * t ** i * (1 - t) ** (n - i - 1)));
        const w = c.weights[i], p = c.controls[i];
        const h = [p.x * w, p.y * w, p.z * w, w];
        for (let k = 0; k < 4; k++) { H[k] += b * h[k]; D[k] += db * h[k]; }
    }
    return { H, D };
}

function pointAt(c: Local, t: number): Vector3 {
    const { H } = homog(c, t);
    return v3(H[0] / H[3], H[1] / H[3], H[2] / H[3]);
}

/** ½∫(x y′ − y x′) dt over `[a, b]`, composite 5-point Gauss–Legendre. */
function greenOn(c: Local, a: number, b: number): number {
    const xs = [0, -0.5384693101056831, 0.5384693101056831, -0.9061798459386640, 0.9061798459386640];
    const ws = [0.5688888888888889, 0.4786286704993665, 0.4786286704993665, 0.2369268850561891, 0.2369268850561891];
    const panels = 64;
    let s = 0;
    for (let p = 0; p < panels; p++) {
        const lo = a + ((b - a) * p) / panels, hi = a + ((b - a) * (p + 1)) / panels;
        for (let i = 0; i < 5; i++) {
            const t = 0.5 * (lo + hi) + 0.5 * (hi - lo) * xs[i];
            const { H, D } = homog(c, t);
            const w = H[3], dw = D[3];
            const x = H[0] / w, y = H[1] / w;
            const dx = (D[0] * w - H[0] * dw) / (w * w), dy = (D[1] * w - H[1] * dw) / (w * w);
            s += 0.5 * (hi - lo) * ws[i] * 0.5 * (x * dy - y * dx);
        }
    }
    return s;
}

/** Every root in (0, 1) of `g(point(t))`, by bracketing on 4000 steps then bisection. */
function roots(c: Local, g: (p: Vector3) => number): number[] {
    const N = 4000;
    const out: number[] = [];
    let ta = 0, ga = g(pointAt(c, 0));
    for (let i = 1; i <= N; i++) {
        const tb = i / N, gb = g(pointAt(c, tb));
        if (ga === 0 && i > 1) out.push(ta);
        else if (ga * gb < 0) {
            let lo = ta, hi = tb, glo = ga;
            for (let k = 0; k < 200; k++) {
                const m = 0.5 * (lo + hi), gm = g(pointAt(c, m));
                if (glo * gm <= 0) hi = m; else { lo = m; glo = gm; }
            }
            out.push(0.5 * (lo + hi));
        }
        ta = tb; ga = gb;
    }
    return out;
}

/** The curve in frame `f`, as the kernel's kind. */
function inFrame(f: Frame, c: Local, kind: BezierKindCurve['type']): BezierKindCurve {
    const controls = c.controls.map((p) => f.map(p));
    switch (kind) {
        case 'bezier-cubic': return { type: kind, controls: controls as [Vector3, Vector3, Vector3, Vector3] };
        case 'rational-bezier-cubic': return { type: kind, controls: controls as [Vector3, Vector3, Vector3, Vector3], weights: c.weights as [number, number, number, number] };
        case 'bezier-general': return { type: kind, controls };
        case 'rational-bezier-general': return { type: kind, controls, weights: [...c.weights] };
    }
}

/** A kernel curve of one of the four kinds, read back into local coordinates. */
function localOf(f: Frame, c: EdgeCurve): Local {
    const k = c as BezierKindCurve;
    const weights = 'weights' in k ? [...k.weights] : k.controls.map(() => 1);
    return { controls: k.controls.map((p) => toLocal(f, p)), weights };
}

// ─── Fixtures ────────────────────────────────────────────────────────

/** The square [0, 4]² in the frame's z = 0 plane, as a face; corners in order. */
function square(f: Frame, mesh: HalfEdgeMesh): Vertex[] {
    const vs = [v3(0, 0), v3(4, 0), v3(4, 4), v3(0, 4)].map((p) => mesh.addVertex(f.map(p)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
    return vs;
}

/** The four kinds of one curve: degree 3 (cubic, rational) and degree 5 (general, rational general). */
function kinds(cubic: Vector3[], quintic: Vector3[]): Array<{ kind: BezierKindCurve['type']; c: Local }> {
    return [
        { kind: 'bezier-cubic', c: { controls: cubic, weights: [1, 1, 1, 1] } },
        { kind: 'rational-bezier-cubic', c: { controls: cubic, weights: [1, 2.5, 0.6, 1.3] } },
        { kind: 'bezier-general', c: { controls: quintic, weights: quintic.map(() => 1) } },
        { kind: 'rational-bezier-general', c: { controls: quintic, weights: [1, 0.7, 2, 1.4, 0.8, 1.1] } },
    ];
}

/** |½∮(x dy − y dx)| over a face's outer loop, local frame, each Bézier edge integrated on its own curve. */
function loopArea(f: Frame, mesh: HalfEdgeMesh, face: Face): number {
    let a = 0;
    for (const h of mesh.getFaceHalfEdges(face)) {
        const p = toLocal(f, h.twin!.vertex.position), q = toLocal(f, h.vertex.position);
        if (h.curve.type === 'line') { a += 0.5 * (p.x * q.y - q.x * p.y); continue; }
        const c = localOf(f, h.curve);
        const forward = c.controls[0].distanceTo(p) < c.controls[c.controls.length - 1].distanceTo(p);
        a += forward ? greenOn(c, 0, 1) : -greenOn(c, 0, 1);
    }
    return Math.abs(a);
}

/** The edges the curve became, its local form, and the frame: every piece lies on it. */
function expectPiecesOnCurve(f: Frame, pieces: HalfEdge[], c: Local, ts: number[]): void {
    expect(pieces.length).toBe(ts.length - 1);
    for (let i = 0; i < pieces.length; i++) {
        const piece = localOf(f, pieces[i].curve);
        expect(piece.controls.length).toBe(c.controls.length);
        const p0 = toLocal(f, pieces[i].twin!.vertex.position);
        const forward = piece.controls[0].distanceTo(p0) < piece.controls[piece.controls.length - 1].distanceTo(p0);
        for (const s of [0, 0.3, 0.7, 1]) {
            const t = ts[i] + s * (ts[i + 1] - ts[i]);
            const got = pointAt(piece, forward ? s : 1 - s);
            expect(got.distanceTo(pointAt(c, t))).toBeLessThan(1e-9 * 8);
        }
    }
}

const counts = (mesh: HalfEdgeMesh) => {
    const { V, E, F, H } = eulerCounts(mesh);
    return { V, E, F, H };
};

// ─── (a) Crossings ───────────────────────────────────────────────────

describe.each(FRAMES)('makeBezierEdgeWithCrossings — $name', (f) => {
    // From (2, −1) below the square to (2, 5) above it. The cubic's y
    // controls are equally spaced, so y(t) = −1 + 6t and it crosses y = 0
    // at t = 1/6 and y = 4 at t = 5/6; x stays inside (0, 4).
    const cubic = [v3(2, -1), v3(-1, 1), v3(5, 3), v3(2, 5)];
    const quintic = [v3(2, -1), v3(0.5, 0.2), v3(-0.5, 1.4), v3(4.5, 2.6), v3(3.5, 3.8), v3(2, 5)];

    for (const { kind, c } of kinds(cubic, quintic)) {
        it(`a ${kind} across the square divides it at its two crossings; the pieces outside are wires`, () => {
            const mesh = new HalfEdgeMesh();
            const vs = square(f, mesh);
            const a = mesh.addVertex(f.map(c.controls[0]));
            const b = mesh.addVertex(f.map(c.controls[c.controls.length - 1]));
            const pieces = makeBezierEdgeWithCrossings(mesh, a, b, inFrame(f, c, kind));

            const tb = roots(c, (p) => p.y);
            const tt = roots(c, (p) => p.y - 4);
            expect(tb).toHaveLength(1);
            expect(tt).toHaveLength(1);
            expect(counts(mesh)).toEqual({ V: 8, E: 9, F: 2, H: 0 });
            expectPiecesOnCurve(f, pieces, c, [0, tb[0], tt[0], 1]);
            // The crossings are on the square's edges and on the curve.
            const xb = toLocal(f, pieces[0].vertex.position), xt = toLocal(f, pieces[1].vertex.position);
            expect(xb.distanceTo(pointAt(c, tb[0]))).toBeLessThan(1e-9 * 8);
            expect(Math.abs(xb.y)).toBeLessThan(1e-9 * 8);
            expect(Math.abs(xt.y - 4)).toBeLessThan(1e-9 * 8);
            // The two ends are wires; the middle divides the face.
            expect(isDetachedWire(pieces[0])).toBe(true);
            expect(isDetachedWire(pieces[2])).toBe(true);
            expect(pieces[1].face).not.toBeNull();
            expect(pieces[1].twin!.face).not.toBeNull();
            expect(pieces[1].face).not.toBe(pieces[1].twin!.face);
            // Areas: the part left of the curve is ½∮ over (0,4)→(0,0)→(xb,0), the curve, (xt,4)→(0,4).
            const left = Math.abs(0.5 * (xb.x * 0 - 0) + greenOn(c, tb[0], tt[0]) + 0.5 * (xt.x * 4 - 0 * 4));
            const areas = [pieces[1].face!, pieces[1].twin!.face!].map((x) => loopArea(f, mesh, x)).sort((p, q) => p - q);
            const truth = [left, 16 - left].sort((p, q) => p - q);
            expect(areas[0]).toBeCloseTo(truth[0], 8);
            expect(areas[1]).toBeCloseTo(truth[1], 8);
            for (const x of [pieces[1].face!, pieces[1].twin!.face!]) expect(x.surface.kind).toBe('planar');
            expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
            void vs;
        });
    }

    it('corner to corner, out of the face and back in: the stretch inside divides it, the two outside are wires', () => {
        const mesh = new HalfEdgeMesh();
        const vs = square(f, mesh);
        // y(t) < 0 just after (0, 0) and > 4 just before (4, 4).
        const c: Local = { controls: [v3(0, 0), v3(2, -3), v3(2, 7), v3(4, 4)], weights: [1, 1, 1, 1] };
        const pieces = makeBezierEdgeWithCrossings(mesh, vs[0], vs[2], inFrame(f, c, 'bezier-cubic'));
        const tb = roots(c, (p) => p.y).filter((t) => t > 1e-3);
        const tt = roots(c, (p) => p.y - 4).filter((t) => t < 1 - 1e-3);
        expect(tb).toHaveLength(1);
        expect(tt).toHaveLength(1);
        expect(counts(mesh)).toEqual({ V: 6, E: 9, F: 2, H: 0 });
        expectPiecesOnCurve(f, pieces, c, [0, tb[0], tt[0], 1]);
        expect(isDetachedWire(pieces[0])).toBe(true);
        expect(isDetachedWire(pieces[2])).toBe(true);
        const xb = toLocal(f, pieces[0].vertex.position), xt = toLocal(f, pieces[1].vertex.position);
        const left = Math.abs(greenOn(c, tb[0], tt[0]) + 0.5 * (xt.x * 4));
        const areas = [pieces[1].face!, pieces[1].twin!.face!].map((x) => loopArea(f, mesh, x)).sort((p, q) => p - q);
        const truth = [left, 16 - left].sort((p, q) => p - q);
        expect(areas[0]).toBeCloseTo(truth[0], 8);
        expect(areas[1]).toBeCloseTo(truth[1], 8);
        void xb;
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a cubic across a square already divided by its diagonal crosses the diagonal too: four faces', () => {
        const mesh = new HalfEdgeMesh();
        const vs = square(f, mesh);
        mesh.makeFaceEdge(vs[0], vs[2]);
        const c: Local = { controls: cubic, weights: [1, 1, 1, 1] };
        const a = mesh.addVertex(f.map(cubic[0])), b = mesh.addVertex(f.map(cubic[3]));
        const pieces = makeBezierEdgeWithCrossings(mesh, a, b, inFrame(f, c, 'bezier-cubic'));
        const ts = [0, ...roots(c, (p) => p.y), ...roots(c, (p) => p.y - p.x), ...roots(c, (p) => p.y - 4), 1].sort((p, q) => p - q);
        expect(ts).toHaveLength(5);
        expect(counts(mesh)).toEqual({ V: 9, E: 12, F: 4, H: 0 });
        expectPiecesOnCurve(f, pieces, c, ts);
        const total = [...mesh.faces.values()].reduce((s, x) => s + loopArea(f, mesh, x), 0);
        expect(total).toBeCloseTo(16, 8);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a cubic crossing one edge twice cuts a lens off the face (two edges between the same two vertices)', () => {
        const mesh = new HalfEdgeMesh();
        square(f, mesh);
        // From (1, −1) up into the square and back down to (3, −1).
        const bump = [v3(1, -1), v3(1, 2.5), v3(3, 2.5), v3(3, -1)];
        const c: Local = { controls: bump, weights: [1, 1, 1, 1] };
        const a = mesh.addVertex(f.map(bump[0])), b = mesh.addVertex(f.map(bump[3]));
        const pieces = makeBezierEdgeWithCrossings(mesh, a, b, inFrame(f, c, 'bezier-cubic'));
        const ts = roots(c, (p) => p.y);
        expect(ts).toHaveLength(2);
        expect(counts(mesh)).toEqual({ V: 8, E: 9, F: 2, H: 0 });
        expectPiecesOnCurve(f, pieces, c, [0, ...ts, 1]);
        // The lens: the curve between the crossings, closed by y = 0.
        const lens = Math.abs(greenOn(c, ts[0], ts[1]));
        const areas = [...mesh.faces.values()].map((x) => loopArea(f, mesh, x)).sort((p, q) => p - q);
        expect(areas[0]).toBeCloseTo(lens, 8);
        expect(areas[1]).toBeCloseTo(16 - lens, 8);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a cubic crossing a wire splits the wire and itself there', () => {
        const mesh = new HalfEdgeMesh();
        const w0 = mesh.addVertex(f.map(v3(-3, 2))), w1 = mesh.addVertex(f.map(v3(3, 2)));
        mesh.makeFaceEdge(w0, w1);
        const c: Local = { controls: [v3(0, 0), v3(-2, 2), v3(2, 3), v3(0, 5)], weights: [1, 1, 1, 1] };
        const a = mesh.addVertex(f.map(c.controls[0])), b = mesh.addVertex(f.map(c.controls[3]));
        const pieces = makeBezierEdgeWithCrossings(mesh, a, b, inFrame(f, c, 'bezier-cubic'));
        const ts = roots(c, (p) => p.y - 2);
        expect(ts).toHaveLength(1);
        expect(counts(mesh)).toEqual({ V: 5, E: 4, F: 0, H: 0 });
        expectPiecesOnCurve(f, pieces, c, [0, ts[0], 1]);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('a cubic running along part of an existing Bézier edge reuses it', () => {
        const mesh = new HalfEdgeMesh();
        const c: Local = { controls: [v3(0, 0), v3(1, 3), v3(3, 3), v3(4, 0)], weights: [1, 1, 1, 1] };
        const p = mesh.addVertex(f.map(c.controls[0])), q = mesh.addVertex(f.map(c.controls[3]));
        const first = makeBezierEdgeWithCrossings(mesh, p, q, inFrame(f, c, 'bezier-cubic'));
        const again = makeBezierEdgeWithCrossings(mesh, p, q, inFrame(f, c, 'bezier-cubic'));
        expect(again).toEqual([first[0]]);
        expect(counts(mesh)).toEqual({ V: 2, E: 1, F: 0, H: 0 });
    });

    it('drawn through sketchDrawCurve in one command with the W13 gate armed, it commits and undoes', () => {
        const refusals: MeshPostconditionRefusal[] = [];
        setMeshPostconditionGate(true);
        setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
        try {
            const mesh = new HalfEdgeMesh();
            square(f, mesh);
            const before = bytes(mesh);
            const c: Local = { controls: cubic, weights: [1, 1, 1, 1] };
            const cm = new MeshHistory();
            const ok = cm.execute(new SnapshotCommand(mesh, () => {
                const a = mesh.addVertex(f.map(cubic[0])), b = mesh.addVertex(f.map(cubic[3]));
                sketchDrawCurve(mesh, a, b, inFrame(f, c, 'bezier-cubic'));
            }, 'Draw Bézier'));
            expect(ok).toBe(true);
            expect(refusals).toEqual([]);
            expect(counts(mesh)).toEqual({ V: 8, E: 9, F: 2, H: 0 });
            cm.undo();
            expect(bytes(mesh)).toBe(before);
        } finally {
            setMeshPostconditionRefusalHandler(null);
            _resetMeshPostconditionGate();
        }
    });
});

// ─── (b) and (c) A curve between two points of a face that is not in it ──

describe.each(FRAMES)('a Bézier between two points of a face that does not lie in it is a wire — $name', (f) => {
    const lifted = [v3(0, 0), v3(3, 0.5, 1), v3(1, 3.5, 1.5), v3(4, 4)];

    it('out of the face\'s plane (all four kinds): a detached wire, the face untouched', () => {
        const quintic = [v3(0, 0), v3(1, 0.2, 2), v3(2, 1, -1), v3(3, 2, 2), v3(3.5, 3, 0.5), v3(4, 4)];
        for (const { kind, c } of kinds(lifted, quintic)) {
            const mesh = new HalfEdgeMesh();
            const vs = square(f, mesh);
            const face = [...mesh.faces.values()][0];
            const loop = mesh.getFaceHalfEdges(face).map((h) => h.id);
            const curve = inFrame(f, c, kind);
            const he = kind === 'bezier-cubic' ? mesh.makeBezierEdge(vs[0], vs[2], curve as never)
                : kind === 'rational-bezier-cubic' ? mesh.makeRationalBezierEdge(vs[0], vs[2], curve as never)
                    : kind === 'bezier-general' ? mesh.makeBezierGeneralEdge(vs[0], vs[2], curve as never)
                        : mesh.makeRationalBezierGeneralEdge(vs[0], vs[2], curve as never);
            expect(isDetachedWire(he)).toBe(true);
            expect(counts(mesh)).toEqual({ V: 4, E: 5, F: 1, H: 0 });
            expect(mesh.getFaceHalfEdges(face).map((h) => h.id)).toEqual(loop);
            expect(loopArea(f, mesh, face)).toBeCloseTo(16, 9);
            expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        }
    });

    it('out of the plane of a closed box\'s top, corner to corner: a detached wire, the box still closed', () => {
        const mesh = new HalfEdgeMesh();
        const base = square(f, mesh);
        const top = [v3(0, 0, 3), v3(4, 0, 3), v3(4, 4, 3), v3(0, 4, 3)].map((p) => mesh.addVertex(f.map(p)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(base[i], top[i]);
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(top[i], top[(i + 1) % 4]);
        expect(counts(mesh)).toEqual({ V: 8, E: 12, F: 6, H: 0 });
        const arch = [v3(0, 0, 3), v3(1, 1, 6), v3(3, 3, 6), v3(4, 4, 3)];
        const he = mesh.makeBezierEdge(top[0], top[2], inFrame(f, { controls: arch, weights: [1, 1, 1, 1] }, 'bezier-cubic') as never);
        expect(isDetachedWire(he)).toBe(true);
        expect(counts(mesh)).toEqual({ V: 8, E: 13, F: 6, H: 0 });
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    it('in the face\'s plane but outside it (round a notch of an L): a detached wire', () => {
        const mesh = new HalfEdgeMesh();
        // The L: (0,0) (4,0) (4,2) (2,2) (2,4) (0,4). A curve from (4,2) to (2,4) out through the notch.
        const pts = [v3(0, 0), v3(4, 0), v3(4, 2), v3(2, 2), v3(2, 4), v3(0, 4)].map((p) => mesh.addVertex(f.map(p)));
        for (let i = 0; i < 6; i++) mesh.makeFaceEdge(pts[i], pts[(i + 1) % 6]);
        const face = [...mesh.faces.values()][0];
        const out = [v3(4, 2), v3(4.5, 4), v3(3, 4.5), v3(2, 4)];
        const he = mesh.makeBezierEdge(pts[2], pts[4], inFrame(f, { controls: out, weights: [1, 1, 1, 1] }, 'bezier-cubic') as never);
        expect(isDetachedWire(he)).toBe(true);
        expect(counts(mesh)).toEqual({ V: 6, E: 7, F: 1, H: 0 });
        expect(loopArea(f, mesh, face)).toBeCloseTo(12, 9);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    });

    for (const fromHole of [false, true]) {
        it(`one end on a hole's rim, lying in the face, drawn ${fromHole ? 'from the hole' : 'to the hole'}: a bridge (a wire in the face), the hole kept`, () => {
            const mesh = new HalfEdgeMesh();
            const vs = square(f, mesh);
            const face = [...mesh.faces.values()][0];
            const hole = [v3(1.5, 1.5), v3(1.5, 2.5), v3(2.5, 2.5), v3(2.5, 1.5)].map((p) => mesh.addVertex(f.map(p)));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(hole[i], hole[(i + 1) % 4]);
            // The pane inside the ring goes; the ring stays a hole.
            const pane = [...mesh.faces.values()].find((x) => x !== face)!;
            mesh.deleteEntities(new Set([pane.id]));
            expect(counts(mesh)).toEqual({ V: 8, E: 8, F: 1, H: 1 });
            const loop = mesh.getFaceHalfEdges(face).map((h) => h.id);
            const c = inFrame(f, { controls: [v3(0, 0), v3(1, 0.2), v3(0.2, 1), v3(1.5, 1.5)], weights: [1, 1, 1, 1] }, 'bezier-cubic') as never;
            const he = fromHole ? mesh.makeBezierEdge(hole[0], vs[0], c) : mesh.makeBezierEdge(vs[0], hole[0], c);
            // ADR-109: a bridge is a wire lying in the face (Imprint's reading too).
            expect(isDetachedWire(he)).toBe(true);
            expect(counts(mesh)).toEqual({ V: 8, E: 9, F: 1, H: 1 });
            expect(mesh.getFaceHalfEdges(face).map((h) => h.id)).toEqual(loop);
            expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        });
    }

    it('on a twisted (curved) face: a curve off its surface is a wire; one lying on it is refused by the maker and cut in by the drawing entry', () => {
        // The bilinear patch on (0,0,0) (4,0,1) (4,4,0) (0,4,1). Its diagonal
        // section u = v is the parabola with controls P00, (P10 + P01)/2, P11.
        const corners = [v3(0, 0, 0), v3(4, 0, 1), v3(4, 4, 0), v3(0, 4, 1)];
        const mk = () => {
            const mesh = new HalfEdgeMesh();
            const vs = corners.map((p) => mesh.addVertex(f.map(p)));
            for (let i = 0; i < 4; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % 4]);
            return { mesh, vs };
        };
        {
            const { mesh, vs } = mk();
            const off = [v3(0, 0, 0), v3(1, 1, 4), v3(3, 3, 4), v3(4, 4, 0)];
            const he = mesh.makeBezierEdge(vs[0], vs[2], inFrame(f, { controls: off, weights: [1, 1, 1, 1] }, 'bezier-cubic') as never);
            expect(isDetachedWire(he)).toBe(true);
            expect(counts(mesh)).toEqual({ V: 4, E: 5, F: 1, H: 0 });
            expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        }
        {
            const { mesh, vs } = mk();
            const on: Local = { controls: [corners[0], corners[1].clone().add(corners[3]).multiplyScalar(0.5), corners[2]], weights: [1, 1, 1] };
            const before = bytes(mesh);
            expect(() => mesh.makeBezierGeneralEdge(vs[0], vs[2], inFrame(f, on, 'bezier-general') as never)).toThrow(/lies on a curved face/);
            expect(bytes(mesh)).toBe(before);
        }
        {
            // Drawn through the drawing entry, the general imprint cuts it in.
            const { mesh, vs } = mk();
            const whole = computeFaceSurfaceArea(mesh, [...mesh.faces.values()][0]);
            const on: Local = { controls: [corners[0], corners[1].clone().add(corners[3]).multiplyScalar(0.5), corners[2]], weights: [1, 1, 1] };
            const pieces = makeBezierEdgeWithCrossings(mesh, vs[0], vs[2], inFrame(f, on, 'bezier-general'));
            expect(pieces).toHaveLength(1);
            expect(pieces[0].curve.type).toBe('bezier-general');
            expect(counts(mesh)).toEqual({ V: 4, E: 5, F: 2, H: 0 });
            const halves = [...mesh.faces.values()];
            for (const x of halves) expect(x.surface.kind).toBe('trimmed-rail');
            // The section u = v halves the patch: it is symmetric under x ↔ y.
            const [a1, a2] = halves.map((x) => computeFaceSurfaceArea(mesh, x));
            expect(a1).toBeCloseTo(a2, 6);
            expect((a1 + a2) / whole).toBeCloseTo(1, 6);
            expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
        }
    });
});
