/**
 * A curved edge that is not an arc is not its chord.
 *
 * The kernel grew `if (arc) … else <straight>` forks, and a Bezier of any
 * kind or a surface trim fell into the straight branch at each of them:
 * split as if straight, cut where its chord is cut, found where its
 * chord is, sorted round a vertex by its chord, extruded and swept as a
 * line, fused with a neighbor whose chord lines up. One block per site;
 * every assertion here fails with that site's fix reverted.
 *
 * Fixtures run in the XY plane and in a rotated, off-origin frame.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from 'three';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { curveDirectionLeaving } from './FanGeometry';
import { pointIsOnEdgeInterior } from './MeshEdgeSplit';
import type { ArcCurve, SurfaceTrim } from './EdgeCurve';
import { SurfaceTrimUnresolved, isSurfaceTrim, unbindSurfaceTrimHost } from './EdgeCurve';
import { sampleHalfEdgeAtParameters, sampleHalfEdgeUniform, tessellateHalfEdge } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { extrudeFace } from './CurvedSurfaceBuilders';
import { sweepProfileAlongPath } from './Sweep';
import { MergeController } from '../controller/MergeController';
import { loadHostPatchImpl } from './HostPatchCore';
import {
    halfEdgeCurveLength,
    halfEdgeCurveMidpoint,
    type BezierKindCurve,
    type ParametricCurve,
} from './CurvedEdgeGeometry';
import { splitBezierKindAt, parametricCurveOf } from './CurvedEdgeOps';
import { surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { HOSTS, bump, imprint } from './DevelopedDiscBump.testutil';
import {
    BEZIER_KINDS,
    FRAMES,
    WALL_FRAMES,
    addBezierEdge,
    arch,
    archCurve,
    edges,
    offCurve,
    windowOnWall,
    type Arch,
    type BezierKind,
} from './CurvedEdgeChord.testutil';
import { splitEdgesByCutter } from './MeshEdgeSplit';

beforeAll(async () => {
    await loadHostPatchImpl();
});

// ─── Site 1: splitEdge ───────────────────────────────────────────────

describe('splitEdge splits the curve, for every curved kind', () => {
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            for (const dir of ['forward', 'twin'] as const) {
                it(`${kind}, split through the ${dir} half (${frame})`, () => {
                    const f = arch(kind, M);
                    const whole = halfEdgeCurveLength(f.he);
                    const at03 = f.at(0.3);
                    const m = f.mesh.splitEdge(dir === 'forward' ? f.he : f.he.twin!, at03.clone());

                    const all = edges(f.mesh);
                    expect(all).toHaveLength(2);
                    for (const e of all) expect(e.curve.type).toBe(kind);
                    // Each twin pair shares one curve object.
                    for (const e of all) expect(e.twin!.curve).toBe(e.curve);

                    // Both pieces lie ON the original curve, end to end.
                    const am = all.find((e) => [e.vertex, e.twin!.vertex].includes(f.a))!;
                    const mb = all.find((e) => [e.vertex, e.twin!.vertex].includes(f.b))!;
                    expect(am).not.toBe(mb);
                    for (const e of [am, mb]) {
                        const piece = parametricCurveOf(e.curve) as ParametricCurve;
                        for (let i = 0; i <= 20; i++) expect(offCurve(f.at, piece(i / 20))).toBeLessThan(1e-9);
                        expect([e.vertex, e.twin!.vertex]).toContain(m);
                    }
                    // …and between them they are all of it.
                    const pieceAM = parametricCurveOf(am.curve) as ParametricCurve;
                    const pieceMB = parametricCurveOf(mb.curve) as ParametricCurve;
                    expect(offCurve(pieceAM, f.at(0.1))).toBeLessThan(1e-9);
                    expect(offCurve(pieceMB, f.at(0.8))).toBeLessThan(1e-9);
                    expect(offCurve(pieceAM, f.at(0.8))).toBeGreaterThan(0.1);
                    expect(halfEdgeCurveLength(am) + halfEdgeCurveLength(mb)).toBeCloseTo(whole, 6);
                    // The pieces end exactly on the new vertex.
                    expect(offCurve(pieceAM, m.position)).toBeLessThan(1e-12);
                    expect(offCurve(pieceMB, m.position)).toBeLessThan(1e-12);
                    expect(validateMesh(f.mesh)).toEqual([]);
                });
            }
        }
    }

    it('the rational pieces are the same curve, not a re-fit (weights carried through de Casteljau)', () => {
        const curve = archCurve('rational-bezier-cubic', new Matrix4());
        const whole = parametricCurveOf(curve) as ParametricCurve;
        const [left, right] = splitBezierKindAt(curve, 0.37);
        const l = parametricCurveOf(left) as ParametricCurve;
        const r = parametricCurveOf(right) as ParametricCurve;
        for (let i = 0; i <= 10; i++) {
            const s = i / 10;
            // The split is NOT uniform in t for a rational curve, so compare as point sets.
            expect(offCurve(whole, l(s))).toBeLessThan(1e-12);
            expect(offCurve(whole, r(s))).toBeLessThan(1e-12);
        }
        expect(l(1).distanceTo(whole(0.37))).toBeLessThan(1e-12);
        expect(r(0).distanceTo(whole(0.37))).toBeLessThan(1e-12);
    });

    for (const [frame, make] of WALL_FRAMES) {
        it(`a surface trim is split on its wall (${frame})`, () => {
            const { wall, sill } = make();
            const before = validateMesh(wall.mesh);
            const pts = tessellateHalfEdge(sill, undefined, wall.mesh);
            const target = pts[Math.floor(pts.length / 3)].clone();
            const a = sill.twin!.vertex;
            const b = sill.vertex;
            const m = wall.mesh.splitEdge(sill, target);

            const halves = edges(wall.mesh).filter((e) => [e.vertex, e.twin!.vertex].includes(m));
            expect(halves).toHaveLength(2);
            for (const e of halves) {
                expect(e.curve.type).toBe('surface-trim');
                const poly = tessellateHalfEdge(e, undefined, wall.mesh);
                expect(poly.length).toBeGreaterThan(2);
                for (const p of poly) expect(wall.offSurface(p)).toBeLessThan(1e-9);
            }
            // Neither half reaches past the new vertex to the far corner.
            const am = halves.find((e) => [e.vertex, e.twin!.vertex].includes(a))!;
            const mb = halves.find((e) => [e.vertex, e.twin!.vertex].includes(b))!;
            const reach = (e: HalfEdge, far: Vertex) =>
                Math.min(...tessellateHalfEdge(e, undefined, wall.mesh).map((p) => p.distanceTo(far.position)));
            expect(reach(am, b)).toBeGreaterThan(0.5);
            expect(reach(mb, a)).toBeGreaterThan(0.5);
            expect(m.position.distanceTo(target)).toBe(0);
            // No violation the window did not already carry.
            expect(validateMesh(wall.mesh)).toEqual(before);
        });
    }

    it('a split Bezier rail does not leave its face with a stale rail pair', () => {
        // A developable-bezier face: two cubic rails, two straight rulings.
        const mesh = new HalfEdgeMesh();
        const a = archCurve('bezier-cubic', FRAMES[1][1]) as Extract<BezierKindCurve, { type: 'bezier-cubic' }>;
        const lift = new Vector3(0, 0, 1).transformDirection(FRAMES[1][1]);
        const b = { type: 'bezier-cubic' as const, controls: a.controls.map((c) => c.clone().add(lift)) as typeof a.controls };
        const railA = mesh.makeBezierEdge(mesh.addVertex(a.controls[0].clone()), mesh.addVertex(a.controls[3].clone()), a);
        // Rail B walks the other way round the loop.
        const railB = mesh.makeBezierEdge(mesh.addVertex(b.controls[3].clone()), mesh.addVertex(b.controls[0].clone()), b);
        const face = mesh.makeDevelopableBezierFace(railA, railB)!;
        expect(face.surface.kind).toBe('developable-bezier');
        expect(validateMesh(mesh)).toEqual([]);
        const at = parametricCurveOf(archCurve('bezier-cubic', FRAMES[1][1])) as ParametricCurve;
        mesh.splitEdge(railA, at(0.4));
        // Five edges cannot be two rails and two rulings: the face gives the
        // edge pair up and keeps its surface by value (a `trimmed-rail`, since
        // 2026-10-15; it used to go `planar`), and both rail pieces are still
        // the curve.
        expect(mesh.getFaceEdges(face)).toHaveLength(5);
        expect(face.surface.kind).toBe('trimmed-rail');
        if (face.surface.kind === 'trimmed-rail') expect(face.surface.sourceKind).toBe('developable-bezier');
        expect(mesh.getFaceEdges(face).filter((e) => e.curve.type === 'bezier-cubic')).toHaveLength(3);
        expect(validateMesh(mesh)).toEqual([]);
    });

    // ADR-026 4c-X — a developed-circle ring is split as a sweep span (it
    // was refused until then): the new vertex ON the ring, two arcs of it.
    it('a developed-circle ring is split on its curve, not its chord', () => {
        const { make, center, r } = HOSTS[0];
        const host = make();
        const { disc } = imprint(host, center, r);
        const ring = disc.outerLoop!;
        const onRing = tessellateHalfEdge(ring, undefined, host.mesh)[5];
        const m = host.mesh.splitEdge(ring, onRing);
        expect(m.position.distanceTo(onRing)).toBeLessThan(1e-9 * host.scale);
        expect(host.mesh.getFaceHalfEdges(disc)).toHaveLength(2);
        expect(validateMesh(host.mesh)).toEqual([]);
    });
});

// ─── Site 2: the on-edge tests that feed splitEdge ───────────────────

describe('a curved edge is found, cut and located on its curve, not on its chord', () => {
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            it(`findEdgeAtPoint: ${kind} (${frame})`, () => {
                const f = arch(kind, M);
                const found = f.mesh.findEdgeAtPoint(f.at(0.5), 0.01);
                expect(found === f.he || found === f.he.twin).toBe(true);
                // The middle of the chord is more than a unit from the curve.
                expect(f.mesh.findEdgeAtPoint(f.P(2, 0), 0.1)).toBeNull();
            });

            it(`pointIsOnEdgeInterior: ${kind} (${frame})`, () => {
                const f = arch(kind, M);
                expect(pointIsOnEdgeInterior(f.mesh, f.he, f.at(0.4))).toBe(true);
                expect(pointIsOnEdgeInterior(f.mesh, f.he, f.P(2, 0))).toBe(false);
                expect(pointIsOnEdgeInterior(f.mesh, f.he, f.a.position)).toBe(false);
            });

            it(`a line cutter cuts ${kind} where it crosses the curve (${frame})`, () => {
                const f = arch(kind, M);
                const hits = splitEdgesByCutter(f.mesh, { type: 'line', start: f.P(1.3, -1), end: f.P(1.3, 4) });
                expect(hits).toHaveLength(1);
                expect(hits[0].preExisting).toBe(false);
                const p = f.local(hits[0].vertex.position);
                expect(Math.abs(p.x - 1.3)).toBeLessThan(1e-9);
                expect(Math.abs(p.z)).toBeLessThan(1e-9);
                expect(p.y).toBeGreaterThan(0.5);
                expect(offCurve(f.at, hits[0].vertex.position)).toBeLessThan(1e-9);
                // The cutter's own parameter at the crossing.
                expect(hits[0].tCutter).toBeCloseTo((p.y + 1) / 5, 9);
                const all = edges(f.mesh);
                expect(all).toHaveLength(2);
                for (const e of all) expect(e.curve.type).toBe(kind);
                expect(validateMesh(f.mesh)).toEqual([]);
            });

            it(`a line cutter crossing ${kind} twice cuts it twice (${frame})`, () => {
                const f = arch(kind, M);
                const hits = splitEdgesByCutter(f.mesh, { type: 'line', start: f.P(-1, 1), end: f.P(5, 1) });
                expect(hits).toHaveLength(2);
                for (const h of hits) {
                    const p = f.local(h.vertex.position);
                    expect(Math.abs(p.y - 1)).toBeLessThan(1e-9);
                    expect(offCurve(f.at, h.vertex.position)).toBeLessThan(1e-9);
                }
                expect(f.local(hits[0].vertex.position).x).toBeLessThan(f.local(hits[1].vertex.position).x);
                const all = edges(f.mesh);
                expect(all).toHaveLength(3);
                for (const e of all) {
                    expect(e.curve.type).toBe(kind);
                    const piece = parametricCurveOf(e.curve) as ParametricCurve;
                    for (let i = 0; i <= 10; i++) expect(offCurve(f.at, piece(i / 10))).toBeLessThan(1e-9);
                }
            });

            it(`an arc cutter cuts ${kind} where it crosses the curve (${frame})`, () => {
                const f = arch(kind, M);
                // A quarter circle about the arch's start: the arch leaves it once.
                const center = f.P(0, 0);
                const normal = f.P(0, 0, 1).sub(f.P(0, 0, 0));
                const refAxis = f.P(1, 0).sub(f.P(0, 0));
                const cutter: ArcCurve = {
                    type: 'arc', center, normal, refAxis, radius: 2.5, startAngle: -0.2, sweepAngle: Math.PI / 2 + 0.2,
                };
                const hits = splitEdgesByCutter(f.mesh, { type: 'arc', arc: cutter });
                expect(hits).toHaveLength(1);
                const h = hits[0];
                expect(h.preExisting).toBe(false);
                expect(Math.abs(h.vertex.position.distanceTo(center) - 2.5)).toBeLessThan(1e-9);
                expect(offCurve(f.at, h.vertex.position)).toBeLessThan(1e-9);
                // The circle crosses the CHORD at (2.5, 0); the curve is well above it there.
                const p = f.local(h.vertex.position);
                expect(p.y).toBeGreaterThan(0.5);
                expect(h.tCutter).toBeCloseTo((Math.atan2(p.y, p.x) + 0.2) / (Math.PI / 2 + 0.2), 9);
                const all = edges(f.mesh);
                expect(all).toHaveLength(2);
                for (const e of all) expect(e.curve.type).toBe(kind);
            });

            it(`a cutter that crosses only the chord of ${kind} cuts nothing (${frame})`, () => {
                const f = arch(kind, M);
                const hits = splitEdgesByCutter(f.mesh, { type: 'line', start: f.P(2, -1), end: f.P(2, 0.5) });
                expect(hits).toHaveLength(0);
                expect(edges(f.mesh)).toHaveLength(1);
            });
        }

        for (const kind of BEZIER_KINDS) {
            it(`a line drawn from a point on ${kind} splits it on the curve (${frame})`, () => {
                // A lens: the arch and the straight line under it.
                const f = arch(kind, M);
                f.mesh.makeFaceEdge(f.a, f.b, false, true);
                expect(f.mesh.faces.size).toBe(1);
                const onCurve = f.at(0.3);
                f.mesh.makeFaceEdge(resolveDrawVertex(f.mesh, onCurve), resolveDrawVertex(f.mesh, f.P(2, 0)));
                expect(f.mesh.faces.size).toBe(2);
                const v = f.mesh.findVertexAt(onCurve);
                expect(v).not.toBeNull();
                // The arch is now two pieces of the same kind, on the curve.
                const curved = edges(f.mesh).filter((e) => e.curve.type !== 'line');
                expect(curved).toHaveLength(2);
                for (const e of curved) expect(e.curve.type).toBe(kind);
            });
        }
    }

    for (const [frame, make] of WALL_FRAMES) {
        it(`a surface trim is found on its wall, not on its chord (${frame})`, () => {
            const { wall, sill } = make();
            const pts = tessellateHalfEdge(sill, undefined, wall.mesh);
            const onWall = pts[Math.floor(pts.length / 2)];
            const chordMid = sill.twin!.vertex.position.clone().add(sill.vertex.position).multiplyScalar(0.5);
            // The sill bows more than half a unit off its chord.
            expect(onWall.distanceTo(chordMid)).toBeGreaterThan(0.5);
            const found = wall.mesh.findEdgeAtPoint(onWall, 0.01);
            expect(found === sill || found === sill.twin).toBe(true);
            expect(wall.mesh.findEdgeAtPoint(chordMid, 0.1)).toBeNull();
        });

        it(`a line down the wall cuts the sill where they meet (${frame})`, () => {
            const { wall, sill } = make();
            const live = wall.mesh.faces.get(wall.host.id)!;
            // A ruling through the middle of the window: it crosses the sill and the head.
            const top = surfaceAt(live, 0.25, 0.9);
            const bottom = surfaceAt(live, 0.25, 0.05);
            const chordMid = sill.twin!.vertex.position.clone().add(sill.vertex.position).multiplyScalar(0.5);
            const hits = splitEdgesByCutter(wall.mesh, { type: 'line', start: bottom, end: top });
            expect(hits).toHaveLength(2);
            for (const h of hits) {
                expect(h.preExisting).toBe(false);
                expect(wall.offSurface(h.vertex.position)).toBeLessThan(1e-9);
                expect(h.vertex.position.distanceTo(chordMid)).toBeGreaterThan(0.5);
            }
            expect(hits[0].vertex.position.distanceTo(surfaceAt(live, 0.25, 0.2))).toBeLessThan(1e-9);
            expect(hits[1].vertex.position.distanceTo(surfaceAt(live, 0.25, 0.55))).toBeLessThan(1e-9);
        });
    }
});

// ─── Site 3: the fan sort's outgoing direction ───────────────────────

describe('a curved edge leaves its vertex along its tangent, not its chord', () => {
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            it(`${kind} (${frame})`, () => {
                const f = arch(kind, M);
                const c = (f.he.curve as BezierKindCurve).controls;
                const n = c.length - 1;
                const out = curveDirectionLeaving(f.mesh, f.a.position, f.b.position, f.he.curve).normalize();
                const back = curveDirectionLeaving(f.mesh, f.b.position, f.a.position, f.he.curve).normalize();
                expect(out.distanceTo(c[1].clone().sub(c[0]).normalize())).toBeLessThan(1e-12);
                expect(back.distanceTo(c[n - 1].clone().sub(c[n]).normalize())).toBeLessThan(1e-12);
                // The chord is a different direction: the arch leaves at 63° to it.
                const chord = f.b.position.clone().sub(f.a.position).normalize();
                expect(out.dot(chord)).toBeLessThan(0.5);
            });
        }
    }

    for (const [frame, make] of WALL_FRAMES) {
        it(`a surface trim leaves along its wall (${frame})`, () => {
            const { wall, sill } = make();
            const from = sill.twin!.vertex.position;
            const to = sill.vertex.position;
            const out = curveDirectionLeaving(wall.mesh, from, to, sill.curve).normalize();
            const pts = tessellateHalfEdge(sill, undefined, wall.mesh);
            // A short step along the tangent stays on the wall; along the chord it leaves it.
            const step = 0.05;
            expect(wall.offSurface(from.clone().addScaledVector(out, step))).toBeLessThan(1e-3);
            const chord = to.clone().sub(from).normalize();
            expect(wall.offSurface(from.clone().addScaledVector(chord, step))).toBeGreaterThan(1e-2);
            expect(out.dot(pts[1].clone().sub(pts[0]).normalize())).toBeGreaterThan(0.99);
        });
    }
});

// ─── Site 4: makeFaceEdge over an existing curved edge ───────────────

describe('makeFaceEdge: a line between the ends of a curved edge is a new edge', () => {
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            it(`${kind} wire + allowDigon builds the lens (${frame})`, () => {
                const f = arch(kind, M);
                const line = f.mesh.makeFaceEdge(f.a, f.b, false, true);
                expect(line).not.toBe(f.he);
                expect(line.curve.type).toBe('line');
                expect(edges(f.mesh)).toHaveLength(2);
                expect(f.mesh.faces.size).toBe(1);
            });

            it(`${kind} wire without allowDigon is returned as it was (${frame})`, () => {
                const f = arch(kind, M);
                expect(f.mesh.makeFaceEdge(f.a, f.b)).toBe(f.he);
                expect(edges(f.mesh)).toHaveLength(1);
            });
        }
    }

    it('a surface trim stays "the edge already there": a line drawn on the wall becomes that trim', () => {
        const { wall, sill } = windowOnWall();
        const count = edges(wall.mesh).length;
        const again = wall.mesh.makeFaceEdge(sill.twin!.vertex, sill.vertex, false, true);
        expect(again).toBe(sill);
        expect(edges(wall.mesh)).toHaveLength(count);
    });
});

// ─── Site 5: extrudeFace ─────────────────────────────────────────────

/** A face bounded by the arch and two straight edges down to (2, −3). */
function archFace(kind: BezierKind, M: Matrix4): { f: Arch; face: Face } {
    const f = arch(kind, M);
    const c = f.mesh.addVertex(f.P(2, -3));
    f.mesh.makeFaceEdge(f.b, c);
    f.mesh.makeFaceEdge(c, f.a);
    const faces = [...f.mesh.faces.values()];
    if (faces.length !== 1) throw new Error(`fixture: expected one face, got ${faces.length}`);
    return { f, face: faces[0] };
}

