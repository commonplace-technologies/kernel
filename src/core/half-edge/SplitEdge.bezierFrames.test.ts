/**
 * `splitEdge` splits every curve it accepts, and `findEdgeAtPoint` measures
 * to the curve, not its chord.
 *
 * Measured 2026-10-03 on main: a cubic Bezier from (0,3,0) to (4,3,0) with
 * controls (1,8,0), (3,8,0), split at (2,6.75,0), came back with curve
 * types `["bezier-cubic","bezier-cubic","line","line"]` and `validateMesh`
 * clean: one half drew the whole curve from A to the old end, the other a
 * straight line. The same held for every Bezier kind and for an open
 * `uv-line` / `uv-arc` trim (a window's sill). `findEdgeAtPoint` tested
 * every edge against its chord, so a point on the Bezier was not found and
 * a point on its chord was, and the Line tool split the Bezier there.
 *
 * Every fixture is built in three frames: as measured, rotated off-origin,
 * and at building scale tilted off-origin.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import type { ArcCurve, BezierCurve, EdgeCurve, SurfaceTrim, UVArc, UVLine } from './EdgeCurve';
import { bindSurfaceTrimHost } from './EdgeCurve';
import { sampleHalfEdgeAtParameters, tessellateHalfEdge } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { tagWindowPanesAsHostPatch } from './WindowPaneHostPatch';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { pointOnBezier } from '../math/BezierMath';
import { pointOnRationalBezier } from '../math/RationalBezierMath';
import { pointOnBezierGeneral, pointOnRationalBezierGeneral } from '../math/BezierGeneralMath';
import { pointOnArc } from '../math/ArcMath';
import { OWN_SIZE_DEVIATION } from './RenderDeviation';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from './MeshSurfaceTrimEdges';

interface Frame {
    name: string;
    /** Canonical point → model point. */
    m: Matrix4;
    scale: number;
}

function frame(name: string, axis: Vector3, angle: number, offset: Vector3, scale: number): Frame {
    const m = new Matrix4().compose(
        offset,
        new Quaternion().setFromAxisAngle(axis.clone().normalize(), angle),
        new Vector3(scale, scale, scale),
    );
    return { name, m, scale };
}

const FRAMES: Frame[] = [
    frame('as measured (XY, at the origin)', new Vector3(0, 0, 1), 0, new Vector3(), 1),
    frame('rotated, off-origin', new Vector3(0.31, -0.52, 0.79), 0.83, new Vector3(13.7, -4.2, 6.9), 3),
    frame('building scale, tilted, off-origin', new Vector3(-0.4, 0.3, 0.86), 2.1, new Vector3(250, -130, 12), 10),
];

// The nearest-point search and the split are the lazy half (`CurvedEdgeOps`).
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const at = (f: Frame, x: number, y: number, z = 0): Vector3 => new Vector3(x, y, z).applyMatrix4(f.m);
const dir = (f: Frame, x: number, y: number, z: number): Vector3 =>
    new Vector3(x, y, z).transformDirection(f.m).normalize();

type BezierKind = 'bezier-cubic' | 'rational-bezier-cubic' | 'bezier-general' | 'rational-bezier-general';
const KINDS: BezierKind[] = ['bezier-cubic', 'rational-bezier-cubic', 'bezier-general', 'rational-bezier-general'];

/** The curve of each kind, and its evaluator (the math module's, not the split's). */
function bezierCurve(f: Frame, kind: BezierKind): { curve: EdgeCurve; pointAt: (t: number) => Vector3 } {
    // The measured cubic; the general kinds are quintic, the rational ones
    // have weights far from 1, so no kind reduces to another.
    const cubic = [at(f, 0, 3), at(f, 1, 8), at(f, 3, 8), at(f, 4, 3)] as BezierCurve['controls'];
    const quintic = [at(f, 0, 3), at(f, 0.8, 7), at(f, 1.6, 9.5, 0.4), at(f, 2.4, 8, -0.6), at(f, 3.2, 6), at(f, 4, 3)];
    switch (kind) {
        case 'bezier-cubic': {
            const curve: BezierCurve = { type: kind, controls: cubic };
            return { curve, pointAt: (t) => pointOnBezier(curve, t) };
        }
        case 'rational-bezier-cubic': {
            const curve = { type: kind, controls: cubic, weights: [1, 2.5, 0.7, 1.3] as const };
            return { curve, pointAt: (t) => pointOnRationalBezier(curve, t) };
        }
        case 'bezier-general': {
            const curve = { type: kind, controls: quintic };
            return { curve, pointAt: (t) => pointOnBezierGeneral(curve, t) };
        }
        case 'rational-bezier-general': {
            const curve = { type: kind, controls: quintic, weights: [1, 0.6, 2, 1.4, 0.9, 1.1] };
            return { curve, pointAt: (t) => pointOnRationalBezierGeneral(curve, t) };
        }
    }
}

