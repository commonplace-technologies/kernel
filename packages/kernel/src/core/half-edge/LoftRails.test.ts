/**
 * ADR-027 L4 — Loft along guide rails, the kernel (`LoftRails.ts`,
 * `LoftRailMath.ts`) and its ADR-091 band-4 record (`LoftRailRecord`).
 *
 * The rail's curve is the wall edge at its corner, exactly; the other
 * corners' edges are exact where a kind carries them (a translated arc, a
 * cubic Bézier, a rational Bézier of general degree beside rails that do
 * not share a denominator: `LoftRailGeneralTrack.test.ts`). Each solid
 * validates closed and converts to a closed soup manifold-3d takes, with
 * the volume of a closed form (Cavalieri: a solid whose horizontal
 * sections are known).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { normalizeArcBasis, type ArcCurve, type BezierCurve, type RationalBezierCubic } from './EdgeCurve';
import { loftAlongRails, LoftRailRefusal, type LoftRailInput } from './LoftRails';
import { railCurvePoint, type RailCurve, type RailPiece } from './LoftRailMath';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { pointOnArc } from '../math/ArcMath';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
    await loadDevelopedArcEvaluator();
});

/** A frame: points through `m`, directions through its rotation. */
type Frame = Matrix4;
const AXIS_ALIGNED: Frame = new Matrix4();
const SKEW: Frame = new Matrix4().makeRotationAxis(new Vector3(0.3, 0.5, 0.8).normalize(), 0.7).setPosition(1.3, -2.1, 0.7);
const P = (f: Frame, x: number, y: number, z: number) => new Vector3(x, y, z).applyMatrix4(f);
const D = (f: Frame, x: number, y: number, z: number) => new Vector3(x, y, z).transformDirection(f);

/** The 2 × 2 square at z = 0, corner 0 at the origin (in `f`). */
const SQUARE: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2]];

function squareFace(mesh: HalfEdgeMesh, f: Frame): Face {
    const pts = SQUARE.map(([x, y]) => P(f, x, y, 0));
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    return mesh.makeFaceEdge(prev, v0).face!;
}

/** The arc about `c` (normal `n`) from `a` to `b`, sweeping by `sweep`. */
function arcFrom(c: Vector3, n: Vector3, a: Vector3, sweep: number): ArcCurve {
    return normalizeArcBasis({
        type: 'arc', center: c.clone(), normal: n.clone().normalize(), radius: a.distanceTo(c),
        startAngle: 0, sweepAngle: sweep, refAxis: a.clone().sub(c).normalize(),
    });
}

/** The half circle from `a` (bulging toward −x) to `a + (0, 0, 3)`, in `f`, about corner `(x, y)`. */
function halfCircleRail(f: Frame, x: number, y: number, radius = 1.5): RailPiece {
    const a = P(f, x, y, 0), b = P(f, x, y, 2 * radius);
    // Sweep about +y from the bottom (−z from the center) through −x to the top.
    const c = P(f, x, y, radius);
    return { a, b, curve: arcFrom(c, D(f, 0, 1, 0), a, Math.PI) };
}

interface Built { mesh: HalfEdgeMesh; cmds: MeshHistory; result: ReturnType<typeof loftAlongRails> }

function build(f: Frame, target: Vector3[], rails: LoftRailInput[], extra: Vector3[][] = []): Built {
    const mesh = new HalfEdgeMesh();
    const face = squareFace(mesh, f);
    const cmds = new MeshHistory();
    let result: ReturnType<typeof loftAlongRails> | null = null;
    expect(cmds.execute(new SnapshotCommand(mesh, () => {
        result = loftAlongRails(mesh, face, [...extra, target], rails);
    }, 'Loft'))).toBe(true);
    return { mesh, cmds, result: result! };
}

function openEdges(soup: MeshGLSoup): number {
    const uses = new Map<string, number>();
    const t = soup.triVerts;
    for (let i = 0; i < t.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            const a = t[i + k], b = t[i + (k + 1) % 3];
            const key = a < b ? `${a},${b}` : `${b},${a}`;
            uses.set(key, (uses.get(key) ?? 0) + 1);
        }
    }
    return [...uses.values()].filter((n) => n !== 2).length;
}