describe('extrudeFace carries every Bezier kind to the top loop exactly', () => {
    // Corpus finding (NIST PMI CTC 01, FTC 06, STC 09): Offset (push) threw on
    // a face bounded by a rational cubic. The top loop is the base under an
    // affine map (a translation, or an even scale about the pivot), which
    // takes a Bezier of any kind to the Bezier on the mapped control points
    // with the same weights.
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            for (const scale of [1, 0.6]) {
                it(`${kind}, scale ${scale}: the top edge is the base curve moved (${frame})`, () => {
                    const { f, face } = archFace(kind, M);
                    const out: { topFace?: Face } = {};
                    const tops = extrudeFace(f.mesh, face, 1, out, scale);
                    // The face's normal is +z or −z of the frame; the cap says which.
                    const flip = Math.sign(f.local(tops[0].position).z);
                    expect(validateMesh(f.mesh)).toEqual([]);

                    const top = f.mesh.getFaceEdges(out.topFace!, 'outer').filter((e) => e.curve.type === kind);
                    expect(top).toHaveLength(1);
                    const curve = top[0].curve as BezierKindCurve;
                    const base = archCurve(kind, M);
                    expect(curve.controls).toHaveLength(base.controls.length);
                    if ('weights' in base) expect((curve as typeof base).weights).toEqual(base.weights);

                    // Every control point is the base's under one affine map:
                    // the same offset along the normal, the same scale in plane.
                    const up = (p: Vector3) => f.local(p).z * flip;
                    for (const cp of curve.controls) expect(up(cp)).toBeCloseTo(1, 9);
                    const d = (i: number, j: number, cs: readonly Vector3[]) => cs[i].distanceTo(cs[j]);
                    const last = base.controls.length - 1;
                    for (let i = 1; i <= last; i++) {
                        expect(d(0, i, curve.controls)).toBeCloseTo(scale * d(0, i, base.controls), 9);
                    }
                    // And the side wall between them is ruled on the two curves.
                    const wall = top[0].twin!.face!;
                    expect(wall.surface.kind).toBe('ruled');
                });
            }
        }
    }
});

