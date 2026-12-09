/**
 * `buildBrepShell`: a shell built from a B-rep's own topology table
 * (decision 2026-10-18, "Sew and trim"). Closed shells of flat and
 * NURBS faces come out closed, valid and outward; an open one comes out
 * with its boundary loop; a table that is not an oriented 2-manifold is
 * refused with the mesh untouched.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { selfLoopArcForward } from './EdgeTessellation';
import type { ArcCurve, EdgeCurve, RationalBezierCubic } from './EdgeCurve';
import type { FaceSurface } from './FaceSurface';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { decomposeNurbsToRationalBeziers } from '../math/NurbsMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

// The grid kinds' emitter (curved volumes, rule 27) is lazy.
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** A spec written vertex by vertex; an edge is named by its ends and, where two edges join the same ends, a key. */
class Table {
    vertices: Vector3[] = [];
    edges: { from: number; to: number; curve?: EdgeCurve; key?: string }[] = [];
    faces: { surface: FaceSurface; loops: BrepEdgeUse[][]; ruled?: boolean }[] = [];
    v(x: number, y: number, z: number): number { this.vertices.push(new Vector3(x, y, z)); return this.vertices.length - 1; }
    e(from: number, to: number, curve?: EdgeCurve, key?: string): number { this.edges.push({ from, to, curve, key }); return this.edges.length - 1; }
    /** A use running a → b (along the edge with `key`, when given). */
    u(a: number, b: number, key?: string): BrepEdgeUse {
        const i = this.edges.findIndex((x) => (key === undefined || x.key === key) && ((x.from === a && x.to === b) || (x.from === b && x.to === a)));
        if (i < 0) throw new Error(`no edge ${a}–${b}${key ? ` (${key})` : ''}`);
        return { edge: i, reversed: this.edges[i].from !== a };
    }
    /** A loop through the vertices in order (closing back to the first); `[v, key]` leaves v along the edge with that key. */
    loop(...vs: (number | [number, string])[]): BrepEdgeUse[] {
        const id = (x: number | [number, string]) => (typeof x === 'number' ? x : x[0]);
        return vs.map((x, i) => this.u(id(x), id(vs[(i + 1) % vs.length]), typeof x === 'number' ? undefined : x[1]));
    }
    face(surface: FaceSurface, ...loops: BrepEdgeUse[][]): void { this.faces.push({ surface, loops }); }
    spec(): BrepShellSpec { return { vertices: this.vertices, edges: this.edges, faces: this.faces }; }
}

const PLANAR: FaceSurface = { kind: 'planar' };
const nurbsFace = (surface: NurbsSurfaceBicubic): FaceSurface => ({ kind: 'nurbs-surface-bicubic', surface });

/** The rational Bézier pieces of row `j` (u-direction) or column `i` (v-direction) of a NURBS net. */
function sidePieces(s: NurbsSurfaceBicubic, dir: 'u' | 'v', at: number): RationalBezierCubic[] {
    const idx = dir === 'u' ? [...Array(s.countU).keys()].map((i) => i * s.countV + at) : [...Array(s.countV).keys()].map((j) => at * s.countV + j);
    return decomposeNurbsToRationalBeziers({
        degree: 3, controls: idx.map((k) => s.controls[k]), weights: idx.map((k) => s.weights[k]),
        knots: [...(dir === 'u' ? s.knotsU : s.knotsV)],
    }).map((c) => ({ type: 'rational-bezier-cubic', controls: c.controls, weights: c.weights }));
}

function expectValidClosed(mesh: HalfEdgeMesh): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
    const c = computeEulerPoincareCounts(mesh);
    expect(c.V - c.E + c.F - c.H).toBe(2);
    expect(c.G).toBe(0);
    expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
}