/** Closed, valid, a closed soup manifold-3d takes; its volume. */
function solidVolume(mesh: HalfEdgeMesh): number {
    expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    const soup = halfEdgeToMeshGL(mesh, 1);
    expect(openEdges(soup)).toBe(0);
    const { Manifold, Mesh } = wasm;
    return Math.abs(new Manifold(new Mesh(soup)).volume());
}

/** The rail corner's wall edges, station by station. */
function railEdges(mesh: HalfEdgeMesh, corner: number): HalfEdge[] {
    const rec = [...mesh.records.loftRails.values()][0];
    const out: HalfEdge[] = [];
    for (let k = 0; k + 1 < rec.rings.length; k++) {
        out.push(mesh.findHalfEdge(mesh.vertices.get(rec.rings[k][corner])!, mesh.vertices.get(rec.rings[k + 1][corner])!)!);
    }
    return out;
}

/** Every sample of the edges' curves lies on `on` (distance to it), to 1e-9; they are of `kind`. */
function expectCarried(edges: HalfEdge[], kind: RailCurve['type'], on: (p: Vector3) => number): void {
    for (const h of edges) {
        expect(h.curve.type).toBe(kind);
        for (const t of [0, 0.2, 0.5, 0.8, 1]) expect(on(railCurvePoint(h.curve as RailCurve, t))).toBeLessThan(1e-9);
    }
}

/** Distance from `p` to the arc's circle (in its plane, at its radius). */
function offCircle(arc: ArcCurve, p: Vector3): number {
    const d = p.clone().sub(arc.center);
    const h = d.dot(arc.normal);
    return Math.hypot(h, d.addScaledVector(arc.normal, -h).length() - arc.radius);
}

/** Distance from `p` to a cubic (dense samples, then a ternary refine). */
function offBezier(c: BezierCurve, p: Vector3): number {
    const dist = (t: number) => pointOnBezier(c, t).distanceTo(p);
    let best = 0;
    for (let i = 1; i <= 400; i++) if (dist(i / 400) < dist(best / 400)) best = i;
    let lo = Math.max(0, (best - 1) / 400), hi = Math.min(1, (best + 1) / 400);
    for (let it = 0; it < 80; it++) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (dist(m1) < dist(m2)) hi = m2; else lo = m1;
    }
    return dist((lo + hi) / 2);
}

const FRAMES: [string, Frame][] = [['axis-aligned', AXIS_ALIGNED], ['skew, off-origin', SKEW]];