// ─── Site 6: sweep ───────────────────────────────────────────────────

describe('sweepProfileAlongPath follows a cubic Bézier path edge, not its chord, and refuses a general one', () => {
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            it(`${kind} path (${frame})`, () => {
                const f = arch(kind, M);
                // A small square profile at the path's start, across its tangent.
                const q = [f.P(0, 0, -0.2), f.P(0.2, -0.1, -0.2), f.P(0.2, -0.1, 0.2), f.P(0, 0, 0.2)]
                    .map((p) => f.mesh.addVertex(p));
                for (let i = 0; i < 4; i++) f.mesh.makeFaceEdge(q[i], q[(i + 1) % 4]);
                const profile = [...f.mesh.faces.values()][0];
                expect(profile).toBeTruthy();
                if (kind.endsWith('general')) {
                    // A general-degree Bézier is not followed: refused, mesh untouched.
                    const before = JSON.stringify(f.mesh.toJSON());
                    expect(() => sweepProfileAlongPath(f.mesh, profile, [f.he], { frameMode: 'rotation-minimizing' }))
                        .toThrow(new RegExp(`'${kind}' path edge is not supported`));
                    expect(JSON.stringify(f.mesh.toJSON())).toBe(before);
                    return;
                }
                const [start, middle, end] = sampleHalfEdgeUniform(f.he, 3);
                // The curve's middle is well off its chord, so a sweep along the chord misses it.
                expect(middle.distanceTo(start.clone().add(end).multiplyScalar(0.5))).toBeGreaterThan(0.5);
                // No frame asked for: a fixed-up frame does not follow a path
                // off the ground plane, so the sweep carries a rotation-minimizing one.
                sweepProfileAlongPath(f.mesh, profile, [f.he]);
                expect(validateMesh(f.mesh)).toEqual([]);
                const nearest = Math.min(...[...f.mesh.vertices.values()].map((v) => v.position.distanceTo(middle)));
                expect(nearest).toBeLessThan(0.35);
            });
        }
    }
});