function bezierEdge(mesh: HalfEdgeMesh, a: Vertex, b: Vertex, curve: EdgeCurve): HalfEdge {
    switch (curve.type) {
        case 'bezier-cubic': return mesh.makeBezierEdge(a, b, curve);
        case 'rational-bezier-cubic': return mesh.makeRationalBezierEdge(a, b, curve);
        case 'bezier-general': return mesh.makeBezierGeneralEdge(a, b, curve);
        case 'rational-bezier-general': return mesh.makeRationalBezierGeneralEdge(a, b, curve);
        default: throw new Error(curve.type);
    }
}

/** A free Bezier wire from its t = 0 end to its t = 1 end. */
function bezierWire(f: Frame, kind: BezierKind) {
    const { curve, pointAt } = bezierCurve(f, kind);
    const mesh = new HalfEdgeMesh();
    const a = mesh.addVertex(pointAt(0));
    const b = mesh.addVertex(pointAt(1));
    return { mesh, a, b, he: bezierEdge(mesh, a, b, curve), pointAt };
}

/** Every edge-pair of `mesh` once. */
function edgePairs(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const he of mesh.halfEdges.values()) {
        if (seen.has(he)) continue;
        seen.add(he);
        if (he.twin) seen.add(he.twin);
        out.push(he);
    }
    return out;
}

/**
 * Each half-edge's curve is the original curve between its ends' own
 * parameters: walking `s` of the way along it reads the original at the
 * same fraction of its parameter span. Checked on both halves of each pair.
 */
function expectHalvesOnOriginal(
    mesh: HalfEdgeMesh,
    pointAt: (t: number) => Vector3,
    param: Map<Vertex, number>,
    scale: number,
): void {
    for (const pair of edgePairs(mesh)) {
        for (const he of [pair, pair.twin!]) {
            const t0 = param.get(he.twin!.vertex)!;
            const t1 = param.get(he.vertex)!;
            const ss = [0.05, 0.2, 0.37, 0.5, 0.71, 0.9, 0.98];
            const pts = sampleHalfEdgeAtParameters(he, ss);
            ss.forEach((s, i) => {
                expect(pts[i].distanceTo(pointAt(t0 + (t1 - t0) * s))).toBeLessThan(1e-9 * scale);
            });
            // The drawn polyline, too: every sample on the original curve.
            for (const p of tessellateHalfEdge(he, OWN_SIZE_DEVIATION, mesh)) {
                expect(distanceToCurve(pointAt, p, t0, t1)).toBeLessThan(1e-9 * scale);
            }
        }
    }
}

/** Distance from `p` to the original curve over `[t0, t1]`, by dense bracketing. */
function distanceToCurve(pointAt: (t: number) => Vector3, p: Vector3, t0: number, t1: number): number {
    let lo = Math.min(t0, t1);
    let hi = Math.max(t0, t1);
    // Shrink the bracket around the nearest of N samples, ten times over.
    for (let round = 0; round < 10; round++) {
        const n = 40;
        let best = lo;
        let bestD = Infinity;
        for (let i = 0; i <= n; i++) {
            const t = lo + ((hi - lo) * i) / n;
            const d = pointAt(t).distanceTo(p);
            if (d < bestD) { bestD = d; best = t; }
        }
        const w = (hi - lo) / n;
        lo = Math.max(Math.min(t0, t1), best - w);
        hi = Math.min(Math.max(t0, t1), best + w);
    }
    return pointAt((lo + hi) / 2).distanceTo(p);
}