describe('ADR-027 L4 — one rail', () => {
    it.each(FRAMES)('a straight rail lofts as the plain loft does (%s)', (_n, f) => {
        const target = SQUARE.map(([x, y]) => P(f, x + 0.5, y, 3));
        const b = build(f, target, [{ corner: 0, pieces: [{ a: P(f, 0, 0, 0), b: P(f, 0.5, 0, 3), curve: null }] }]);
        expect(b.result.faceted).toBe(0);
        expect(b.result.sideFaces).toHaveLength(4);
        expect(Math.abs(solidVolume(b.mesh) - 12) / 12).toBeLessThan(1e-6);
        expect(b.mesh.records.loftRails.size).toBe(1);
    });

    it.each(FRAMES)('an arc rail with translated profiles: every wall edge is the rail\'s arc, translated (%s)', (_n, f) => {
        const rail = halfCircleRail(f, 0, 0);
        const target = SQUARE.map(([x, y]) => P(f, x, y, 3));
        const b = build(f, target, [{ corner: 0, pieces: [rail] }]);
        expect(b.result.faceted).toBe(0);
        // A half-turn is cut into two quarter-turn pieces: one station between.
        expect([...b.mesh.records.loftRails.values()][0].rings).toHaveLength(3);
        const arc = rail.curve as ArcCurve;
        expectCarried(railEdges(b.mesh, 0), 'arc', (p) => offCircle(arc, p));
        // The other corners' edges are the same arc moved to them.
        SQUARE.forEach(([x, y], i) => {
            const moved = { ...arc, center: arc.center.clone().add(P(f, x, y, 0).sub(P(f, 0, 0, 0))) };
            expectCarried(railEdges(b.mesh, i), 'arc', (p) => offCircle(moved, p));
        });
        // Cavalieri: every horizontal section is the square, so V = A·h.
        expect(Math.abs(solidVolume(b.mesh) - 12) / 12).toBeLessThan(5e-3);
    });

    it.each(FRAMES)('a cubic Bézier rail to a smaller profile: every wall edge is a cubic, exact (%s)', (_n, f) => {
        // Controls rise evenly in z, so z = 3τ along every corner's edge.
        const rail: BezierCurve = { type: 'bezier-cubic', controls: [P(f, 0, 0, 0), P(f, -1, 0, 1), P(f, -1, 0.5, 2), P(f, 0.5, 0.5, 3)] };
        const target = SQUARE.map(([x, y]) => P(f, 0.5 + x / 2, 0.5 + y / 2, 3));
        const b = build(f, target, [{ corner: 0, pieces: [{ a: rail.controls[0], b: rail.controls[3], curve: rail }] }]);
        expect(b.result.faceted).toBe(0);
        expectCarried(railEdges(b.mesh, 0), 'bezier-cubic', (p) => offBezier(rail, p));
        for (let i = 1; i < 4; i++) expect(railEdges(b.mesh, i).every((h) => h.curve.type === 'bezier-cubic')).toBe(true);
        // Section at τ: the square of side 2 − τ, at height 3τ: V = ∫ (2 − τ)² 3 dτ = 7.
        expect(Math.abs(solidVolume(b.mesh) - 7) / 7).toBeLessThan(5e-3);
    });

    it.each(FRAMES)('an arc rail to a smaller profile: every edge exact, the walls rational patches (%s)', (_n, f) => {
        const rail = halfCircleRail(f, 0, 0);
        const target = SQUARE.map(([x, y]) => P(f, x / 2, y / 2, 3));
        const b = build(f, target, [{ corner: 0, pieces: [rail] }]);
        expect(b.result.faceted).toBe(0);
        const arc = rail.curve as ArcCurve;
        expectCarried(railEdges(b.mesh, 0), 'arc', (p) => offCircle(arc, p));
        // One station at each quarter-turn of the rail.
        const rec = [...b.mesh.records.loftRails.values()][0];
        expect(rec.rings).toHaveLength(3);
        // Each other corner's edge is a rational cubic: the rail's point at the
        // rational parameter t plus the corner's offset shrunk with s = (k + t)/2.
        const ring0 = rec.rings[0].map((id) => b.mesh.vertices.get(id)!.position);
        const offsets = ring0.map((p) => p.clone().sub(ring0[0]));
        for (let k = 0; k < 2; k++) {
            const piece = railEdges(b.mesh, 0)[k];
            const from = b.mesh.vertices.get(rec.rings[k][0])!.position;
            const to = b.mesh.vertices.get(rec.rings[k + 1][0])!.position;
            const railAt = rationalConicAt(piece.curve as ArcCurve, from, to);
            for (let i = 1; i < 4; i++) {
                const h = railEdges(b.mesh, i)[k];
                expect(h.curve.type).toBe('rational-bezier-cubic');
                const c = h.curve as RationalBezierCubic;
                for (const t of [0, 0.3, 0.5, 0.8, 1]) {
                    const s = (k + t) / 2;
                    const expected = railAt(t).addScaledVector(offsets[i], 1 - s / 2);
                    const got = pointOnRationalBezier(c, c.controls[0].distanceTo(h.twin!.vertex.position) < 1e-9 ? t : 1 - t);
                    expect(got.distanceTo(expected)).toBeLessThan(1e-9);
                }
            }
        }
        // Every wall is a patch ruled between its two long edges at equal t:
        // its rows at the long sides are those edges' points.
        const walls = [...b.mesh.faces.values()].filter((g) => g.surface.kind === 'rational-bezier-bicubic-patch');
        expect(walls).toHaveLength(8);
        // V = Σ ∫ (2 − s)² z′ dt over each quarter, s = (k + t)/2, z the rail's height at rational t.
        let v = 0;
        const N = 20000;
        for (let k = 0; k < 2; k++) {
            const from = b.mesh.vertices.get(rec.rings[k][0])!.position;
            const to = b.mesh.vertices.get(rec.rings[k + 1][0])!.position;
            const railAt = rationalConicAt(railEdges(b.mesh, 0)[k].curve as ArcCurve, from, to);
            const up = D(f, 0, 0, 1);
            for (let q = 0; q < N; q++) {
                const t0 = q / N, t1 = (q + 1) / N, tm = (q + 0.5) / N;
                const dz = railAt(t1).sub(railAt(t0)).dot(up);
                v += (2 - (k + tm) / 2) ** 2 * dz;
            }
        }
        expect(Math.abs(solidVolume(b.mesh) - v) / v).toBeLessThan(5e-3);
    });
});