describe('buildBrepShell — a shell from a B-rep table', () => {
    it('a unit cube of six flat faces comes out closed, valid and outward', () => {
        const t = new Table();
        const p = [0, 1].flatMap((z) => [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => t.v(x, y, z)));
        for (let k = 0; k < 4; k++) { t.e(p[k], p[(k + 1) % 4]); t.e(p[4 + k], p[4 + ((k + 1) % 4)]); t.e(p[k], p[4 + k]); }
        t.face(PLANAR, t.loop(p[0], p[3], p[2], p[1]));
        t.face(PLANAR, t.loop(p[4], p[5], p[6], p[7]));
        for (let k = 0; k < 4; k++) t.face(PLANAR, t.loop(p[k], p[(k + 1) % 4], p[4 + ((k + 1) % 4)], p[4 + k]));
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, t.spec());
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        expect(r.closed).toBe(true);
        expect(mesh.faces.size).toBe(6);
        expectValidClosed(mesh);
        expect(computeSignedVolume(mesh)).toBeCloseTo(1, 9);
    });

    it('a box whose top is a NURBS face with an inner knot shares the top\'s Bézier edges with its four flat walls', () => {
        const L = 4, W = 3, H = 2;
        const knotsU = [0, 0, 0, 0, 0.5, 1, 1, 1, 1], knotsV = [0, 0, 0, 0, 1, 1, 1, 1];
        const greville = [0, 1 / 6, 0.5, 5 / 6, 1];
        const controls: Vector3[] = [];
        for (let i = 0; i < 5; i++) for (let j = 0; j < 4; j++) {
            const inner = i > 0 && i < 4 && j > 0 && j < 3;
            controls.push(new Vector3(L * greville[i], (W * j) / 3, H + (inner ? 0.6 + 0.1 * i : 0)));
        }
        const top: NurbsSurfaceBicubic = { degreeU: 3, degreeV: 3, countU: 5, countV: 4, controls, weights: controls.map(() => 1), knotsU, knotsV };
        const t = new Table();
        const T00 = t.v(0, 0, H), Ts = t.v(L / 2, 0, H), T10 = t.v(L, 0, H), T11 = t.v(L, W, H), Tn = t.v(L / 2, W, H), T01 = t.v(0, W, H);
        const B = [t.v(0, 0, 0), t.v(L, 0, 0), t.v(L, W, 0), t.v(0, W, 0)];
        const [s0, s1] = sidePieces(top, 'u', 0), [n0, n1] = sidePieces(top, 'u', 3), [east] = sidePieces(top, 'v', 4), [west] = sidePieces(top, 'v', 0);
        t.e(T00, Ts, s0); t.e(Ts, T10, s1); t.e(T10, T11, east); t.e(T01, Tn, n0); t.e(Tn, T11, n1); t.e(T00, T01, west);
        for (let k = 0; k < 4; k++) t.e(B[k], B[(k + 1) % 4]);
        t.e(B[0], T00); t.e(B[1], T10); t.e(B[2], T11); t.e(B[3], T01);
        t.face(nurbsFace(top), t.loop(T00, Ts, T10, T11, Tn, T01));
        t.face(PLANAR, t.loop(B[0], B[3], B[2], B[1]));
        t.face(PLANAR, t.loop(B[0], B[1], T10, Ts, T00));
        t.face(PLANAR, t.loop(B[1], B[2], T11, T10));
        t.face(PLANAR, t.loop(B[2], B[3], T01, Tn, T11));
        t.face(PLANAR, t.loop(B[3], B[0], T00, T01));
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, t.spec());
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        expect(r.closed).toBe(true);
        expectValidClosed(mesh);
        // The top is one face, its six Bézier edges each shared with a wall.
        const nurbs = [...mesh.faces.values()].filter((f) => f.surface.kind === 'nurbs-surface-bicubic');
        expect(nurbs).toHaveLength(1);
        const loop = mesh.getFaceHalfEdges(nurbs[0], 'outer');
        expect(loop).toHaveLength(6);
        for (const h of loop) {
            expect(h.curve.type).toBe('rational-bezier-cubic');
            expect(h.twin!.face?.surface.kind).toBe('planar');
            expect(h.twin!.curve).toBe(h.curve);
        }
        // More than the flat box below the top's lowest point.
        expect(computeSignedVolume(mesh)).toBeGreaterThan(L * W * H);
    });

    it('a cylinder as two NURBS half-bands and two flat caps: closed, the seams shared, the rims curved on both sides', () => {
        const h = 2, k = 4 / 3;
        const halfA = [new Vector3(1, 0, 0), new Vector3(1, k, 0), new Vector3(-1, k, 0), new Vector3(-1, 0, 0)];
        const halfB = halfA.map((p) => new Vector3(-p.x, -p.y, 0));
        const band = (profile: Vector3[]): NurbsSurfaceBicubic => {
            const controls: Vector3[] = [];
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(profile[i].clone().setZ((h * j) / 3));
            return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: controls.map(() => 1), knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
        };
        const A = band(halfA), Bs = band(halfB);
        const t = new Table();
        const b0 = t.v(1, 0, 0), b1 = t.v(-1, 0, 0), t0 = t.v(1, 0, h), t1 = t.v(-1, 0, h);
        t.e(b0, b1, sidePieces(A, 'u', 0)[0], 'A'); t.e(b1, b0, sidePieces(Bs, 'u', 0)[0], 'B');
        t.e(t0, t1, sidePieces(A, 'u', 3)[0], 'A'); t.e(t1, t0, sidePieces(Bs, 'u', 3)[0], 'B');
        t.e(b0, t0); t.e(b1, t1);
        t.face(nurbsFace(A), t.loop([b0, 'A'], b1, [t1, 'A'], t0));
        t.face(nurbsFace(Bs), t.loop([b1, 'B'], b0, [t0, 'B'], t1));
        t.face(PLANAR, t.loop([b0, 'B'], [b1, 'A']));
        t.face(PLANAR, t.loop([t0, 'A'], [t1, 'B']));
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, t.spec());
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        expect(r.closed).toBe(true);
        expect(mesh.faces.size).toBe(4);
        expect(mesh.halfEdges.size).toBe(12);
        expectValidClosed(mesh);
        // About the volume of the unit cylinder of height 2 (the profile is a cubic, not a circle).
        expect(computeSignedVolume(mesh)).toBeGreaterThan(5.5);
        expect(computeSignedVolume(mesh)).toBeLessThan(7);
    });

    it('a flat cap closed by two Bézier half-rims (two corners, no arc) pushes out along its plane', () => {
        // An imported flat face bounded by B-spline curves: its two corners name no plane, its curves' controls do.
        const h = 2, k = 4 / 3;
        const halfA = [new Vector3(1, 0, 0), new Vector3(1, k, 0), new Vector3(-1, k, 0), new Vector3(-1, 0, 0)];
        const halfB = halfA.map((p) => new Vector3(-p.x, -p.y, 0));
        const band = (profile: Vector3[]): NurbsSurfaceBicubic => {
            const controls: Vector3[] = [];
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(profile[i].clone().setZ((h * j) / 3));
            return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: controls.map(() => 1), knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
        };
        const A = band(halfA), Bs = band(halfB);
        const t = new Table();
        const b0 = t.v(1, 0, 0), b1 = t.v(-1, 0, 0), t0 = t.v(1, 0, h), t1 = t.v(-1, 0, h);
        t.e(b0, b1, sidePieces(A, 'u', 0)[0], 'A'); t.e(b1, b0, sidePieces(Bs, 'u', 0)[0], 'B');
        t.e(t0, t1, sidePieces(A, 'u', 3)[0], 'A'); t.e(t1, t0, sidePieces(Bs, 'u', 3)[0], 'B');
        t.e(b0, t0); t.e(b1, t1);
        t.face(nurbsFace(A), t.loop([b0, 'A'], b1, [t1, 'A'], t0));
        t.face(nurbsFace(Bs), t.loop([b1, 'B'], b0, [t0, 'B'], t1));
        t.face(PLANAR, t.loop([b0, 'B'], [b1, 'A']));
        t.face(PLANAR, t.loop([t0, 'A'], [t1, 'B']));
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, t.spec());
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        const top = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar' && mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === h))!;
        const before = computeSignedVolume(mesh);
        mesh.extrudeFace(top, 0.5, {});
        const zs = [...mesh.vertices.values()].map((v) => v.position.z);
        expect(Math.max(...zs)).toBeCloseTo(h + 0.5, 12);
        expect(computeSignedVolume(mesh)).toBeGreaterThan(before);
    });

    it('two NURBS patches sharing an edge: one open sheet, its boundary one loop', () => {
        const patch = (x0: number): NurbsSurfaceBicubic => {
            const controls: Vector3[] = [];
            for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) controls.push(new Vector3(x0 + i / 3, j / 3, (i % 3 && j % 3) ? 0.3 : 0));
            return { degreeU: 3, degreeV: 3, countU: 4, countV: 4, controls, weights: controls.map(() => 1), knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0, 0, 0, 0, 1, 1, 1, 1] };
        };
        const P = patch(0), Q = patch(1);
        const t = new Table();
        const a = t.v(0, 0, 0), b = t.v(1, 0, 0), c = t.v(2, 0, 0), d = t.v(2, 1, 0), e = t.v(1, 1, 0), f = t.v(0, 1, 0);
        t.e(a, b, sidePieces(P, 'u', 0)[0]); t.e(b, e, sidePieces(P, 'v', 3)[0]); t.e(f, e, sidePieces(P, 'u', 3)[0]); t.e(a, f, sidePieces(P, 'v', 0)[0]);
        t.e(b, c, sidePieces(Q, 'u', 0)[0]); t.e(c, d, sidePieces(Q, 'v', 3)[0]); t.e(e, d, sidePieces(Q, 'u', 3)[0]);
        t.face(nurbsFace(P), t.loop(a, b, e, f));
        t.face(nurbsFace(Q), t.loop(b, c, d, e));
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, t.spec());
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        expect(r.closed).toBe(false);
        expect(validateMesh(mesh, '+1', { expectClosed: false, checkLoopMembership: true })).toEqual([]);
        // The shared edge has a face on both sides; the six others one.
        const bothSides = [...mesh.halfEdges.values()].filter((x) => x.face && x.twin!.face).length / 2;
        expect(bothSides).toBe(1);
        const outside = [...mesh.halfEdges.values()].filter((x) => !x.face);
        expect(outside).toHaveLength(6);
        let x = outside[0], n = 0;
        do { x = x.next!; n++; } while (x !== outside[0] && n < 10);
        expect(n).toBe(6);
    });

    // ADR-131 D4: a cylinder as a STEP file states it, its wall one ruled face.
    const circle = (z: number, r = 1): ArcCurve => ({
        type: 'arc', center: new Vector3(0, 0, z), normal: new Vector3(0, 0, 1), refAxis: new Vector3(1, 0, 0), radius: r, startAngle: 0, sweepAngle: 2 * Math.PI,
    });
    /** Two whole circles on one vertex each, a seam between them, two caps of one edge and a wall asked to be ruled. */
    function cylinderTable(): BrepShellSpec {
        const vertices = [new Vector3(1, 0, 0), new Vector3(1, 0, 2)];
        const edges = [{ from: 0, to: 0, curve: circle(0) }, { from: 1, to: 1, curve: circle(2) }, { from: 0, to: 1 }];
        const run = (edge: number, reversed: boolean): BrepEdgeUse => ({ edge, reversed });
        return {
            vertices, edges,
            faces: [
                // The bottom faces down: its circle clockwise seen from above; the top counter-clockwise.
                { surface: PLANAR, loops: [[run(0, true)]] },
                { surface: PLANAR, loops: [[run(1, false)]] },
                // The wall: bottom circle, up the seam, the top circle back, down the seam.
                { surface: PLANAR, ruled: true, loops: [[run(0, false), run(2, false), run(1, true), run(2, true)]] },
            ],
        };
    }

    it('a cylinder as a STEP file states it: whole circles on one vertex each, caps of one edge, the wall ruled on the circles', () => {
        const mesh = new HalfEdgeMesh();
        const r = buildBrepShell(mesh, cylinderTable());
        if (isBrepShellRefusal(r)) throw new Error(r.detail);
        expect(r.closed).toBe(true);
        expectValidClosed(mesh);
        const wall = r.faces[2];
        expect(wall.surface.kind).toBe('ruled');
        if (wall.surface.kind !== 'ruled') return;
        expect([wall.surface.railA.curve.type, wall.surface.railB.curve.type]).toEqual(['arc', 'arc']);
        expect(r.faces[0].surface.kind).toBe('planar');
    });

    // ABC 00064576: a cylindrical void, its caps and wall facing into the hole. A whole circle's walk is read off
    // its faces, a reading that takes them for a solid's; the table's walk is kept, so the void is not turned outward.
    it('a cylinder turned inside out (a void) keeps the walks its table states: its volume is negative', () => {
        const volumeOf = (spec: BrepShellSpec, sign: '+1' | '-1') => {
            const mesh = new HalfEdgeMesh();
            const r = buildBrepShell(mesh, spec);
            if (isBrepShellRefusal(r)) throw new Error(r.detail);
            expect(validateMesh(mesh, sign, { expectClosed: true, checkLoopMembership: true })).toEqual([]);
            // Curve sense: each whole circle stores the walk the table settled.
            const rims = [...mesh.halfEdges.values()].filter((h) => h.twin!.vertex === h.vertex);
            expect(rims).toHaveLength(4);
            for (const h of rims) expect([h.curveForward, h.twin!.curveForward]).toEqual([selfLoopArcForward(h), !selfLoopArcForward(h)]);
            return computeSignedVolume(mesh);
        };
        const solid = cylinderTable();
        const reversed = (l: readonly BrepEdgeUse[]) => [...l].reverse().map((u) => ({ ...u, reversed: !u.reversed }));
        const hollow: BrepShellSpec = { ...solid, faces: solid.faces.map((f) => ({ ...f, loops: f.loops.map(reversed) })) };
        expect(volumeOf(solid, '+1')).toBeCloseTo(2 * Math.PI, 2);
        expect(volumeOf(hollow, '-1')).toBeCloseTo(-2 * Math.PI, 2);
    });

    describe('refusals leave the mesh untouched', () => {
        const square = (t: Table, z = 0) => [t.v(0, 0, z), t.v(1, 0, z), t.v(1, 1, z), t.v(0, 1, z)];
        const refused = (spec: BrepShellSpec) => {
            const mesh = new HalfEdgeMesh();
            const r = buildBrepShell(mesh, spec);
            expect(mesh.vertices.size + mesh.halfEdges.size + mesh.faces.size).toBe(0);
            if (!isBrepShellRefusal(r)) throw new Error('built');
            return r.reason;
        };

        it('two faces running an edge the same way', () => {
            const t = new Table();
            const [a, b, c, d] = square(t);
            const e = t.v(0.5, -1, 0);
            t.e(a, b); t.e(b, c); t.e(c, d); t.e(d, a); t.e(b, e); t.e(e, a);
            t.face(PLANAR, t.loop(a, b, c, d));
            t.face(PLANAR, t.loop(a, b, e));
            expect(refused(t.spec())).toBe('half-edge-used-twice');
        });

        it('a loop that does not run end to end', () => {
            const t = new Table();
            const [a, b, c, d] = square(t);
            t.e(a, b); t.e(b, c); t.e(c, d); t.e(d, a);
            t.face(PLANAR, [t.u(a, b), t.u(c, d), t.u(b, c), t.u(d, a)]);
            expect(refused(t.spec())).toBe('loop-not-closed');
        });

        it('two triangles meeting only at a corner (a pinch)', () => {
            const t = new Table();
            const o = t.v(0, 0, 0), a = t.v(1, 0, 0), b = t.v(1, 1, 0), c = t.v(-1, 0, 0), d = t.v(-1, -1, 0);
            t.e(o, a); t.e(a, b); t.e(b, o); t.e(o, c); t.e(c, d); t.e(d, o);
            t.face(PLANAR, t.loop(o, a, b));
            t.face(PLANAR, t.loop(o, c, d));
            expect(refused(t.spec())).toBe('pinched-opening');
        });

        it('an edge no face uses, and an edge from a vertex to itself', () => {
            const t = new Table();
            const [a, b, c, d] = square(t);
            t.e(a, b); t.e(b, c); t.e(c, d); t.e(d, a); t.e(a, c);
            t.face(PLANAR, t.loop(a, b, c, d));
            expect(refused(t.spec())).toBe('unused-edge');
            expect(refused({ vertices: t.vertices, edges: [{ from: a, to: a }], faces: [] })).toBe('degenerate-edge');
            // A whole circle may (above); an arc short of one may not.
            expect(refused({ vertices: t.vertices, edges: [{ from: a, to: a, curve: { ...circle(0), sweepAngle: Math.PI } }], faces: [] })).toBe('degenerate-edge');
        });

        it('a face asked to be ruled whose loop is not two rails and two straight edges', () => {
            const t = new Table();
            const [a, b, c, d] = square(t);
            t.e(a, b); t.e(b, c); t.e(c, d); t.e(d, a);
            t.faces.push({ surface: PLANAR, loops: [t.loop(a, b, c, d)], ruled: true });
            expect(refused(t.spec())).toBe('not-a-ruled-quad');
        });

        it('a closed shell whose faces meet at a vertex in two fans', () => {
            // Two tetrahedra sharing one apex: every edge has two faces, the apex two fans.
            const t = new Table();
            const apex = t.v(0, 0, 0);
            const tet = (s: number) => {
                const p = [t.v(s, 0, 0), t.v(s, s, 0), t.v(s, 0, s)];
                for (const q of p) t.e(apex, q);
                t.e(p[0], p[1]); t.e(p[1], p[2]); t.e(p[2], p[0]);
                t.face(PLANAR, t.loop(apex, p[1], p[0]));
                t.face(PLANAR, t.loop(apex, p[2], p[1]));
                t.face(PLANAR, t.loop(apex, p[0], p[2]));
                t.face(PLANAR, t.loop(p[0], p[1], p[2]));
            };
            tet(1); tet(-1);
            expect(refused(t.spec())).toBe('pinched-vertex');
        });
    });
});