describe('splitEdge splits a Bezier of every kind into two halves of the curve', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            for (const kind of KINDS) {
                for (const t of [0.13, 0.5, 0.81]) {
                    for (const side of ['the half-edge from t = 0', 'its twin'] as const) {
                        it(`${kind} at t = ${t}, split through ${side}`, () => {
                            const { mesh, a, b, he, pointAt } = bezierWire(f, kind);
                            const m = mesh.splitEdge(side === 'its twin' ? he.twin! : he, pointAt(t));
                            expect(validateMesh(mesh)).toEqual([]);
                            const pairs = edgePairs(mesh);
                            expect(pairs).toHaveLength(2);
                            for (const pair of pairs) {
                                expect(pair.curve.type).toBe(kind);
                                // The two halves of a pair share one curve.
                                expect(pair.twin!.curve).toBe(pair.curve);
                            }
                            expectHalvesOnOriginal(mesh, pointAt, new Map([[a, 0], [m, t], [b, 1]]), f.scale);
                        });
                    }
                }
            }

            it('the measured cubic, split twice: three pieces of one curve', () => {
                const { mesh, a, b, he, pointAt } = bezierWire(f, 'bezier-cubic');
                const m1 = mesh.splitEdge(he, at(f, 2, 6.75));
                const piece = edgePairs(mesh).find((p) => p.vertex === b || p.twin!.vertex === b)!;
                const m2 = mesh.splitEdge(piece, pointAt(0.8));
                expect(validateMesh(mesh)).toEqual([]);
                expect(edgePairs(mesh).map((p) => p.curve.type)).toEqual(['bezier-cubic', 'bezier-cubic', 'bezier-cubic']);
                expectHalvesOnOriginal(mesh, pointAt, new Map([[a, 0], [m1, 0.5], [m2, 0.8], [b, 1]]), f.scale);
            });

            it('a cubic bounding a face: the face keeps both pieces of its curved side', () => {
                const { mesh, a, b, he, pointAt } = bezierWire(f, 'bezier-cubic');
                const c = mesh.addVertex(at(f, 2, 0));
                mesh.makeFaceEdge(b, c);
                mesh.makeFaceEdge(c, a);
                expect(mesh.faces.size).toBe(1);
                const face = [...mesh.faces.values()][0];
                const m = mesh.splitEdge(he, pointAt(0.3));
                expect(validateMesh(mesh)).toEqual([]);
                const loop = mesh.getFaceHalfEdges(face);
                expect(loop).toHaveLength(4);
                expect(loop.filter((h) => h.curve.type === 'bezier-cubic')).toHaveLength(2);
                const param = new Map([[a, 0], [m, 0.3], [b, 1]]);
                for (const h of loop.filter((x) => x.curve.type === 'bezier-cubic')) {
                    const t0 = param.get(h.twin!.vertex)!;
                    const t1 = param.get(h.vertex)!;
                    const [p] = sampleHalfEdgeAtParameters(h, [0.5]);
                    expect(p.distanceTo(pointAt((t0 + t1) / 2))).toBeLessThan(1e-9 * f.scale);
                }
            });
        });
    }
});

describe('findEdgeAtPoint measures to the curve, not its chord', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            for (const kind of KINDS) {
                it(`a ${kind} edge: found on the curve, not on its chord`, () => {
                    const { mesh, he, pointAt } = bezierWire(f, kind);
                    for (const t of [0.05, 0.3, 0.5, 0.77, 0.95]) {
                        // Within a weld tolerance far under the curve's render sag.
                        const found = mesh.findEdgeAtPoint(pointAt(t), 1e-7 * f.scale);
                        expect(found === he || found === he.twin).toBe(true);
                    }
                    // The chord's middle and a point on it near one end are off
                    // the curve, at the default tolerance.
                    expect(mesh.findEdgeAtPoint(pointAt(0).lerp(pointAt(1), 0.5))).toBeNull();
                    expect(mesh.findEdgeAtPoint(pointAt(0).lerp(pointAt(1), 0.35))).toBeNull();
                });
            }

            it('an arc: found at its apex, not at its chord; a circle at its rim', () => {
                const mesh = new HalfEdgeMesh();
                const normal = dir(f, 0, 0, 1);
                const arc: ArcCurve = {
                    type: 'arc', center: at(f, 20, 0), normal: normal.clone(), radius: 10 * f.scale,
                    startAngle: 0, sweepAngle: Math.PI, refAxis: dir(f, 1, 0, 0),
                };
                const he = mesh.makeArcEdge(mesh.addVertex(pointOnArc(arc, 0)), mesh.addVertex(pointOnArc(arc, 1)), arc);
                for (const t of [0.15, 0.5, 0.85]) {
                    const found = mesh.findEdgeAtPoint(pointOnArc(arc, t), 1e-7 * f.scale);
                    expect(found === he || found === he.twin).toBe(true);
                }
                expect(mesh.findEdgeAtPoint(at(f, 20, 0), 1e-7 * f.scale)).toBeNull();

                const { edge: circle } = mesh.makeCircleEdge(at(f, -30, 0), 2 * f.scale, normal);
                const rim = at(f, -30 + 2 * Math.cos(1.1), 2 * Math.sin(1.1));
                const found = mesh.findEdgeAtPoint(rim, 1e-7 * f.scale);
                expect(found === circle || found === circle.twin).toBe(true);
            });

            it('a Line tool click on the curve splits it there, on the curve', () => {
                const { mesh, a, b, pointAt } = bezierWire(f, 'rational-bezier-cubic');
                const v = resolveDrawVertex(mesh, pointAt(0.42));
                expect(v).not.toBe(a);
                expect(v).not.toBe(b);
                expect(mesh.vertices.size).toBe(3);
                // The click split the curve: two edges, both ending at the new vertex.
                const pairs = edgePairs(mesh);
                expect(pairs).toHaveLength(2);
                for (const p of pairs) expect(p.vertex === v || p.twin!.vertex === v).toBe(true);
                expect(validateMesh(mesh)).toEqual([]);
                expectHalvesOnOriginal(mesh, pointAt, new Map([[a, 0], [v, 0.42], [b, 1]]), f.scale);
            });

            it('a Line tool click on the chord makes a free vertex and leaves the curve whole', () => {
                const { mesh, he, pointAt } = bezierWire(f, 'bezier-cubic');
                const curve = he.curve;
                resolveDrawVertex(mesh, pointAt(0).lerp(pointAt(1), 0.5));
                expect(mesh.vertices.size).toBe(3);
                expect(edgePairs(mesh)).toHaveLength(1);
                expect(he.curve).toBe(curve);
            });
        });
    }
});