/** A conic arc edge from `from` to `to` at its rational parameter (weights 1, cos(Δ/2), 1). */
function rationalConicAt(c: ArcCurve, from: Vector3, to: Vector3): (t: number) => Vector3 {
    const w = Math.cos(Math.abs(c.sweepAngle) / 2);
    const m = pointOnArc(c, 0.5);
    const p1 = c.center.clone().add(m.sub(c.center).divideScalar(w));
    return (t: number) => {
        const b0 = (1 - t) ** 2, b1 = 2 * t * (1 - t) * w, b2 = t * t;
        return from.clone().multiplyScalar(b0).addScaledVector(p1, b1).addScaledVector(to, b2).divideScalar(b0 + b1 + b2);
    };
}

describe('ADR-027 L4 — two rails', () => {
    it.each(FRAMES)('two arc rails, translates of each other: every edge exact (%s)', (_n, f) => {
        const r0 = halfCircleRail(f, 0, 0), r2 = halfCircleRail(f, 2, 2);
        const target = SQUARE.map(([x, y]) => P(f, x, y, 3));
        const b = build(f, target, [{ corner: 0, pieces: [r0] }, { corner: 2, pieces: [r2] }]);
        expect(b.result.faceted).toBe(0);
        expectCarried(railEdges(b.mesh, 0), 'arc', (p) => offCircle(r0.curve as ArcCurve, p));
        expectCarried(railEdges(b.mesh, 2), 'arc', (p) => offCircle(r2.curve as ArcCurve, p));
        expect(railEdges(b.mesh, 1).every((h) => h.curve.type === 'arc')).toBe(true);
        expect(Math.abs(solidVolume(b.mesh) - 12) / 12).toBeLessThan(5e-3);
    });

    it.each(FRAMES)('two cubic rails of different shapes bound the walls: every edge a cubic (%s)', (_n, f) => {
        const c0: BezierCurve = { type: 'bezier-cubic', controls: [P(f, 0, 0, 0), P(f, -1, 0, 1), P(f, -1, 0, 2), P(f, 0, 0, 3)] };
        const c1: BezierCurve = { type: 'bezier-cubic', controls: [P(f, 2, 0, 0), P(f, 2.5, 0, 1), P(f, 2.5, 0, 2), P(f, 2, 0, 3)] };
        const target = SQUARE.map(([x, y]) => P(f, x, y, 3));
        const b = build(f, target, [
            { corner: 0, pieces: [{ a: c0.controls[0], b: c0.controls[3], curve: c0 }] },
            { corner: 1, pieces: [{ a: c1.controls[0], b: c1.controls[3], curve: c1 }] },
        ]);
        expect(b.result.faceted).toBe(0);
        expectCarried(railEdges(b.mesh, 0), 'bezier-cubic', (p) => offBezier(c0, p));
        expectCarried(railEdges(b.mesh, 1), 'bezier-cubic', (p) => offBezier(c1, p));
        // The wall between the two rails is ruled on them.
        const wall = [...b.mesh.faces.values()].find((x) => x.surface.kind === 'ruled'
            && [x.surface.railA.curve, x.surface.railB.curve].includes(railEdges(b.mesh, 0)[0].curve)
            && [x.surface.railA.curve, x.surface.railB.curve].includes(railEdges(b.mesh, 1)[0].curve));
        expect(wall).toBeDefined();
        // Section at height 3τ: a quad with y 0, 0, 2, 2. Corner 2 takes ⅔
        // of rail 1's move and ⅓ of rail 0's (by the perimeter from rail 1
        // round to rail 0), corner 3 the reverse; its area is
        // x1 + x2 − x3 − x0, so V = ∫ (x1 + x2 − x3 − x0)·3 dτ.
        const dx = (c: BezierCurve, t: number, x0: number) => pointOnBezier({ type: 'bezier-cubic', controls: c.controls.map((p) => p.clone().applyMatrix4(f.clone().invert())) as BezierCurve['controls'] }, t).x - x0;
        let v = 0;
        const N = 4000;
        for (let q = 0; q < N; q++) {
            const t = (q + 0.5) / N;
            const d0 = dx(c0, t, 0), d1 = dx(c1, t, 2);
            const x0 = d0, x1 = 2 + d1, x2 = 2 + (2 * d1 + d0) / 3, x3 = (d1 + 2 * d0) / 3;
            v += (x1 + x2 - x3 - x0) * 3 / N;
        }
        expect(Math.abs(solidVolume(b.mesh) - v) / v).toBeLessThan(5e-3);
    });
});