// ─── Site 11: collinear merge ────────────────────────────────────────

describe('mergeCollinearEdges fuses straight edges only', () => {
    for (const [frame, M] of FRAMES) {
        it(`two arcs of an S, chords in one line, are left alone (${frame})`, () => {
            const mesh = new HalfEdgeMesh();
            const P = (x: number, y: number) => new Vector3(x, y, 0).applyMatrix4(M);
            const dir = (x: number, y: number, z: number) => new Vector3(x, y, z).transformDirection(M);
            const [a, m, b] = [P(0, 0), P(2, 0), P(4, 0)].map((p) => mesh.addVertex(p));
            // Half-circles: (0,0)→(2,0) over the top, (2,0)→(4,0) underneath.
            mesh.makeArcEdge(a, m, {
                type: 'arc', center: P(1, 0), normal: dir(0, 0, 1), refAxis: dir(1, 0, 0),
                radius: 1, startAngle: Math.PI, sweepAngle: -Math.PI,
            }, true);
            mesh.makeArcEdge(m, b, {
                type: 'arc', center: P(3, 0), normal: dir(0, 0, 1), refAxis: dir(1, 0, 0),
                radius: 1, startAngle: Math.PI, sweepAngle: Math.PI,
            }, true);
            expect(edges(mesh)).toHaveLength(2);
            new MergeController(mesh).mergeCollinearEdges();
            expect(mesh.vertices.has(m.id)).toBe(true);
            expect(edges(mesh)).toHaveLength(2);
        });

        for (const kind of BEZIER_KINDS) {
            it(`two pieces of an S-shaped ${kind} are left alone (${frame})`, () => {
                // Two arches end to end, the second mirrored: chords (0,0)→(4,0)→(8,0).
                const f = arch(kind, M);
                const second = archCurve(kind, new Matrix4().multiplyMatrices(
                    M, new Matrix4().makeScale(1, -1, 1).setPosition(4, 0, 0),
                ));
                const c = f.mesh.addVertex(second.controls[second.controls.length - 1].clone());
                addBezierEdge(f.mesh, f.b, c, second);
                new MergeController(f.mesh).mergeCollinearEdges();
                expect(f.mesh.vertices.has(f.b.id)).toBe(true);
                expect(edges(f.mesh)).toHaveLength(2);
            });
        }

        it(`two straight edges in one line still merge (${frame})`, () => {
            const mesh = new HalfEdgeMesh();
            const P = (x: number) => new Vector3(x, 0, 0).applyMatrix4(M);
            const a = mesh.addVertex(P(0));
            const m = mesh.makeEdgeVertex(a, P(2)).vertex;
            mesh.makeEdgeVertex(m, P(4));
            new MergeController(mesh).mergeCollinearEdges();
            expect(mesh.vertices.has(m.id)).toBe(false);
            expect(edges(mesh)).toHaveLength(1);
        });
    }
});