describe('trims on a curved wall', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });

    for (const f of FRAMES) {
        describe(f.name, () => {
            const R = 5 * f.scale;
            const H = 8 * f.scale;
            const axis = dir(f, 0, 0, 1);
            const wallSolid = () => buildMonogonSolid({ center: at(f, 0, 0), axis, radius: R, height: H });
            const offWall = (p: Vector3): number => {
                const d = p.clone().sub(at(f, 0, 0));
                return Math.abs(d.addScaledVector(axis, -d.dot(axis)).length() - R);
            };

            /** A window drawn on the wall, as the Line tool draws one. */
            const windowed = () => {
                const { mesh, wall } = wallSolid();
                const corners = [[0.3, 0.3], [0.45, 0.3], [0.45, 0.7], [0.3, 0.7]]
                    .map(([u, v]) => mesh.addVertex(surfaceAt(wall, u, v)));
                const before = new Set(mesh.faces.keys());
                for (let i = 0; i < 4; i++) {
                    for (const he of sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4])) {
                        retagEdgeAsSurfaceTrim(mesh, he, mesh.faces.get(wall.id)!);
                    }
                }
                const pane = [...mesh.faces.values()].find((face) => !before.has(face.id))!;
                tagWindowPanesAsHostPatch(mesh, mesh.faces.get(wall.id)!, [pane]);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                return { mesh, wall: mesh.faces.get(wall.id)!, pane, corners };
            };

            it("a window's sill (a uv-line trim) splits into two uv-lines on the wall", () => {
                const { mesh, wall, pane, corners } = windowed();
                const sill = edgePairs(mesh).find((p) =>
                    (p.vertex === corners[0] && p.twin!.vertex === corners[1])
                    || (p.vertex === corners[1] && p.twin!.vertex === corners[0]))!;
                expect(sill.curve.type).toBe('surface-trim');
                const m = mesh.splitEdge(sill, surfaceAt(wall, 0.375, 0.3));
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(pane.surface.kind).toBe('host-patch');
                const halves = edgePairs(mesh).filter((p) => p.vertex === m || p.twin!.vertex === m);
                expect(halves).toHaveLength(2);
                const uv = halves.map((p) => {
                    const trim = p.curve as SurfaceTrim;
                    expect(trim.type).toBe('surface-trim');
                    expect(trim.hostFaceId).toBe(wall.id);
                    expect(trim.uvCurve.type).toBe('uv-line');
                    const line = trim.uvCurve as UVLine;
                    return [line.start, line.end].map(([u, v]) => [u, v]).sort((x, y) => x[0] - y[0]);
                }).sort((x, y) => x[0][0] - y[0][0]);
                const near = (x: number[], y: number[]) => {
                    expect(x[0]).toBeCloseTo(y[0], 9);
                    expect(x[1]).toBeCloseTo(y[1], 9);
                };
                near(uv[0][0], [0.3, 0.3]);
                near(uv[0][1], [0.375, 0.3]);
                near(uv[1][0], [0.375, 0.3]);
                near(uv[1][1], [0.45, 0.3]);
                for (const h of halves) {
                    for (const p of tessellateHalfEdge(h, OWN_SIZE_DEVIATION, mesh)) expect(offWall(p)).toBeLessThan(1e-9 * f.scale);
                }
            });

            it("a window's jamb (a straight ruling) splits and the wall stays curved", () => {
                const { mesh, wall, corners } = windowed();
                const jamb = edgePairs(mesh).find((p) =>
                    (p.vertex === corners[1] && p.twin!.vertex === corners[2])
                    || (p.vertex === corners[2] && p.twin!.vertex === corners[1]))!;
                expect(jamb.curve.type).toBe('line');
                mesh.splitEdge(jamb, surfaceAt(wall, 0.45, 0.55));
                // The jamb is on the wall's hole, not on the outer loop its
                // rails are on: the wall keeps its surface.
                expect(wall.surface.kind).toBe('ruled');
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            });

            it('a uv-arc trim splits into two sub-arcs of its circle', () => {
                const { mesh, wall } = wallSolid();
                const uvArc: UVArc = { type: 'uv-arc', center: [0.6, 0.5], radius: 0.1, startAngle: 0.3, sweepAngle: 2 };
                const uvAt = (t: number): [number, number] => [
                    0.6 + 0.1 * Math.cos(0.3 + 2 * t), 0.5 + 0.1 * Math.sin(0.3 + 2 * t),
                ];
                const a = mesh.addVertex(surfaceAt(wall, ...uvAt(0)));
                const b = mesh.addVertex(surfaceAt(wall, ...uvAt(1)));
                const he = mesh.makeFaceEdge(a, b, true);
                const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: wall.id, uvCurve: uvArc };
                bindSurfaceTrimHost(trim, wall);
                he.curve = trim;
                he.twin!.curve = trim;
                // A free wire beside the solid: not one closed shell.
                expect(validateMesh(mesh)).toEqual([]);

                const m = mesh.splitEdge(he.twin!, surfaceAt(wall, ...uvAt(0.4)));
                expect(validateMesh(mesh)).toEqual([]);
                for (const p of edgePairs(mesh).filter((x) => x.vertex === m || x.twin!.vertex === m)) {
                    for (const q of tessellateHalfEdge(p, OWN_SIZE_DEVIATION, mesh)) expect(offWall(q)).toBeLessThan(1e-9 * f.scale);
                }
                const arcs = edgePairs(mesh).filter((p) => p.vertex === m || p.twin!.vertex === m)
                    .map((p) => (p.curve as SurfaceTrim).uvCurve as UVArc)
                    .sort((x, y) => x.startAngle - y.startAngle);
                expect(arcs).toHaveLength(2);
                for (const arc of arcs) {
                    expect(arc.type).toBe('uv-arc');
                    expect(arc.center).toEqual([0.6, 0.5]);
                    expect(arc.radius).toBe(0.1);
                }
                expect(arcs[0].startAngle).toBeCloseTo(0.3, 9);
                expect(arcs[0].sweepAngle).toBeCloseTo(0.8, 9);
                expect(arcs[1].startAngle).toBeCloseTo(1.1, 9);
                expect(arcs[1].sweepAngle).toBeCloseTo(1.2, 9);
            });

            // ADR-026 4c-X — a decal's ring is split as a sweep span (it was
            // refused before anything changed until then).
            it('a decal ring is split where it is asked, the vertex on the ring; findEdgeAtPoint offers it', () => {
                const { mesh, wall } = wallSolid();
                const { disc } = imprintDevelopedCircle(mesh, wall, [0.4, 0.5], 1.2 * f.scale);
                const ring = disc.outerLoop!;
                const rimPoint = tessellateHalfEdge(ring, OWN_SIZE_DEVIATION, mesh)[7];
                const found = mesh.findEdgeAtPoint(rimPoint, 1e-6 * f.scale);
                expect(found === ring || found === ring.twin).toBe(true);
                const m = mesh.splitEdge(ring, rimPoint);
                expect(m.position.distanceTo(rimPoint)).toBeLessThan(1e-9 * f.scale);
                expect(validateMesh(mesh)).toEqual([]);
                expect(mesh.getFaceHalfEdges(disc)).toHaveLength(2);
            });
        });
    }
});