describe('ADR-027 L4 — through three profiles', () => {
    it('a rail through the middle profile\'s corner, a chain of an arc and a line', () => {
        const f = AXIS_ALIGNED;
        const mid = SQUARE.map(([x, y]) => P(f, x, y, 3));
        const top = SQUARE.map(([x, y]) => P(f, x, y, 5));
        const rail = halfCircleRail(f, 0, 0);
        const b = build(f, top, [{ corner: 0, pieces: [rail, { a: P(f, 0, 0, 3), b: P(f, 0, 0, 5), curve: null }] }], [mid]);
        expect(b.result.faceted).toBe(0);
        expect([...b.mesh.records.loftRails.values()][0].profiles).toEqual([0, 2, 3]);
        expect(Math.abs(solidVolume(b.mesh) - 20) / 20).toBeLessThan(5e-3);
    });
});

describe('ADR-027 L4 — refused before anything changes', () => {
    it('a rail that does not reach the last profile', () => {
        const mesh = new HalfEdgeMesh();
        const face = squareFace(mesh, AXIS_ALIGNED);
        const before = JSON.stringify(meshToJSON(mesh));
        const target = SQUARE.map(([x, y]) => new Vector3(x, y, 3));
        expect(() => loftAlongRails(mesh, face, [target], [{ corner: 0, pieces: [{ a: new Vector3(0, 0, 0), b: new Vector3(-1, 0, 2), curve: null }] }]))
            .toThrow(LoftRailRefusal);
        expect(JSON.stringify(meshToJSON(mesh))).toBe(before);
    });

    it('a rail that does not start at a corner, and two rails on one corner', () => {
        const mesh = new HalfEdgeMesh();
        const face = squareFace(mesh, AXIS_ALIGNED);
        const target = SQUARE.map(([x, y]) => new Vector3(x, y, 3));
        const ok = { a: new Vector3(0, 0, 0), b: new Vector3(0, 0, 3), curve: null };
        expect(() => loftAlongRails(mesh, face, [target], [{ corner: 0, pieces: [{ ...ok, a: new Vector3(1, 0, 0) }] }]))
            .toThrow(/must run from a corner/);
        expect(() => loftAlongRails(mesh, face, [target], [{ corner: 0, pieces: [ok] }, { corner: 0, pieces: [ok] }]))
            .toThrow(/same corner/);
    });
});