// ─── Site 12: bounding box ───────────────────────────────────────────

describe('getBoundingBox contains a surface trim, not only its vertices', () => {
    for (const { make, center, r, d } of [HOSTS[0], HOSTS[3]]) {
        it(`a raised circle's rim is inside the box (${make().name})`, () => {
            const host = make();
            const { disc } = imprint(host, center, r);
            const { capEdge } = bump(host.mesh, disc, d);
            expect(isSurfaceTrim(capEdge.curve)).toBe(true);
            const rim = tessellateHalfEdge(capEdge, undefined, host.mesh);
            expect(rim.length).toBeGreaterThan(8);
            const box = host.mesh.getBoundingBox()!;
            const slack = 1e-9 * host.scale;
            let outside = 0;
            for (const p of rim) {
                if (p.x < box.min.x - slack || p.y < box.min.y - slack || p.z < box.min.z - slack
                    || p.x > box.max.x + slack || p.y > box.max.y + slack || p.z > box.max.z + slack) outside++;
            }
            expect(outside).toBe(0);
        });
    }
});

// ─── The mesh-free samplers ──────────────────────────────────────────

describe('the samplers that take no mesh read a bound trim on its wall', () => {
    for (const [frame, make] of WALL_FRAMES) {
        it(`tessellateHalfEdge, sampleHalfEdgeUniform and sampleHalfEdgeAtParameters (${frame})`, () => {
            const { wall, sill } = make();
            const chordMid = sill.twin!.vertex.position.clone().add(sill.vertex.position).multiplyScalar(0.5);
            for (const he of [sill, sill.twin!]) {
                const origin = he.twin!.vertex.position;
                const dest = he.vertex.position;
                const readings: Vector3[][] = [
                    tessellateHalfEdge(he),
                    sampleHalfEdgeUniform(he, 9),
                    sampleHalfEdgeAtParameters(he, [0, 0.25, 0.5, 0.75, 1]),
                ];
                for (const pts of readings) {
                    expect(pts.length).toBeGreaterThan(2);
                    expect(pts[0].distanceTo(origin)).toBe(0);
                    expect(pts[pts.length - 1].distanceTo(dest)).toBe(0);
                    for (const p of pts) expect(wall.offSurface(p)).toBeLessThan(1e-9);
                    // The middle sample is on the wall, more than half a unit from the chord's middle.
                    expect(pts[Math.floor(pts.length / 2)].distanceTo(chordMid)).toBeGreaterThan(0.5);
                }
                // With and without the mesh: the same points.
                expect(tessellateHalfEdge(he)).toEqual(tessellateHalfEdge(he, undefined, wall.mesh));
                expect(sampleHalfEdgeUniform(he, 9)).toEqual(sampleHalfEdgeUniform(he, 9, wall.mesh));
                // The quarter point is a quarter of the way from THIS half's origin.
                const q = sampleHalfEdgeAtParameters(he, [0.25])[0];
                expect(q.distanceTo(origin)).toBeLessThan(q.distanceTo(dest));
            }
        });

        it(`a trim with no host bound is never its chord: it throws (${frame})`, () => {
            const { sill } = make();
            unbindSurfaceTrimHost(sill.curve as SurfaceTrim);
            expect(() => tessellateHalfEdge(sill)).toThrow(SurfaceTrimUnresolved);
            expect(() => sampleHalfEdgeAtParameters(sill, [0.5])).toThrow(SurfaceTrimUnresolved);
            expect(() => sampleHalfEdgeUniform(sill, 5)).toThrow(SurfaceTrimUnresolved);
        });
    }
});

// ─── The shared readings ─────────────────────────────────────────────

describe('length and midpoint are read along the curve', () => {
    for (const [frame, M] of FRAMES) {
        for (const kind of BEZIER_KINDS) {
            it(`${kind} (${frame})`, () => {
                const f = arch(kind, M);
                // Reference: a 20 000-chord sum of the authored curve.
                let ref = 0;
                let prev = f.at(0);
                for (let i = 1; i <= 20000; i++) {
                    const p = f.at(i / 20000);
                    ref += p.distanceTo(prev);
                    prev = p;
                }
                expect(ref).toBeGreaterThan(4.5);
                expect(halfEdgeCurveLength(f.he) / ref).toBeCloseTo(1, 4);
                expect(halfEdgeCurveLength(f.he.twin!) / ref).toBeCloseTo(1, 4);
                // The arch is symmetric: half-way along it is its apex, far from the chord's middle.
                const mid = halfEdgeCurveMidpoint(f.he)!;
                expect(mid.distanceTo(f.at(0.5))).toBeLessThan(1e-6);
                expect(mid.distanceTo(f.P(2, 0))).toBeGreaterThan(1);
            });
        }
    }
});