describe('ADR-027 L4 — save, load, undo', () => {
    it('save and load are byte for byte in a skew frame; undo and redo through the command manager', () => {
        const f = SKEW;
        const json0 = (() => { const m = new HalfEdgeMesh(); squareFace(m, f); return JSON.stringify(meshToJSON(m)); })();
        const b = build(f, SQUARE.map(([x, y]) => P(f, x / 2, y / 2, 3)), [{ corner: 0, pieces: [halfCircleRail(f, 0, 0)] }]);
        const after = JSON.stringify(meshToJSON(b.mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(after));
        expect(JSON.stringify(meshToJSON(back))).toBe(after);
        expect(back.records.loftRails.size).toBe(1);
        b.cmds.undo();
        expect(b.mesh.records.loftRails.size).toBe(0);
        // The mesh is the square again (ids aside, nothing of the loft remains).
        expect(b.mesh.faces.size).toBe(JSON.parse(json0).faces.length);
        b.cmds.redo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(after);
    });
});

describe('ADR-091 band 4 — a rail moved re-fits the loft', () => {
    it.each(FRAMES)('the rail\'s middle point dragged out: the walls follow, the arcs re-fitted (%s)', (_n, f) => {
        const rail = halfCircleRail(f, 0, 0);
        const b = build(f, SQUARE.map(([x, y]) => P(f, x, y, 3)), [{ corner: 0, pieces: [rail] }]);
        const rec = [...b.mesh.records.loftRails.values()][0];
        const mid = b.mesh.vertices.get(rec.rings[1][0])!;
        const before = JSON.stringify(meshToJSON(b.mesh));
        expect(b.cmds.execute(new SnapshotCommand(b.mesh, () => {
            mid.position.add(D(f, -0.5, 0, 0));
        }, 'Move'))).toBe(true);
        expect(b.mesh.records.loftRails.size).toBe(1);
        // Every other corner at that station moved with the rail.
        SQUARE.forEach(([x, y], i) => {
            const v = b.mesh.vertices.get(rec.rings[1][i])!;
            expect(v.position.distanceTo(mid.position.clone().add(P(f, x, y, 0).sub(P(f, 0, 0, 0))))).toBeLessThan(1e-9);
        });
        // The rail's pieces are still arcs ending at their vertices, and
        // every other corner's edge is the rail's piece, translated.
        const railHes = railEdges(b.mesh, 0);
        for (let i = 1; i < 4; i++) {
            railEdges(b.mesh, i).forEach((h, k) => {
                expect(h.curve.type).toBe('arc');
                const r = railHes[k].curve as ArcCurve;
                const c = h.curve as ArcCurve;
                expect(c.radius).toBeCloseTo(r.radius, 9);
                for (const t of [0, 0.5, 1]) {
                    const offset = P(f, SQUARE[i][0], SQUARE[i][1], 0).sub(P(f, 0, 0, 0));
                    const pr = pointOnArc(r, t).add(offset);
                    const near = Math.min(pointOnArc(c, t).distanceTo(pr), pointOnArc(c, 1 - t).distanceTo(pr));
                    expect(near).toBeLessThan(1e-9);
                }
            });
        }
        expect(solidVolume(b.mesh)).toBeGreaterThan(11.5);
        // Save and load, undo and redo, byte for byte.
        const after = JSON.stringify(meshToJSON(b.mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(after));
        expect(JSON.stringify(meshToJSON(back))).toBe(after);
        b.cmds.undo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(before);
        b.cmds.redo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(after);
    });

    it('the Bézier rail reshaped: every other corner\'s cubic re-derived', () => {
        const f = AXIS_ALIGNED;
        const rail: BezierCurve = { type: 'bezier-cubic', controls: [P(f, 0, 0, 0), P(f, -1, 0, 1), P(f, -1, 0.5, 2), P(f, 0.5, 0.5, 3)] };
        const b = build(f, SQUARE.map(([x, y]) => P(f, 0.5 + x / 2, 0.5 + y / 2, 3)), [{ corner: 0, pieces: [{ a: rail.controls[0], b: rail.controls[3], curve: rail }] }]);
        const h = railEdges(b.mesh, 0)[0];
        const reshaped: BezierCurve = { type: 'bezier-cubic', controls: [rail.controls[0].clone(), P(f, -2, -1, 1), P(f, 1, -1, 2), rail.controls[3].clone()] };
        expect(b.cmds.execute(new SnapshotCommand(b.mesh, () => { h.curve = reshaped; h.twin!.curve = reshaped; }, 'Edit curve'))).toBe(true);
        expect(b.mesh.records.loftRails.size).toBe(1);
        // Corner 2's edge: the rail moved by the plain loft's corner offset.
        const c2 = railEdges(b.mesh, 2)[0].curve as BezierCurve;
        const lerp = (t: number) => new Vector3(2 - t, 2 - t, 0);
        for (const t of [0.25, 0.5, 0.75]) {
            const expected = pointOnBezier(reshaped, t).add(lerp(t));
            const at = pointOnBezier(c2, t);
            const atRev = pointOnBezier(c2, 1 - t);
            expect(Math.min(at.distanceTo(expected), atRev.distanceTo(expected))).toBeLessThan(1e-9);
        }
        expect(Math.abs(solidVolume(b.mesh) - 7) / 7).toBeLessThan(5e-3);
    });

    it('a profile corner moved: the stations between follow it (a Bézier rail)', () => {
        const f = AXIS_ALIGNED;
        const rail: BezierCurve = { type: 'bezier-cubic', controls: [P(f, 0, 0, 0), P(f, -1, 0, 1), P(f, -1, 0.5, 2), P(f, 0.5, 0.5, 3)] };
        const b = build(f, SQUARE.map(([x, y]) => P(f, 0.5 + x / 2, 0.5 + y / 2, 3)), [{ corner: 0, pieces: [{ a: rail.controls[0], b: rail.controls[3], curve: rail }] }]);
        const rec = [...b.mesh.records.loftRails.values()][0];
        const corner = b.mesh.vertices.get(rec.rings[0][2])!;
        expect(b.cmds.execute(new SnapshotCommand(b.mesh, () => { corner.position.x += 0.4; }, 'Move'))).toBe(true);
        expect(b.mesh.records.loftRails.size).toBe(1);
        // Corner 2's edge now leaves the moved corner: the rail plus (2.4 − 1.4s, 2 − s, 0).
        const c2 = railEdges(b.mesh, 2)[0].curve as BezierCurve;
        for (const t of [0.25, 0.5, 0.75]) {
            const expected = pointOnBezier(rail, t).add(new Vector3(2.4 - 1.4 * t, 2 - t, 0));
            expect(Math.min(pointOnBezier(c2, t).distanceTo(expected), pointOnBezier(c2, 1 - t).distanceTo(expected))).toBeLessThan(1e-9);
        }
        expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('a profile corner moved on an arc rail\'s loft: the walls re-fit exact, rational tracks beside the arc', () => {
        const b = build(AXIS_ALIGNED, SQUARE.map(([x, y]) => P(AXIS_ALIGNED, x, y, 3)), [{ corner: 0, pieces: [halfCircleRail(AXIS_ALIGNED, 0, 0)] }]);
        const rec = [...b.mesh.records.loftRails.values()][0];
        const corner = b.mesh.vertices.get(rec.rings[0][2])!;
        const mid = b.mesh.vertices.get(rec.rings[1][2])!.position.clone();
        b.cmds.execute(new SnapshotCommand(b.mesh, () => { corner.position.x += 0.4; }, 'Move'));
        expect(b.mesh.records.loftRails.size).toBe(1);
        // The middle station's corner 2 is half-way between the source's moved and the target's.
        expect(b.mesh.vertices.get(rec.rings[1][2])!.position.x - mid.x).toBeCloseTo(0.2, 9);
        // Corners 1 and 3 still move as translates of the rail; corner 2 no longer does.
        for (const i of [1, 3]) expect(railEdges(b.mesh, i).every((h) => h.curve.type === 'arc')).toBe(true);
        expect(railEdges(b.mesh, 2).every((h) => h.curve.type === 'rational-bezier-cubic')).toBe(true);
        expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
    });

    it('a derived corner moved on its own demotes the record (its edit wins)', () => {
        const b = build(AXIS_ALIGNED, SQUARE.map(([x, y]) => P(AXIS_ALIGNED, x, y, 3)), [{ corner: 0, pieces: [halfCircleRail(AXIS_ALIGNED, 0, 0)] }]);
        const rec = [...b.mesh.records.loftRails.values()][0];
        const v = b.mesh.vertices.get(rec.rings[1][2])!;
        const x = v.position.x;
        b.cmds.execute(new SnapshotCommand(b.mesh, () => { v.position.x += 0.25; }, 'Move'));
        expect(b.mesh.records.loftRails.size).toBe(0);
        expect(v.position.x).toBeCloseTo(x + 0.25, 12);
    });

    it('the whole solid moved: the record is kept', () => {
        const b = build(AXIS_ALIGNED, SQUARE.map(([x, y]) => P(AXIS_ALIGNED, x, y, 3)), [{ corner: 0, pieces: [halfCircleRail(AXIS_ALIGNED, 0, 0)] }]);
        const m = new Matrix4().makeTranslation(5, 5, 5);
        b.cmds.execute(new SnapshotCommand(b.mesh, () => {
            for (const v of b.mesh.vertices.values()) v.position.applyMatrix4(m);
            for (const h of b.mesh.halfEdges.values()) {
                if (h.curve.type === 'arc' && h.twin && h.id < h.twin.id) {
                    const c = { ...h.curve, center: h.curve.center.clone().applyMatrix4(m) };
                    h.curve = c; h.twin.curve = c;
                }
            }
        }, 'Move'));
        expect(b.mesh.records.loftRails.size).toBe(1);
        expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
    });
});
