/**
 * ADR-026 4c-X — a circle drawn on a curved wall runs on over a straight
 * edge onto the wall next to it when both unroll, whether or not the two
 * walls are one surface (`CircleOntoNeighborWall.ts`): two cylinders of
 * different radii meeting at a crease (a lens-shaped prism), and the two
 * halves of an oblique cylinder (torsal walls).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Euler, Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import type { ArcCurve } from './EdgeCurve';
import type { HalfEdge } from './HalfEdgeMesh';
import { rewriteEdgeCurve } from './EdgeCurveCopy';
import { computeEulerPoincareCounts, validateMesh } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { imprintCircleOnWall } from './DevelopedCircleCrossing';
import { developSurfaceTrimHost } from './DevelopedArcTrim';
import { developPoint } from '../math/RuledDevelopment';
import { polishOntoHost } from './DevelopedArcSplit';
import { railHostOf } from './RailHostView';
import { arcFromThreePoints } from '../math/ArcMath';
import { closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { isEffectivelyPlanar } from './RuledSurface';
import { placeMeshForCompose } from '../scene/PlaceMesh';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { digonBand, openEdges, quantKey, tJunctions } from '../bsp/TessellationGateway.hostPatch.testutil';
import { loadKernel } from '../kernelLoad';
import './CurvedSurfaceBuilders';

const STRICT = { checkLoopMembership: true, checkFaceLiveness: true } as const;

interface Frame { name: string; k: number; m: Matrix4 }
const frame = (name: string, k: number, e: Euler, t: Vector3): Frame =>
    ({ name, k, m: new Matrix4().compose(t, new Quaternion().setFromEuler(e), new Vector3(k, k, k)) });
const FRAMES: Frame[] = [
    frame('axis-aligned', 1, new Euler(), new Vector3()),
    frame('rotated, off-origin', 1, new Euler(0.7, -0.4, 1.1), new Vector3(137.5, -62.25, 41.125)),
    frame('building scale, rotated, off-origin', 40, new Euler(-0.3, 0.9, 2.2), new Vector3(-820, 1400, 260)),
];

interface Fixture { mesh: HalfEdgeMesh; walls: [Face, Face]; scale: number }

/** The two curved walls of a two-walled prism, the +y one first. */
function wallsOf(mesh: HalfEdgeMesh): [Face, Face] {
    const ws = [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f));
    if (ws.length !== 2) throw new Error(`expected two curved walls, got ${ws.length}`);
    return ws as [Face, Face];
}

/** A prism over a lens: an arc of radius 5 over one of radius 3, meeting at x = ±2 (a crease). */
function lensPrism(H = 6): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const p = (x: number, y: number) => new Vector3(x, y, H);
    const a = 2;
    const h1 = 5 - Math.sqrt(25 - a * a), h2 = 3 - Math.sqrt(9 - a * a);
    const v1 = mesh.addVertex(p(a, 0)), v2 = mesh.addVertex(p(-a, 0));
    mesh.makeArcEdge(v1, v2, arcFromThreePoints(p(a, 0), p(0, h1), p(-a, 0)));
    mesh.makeArcEdge(v1, v2, arcFromThreePoints(p(-a, 0), p(0, -h2), p(a, 0)), false, true);
    const disk = [...mesh.faces.values()][0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    return mesh;
}

/** A digon cylinder whose top is moved sideways: two oblique (torsal) half walls. */
function obliqueDigon(): HalfEdgeMesh {
    const { mesh } = digonBand(5, 8);
    const shift = new Vector3(1.5, 0.5, 0);
    const curves = new Map<ArcCurve, HalfEdge>();
    for (const h of mesh.halfEdges.values()) if (h.curve.type === 'arc' && Math.abs(h.curve.center.z - 8) < 1e-9 && !curves.has(h.curve)) curves.set(h.curve, h);
    for (const h of curves.values()) rewriteEdgeCurve<ArcCurve>(h, (c) => { c.center.add(shift); });
    for (const v of mesh.vertices.values()) if (Math.abs(v.position.z - 8) < 1e-9) v.position.add(shift);
    return mesh;
}

function place(mesh: HalfEdgeMesh, f: Frame, scale: number): Fixture {
    const m = placeMeshForCompose(mesh, f.m);
    return { mesh: m, walls: wallsOf(m), scale: scale * f.k };
}

function soupArea(mesh: HalfEdgeMesh, ids: ReadonlySet<string>): number {
    let sum = 0;
    for (const p of tessellateMeshForBsp(mesh, 'A')) {
        if (!ids.has(p.sourceFace?.faceId ?? '')) continue;
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

function expectWatertight(mesh: HalfEdgeMesh, scale: number): void {
    expect(validateMesh(mesh, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
    const polys = tessellateMeshForBsp(mesh, 'A');
    expect(openEdges(polys, quantKey(scale))).toBe(0);
    expect(tJunctions(polys, 1e-9 * scale)).toBe(0);
    const m = new HalfEdgeMesh();
    m.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
    expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
}

/** A center near one end ruling of a wall, so the circle runs over it. */
function nearEnd(_wall: Face): [number, number] {
    return [0.93, 0.5];
}

beforeAll(async () => { await loadDevelopedArcEvaluator(); await loadKernel(); });

const FIXTURES = [
    { name: 'a lens prism (two cylinders at a crease)', make: () => lensPrism(), scale: 6, r: 1.2 },
    { name: 'an oblique digon cylinder (torsal halves)', make: () => obliqueDigon(), scale: 8, r: 1.5 },
];

describe('ADR-026 4c-X — a circle runs on over a straight edge onto the next wall', () => {
    for (const fx of FIXTURES) {
        for (const f of FRAMES) {
            it(`${fx.name} (${f.name}): a piece on each wall, the crossings at distance r, the disc whole`, () => {
                const w = place(fx.make(), f, fx.scale);
                const [A, B] = w.walls;
                const r = fx.r * f.k;
                const before = computeEulerPoincareCounts(w.mesh);
                const vBefore = new Set(w.mesh.vertices.keys());
                const c = nearEnd(A);
                const hostA = railHostOf(A)!;
                const hd = developSurfaceTrimHost(hostA);
                if (!hd.ok) throw new Error('wall A does not unroll');
                const res = imprintCircleOnWall(w.mesh, A, c, r);
                expectWatertight(w.mesh, w.scale);
                expect(res.inside).toHaveLength(2);
                // One piece on each wall: the second lies off the first wall's surface.
                const offA = res.inside.map((p) => w.mesh.getFaceHalfEdges(p, 'outer').some((h) => {
                    if (h.curve.type !== 'surface-trim') return false;
                    const q = sampleHalfEdgeAtParameters(h, [0.5])[0];
                    const uv = polishOntoHost(hd.surfaceAt, railHostOf(w.mesh.faces.get(A.id))!, q);
                    return !uv || uv.gap > 1e-6 * w.scale || uv.u < -1e-6 || uv.u > 1 + 1e-6;
                }));
                expect(offA.filter(Boolean)).toHaveLength(1);
                void B;
                const after = computeEulerPoincareCounts(w.mesh);
                // Two crossings on the shared edge, the ring in two pieces.
                expect([after.V - before.V, after.E - before.E, after.F - before.F]).toEqual([2, 4, 2]);
                // The crossings, on the edge both walls share, are at
                // distance r from the center in the first wall's own
                // development.
                const cD = developPoint(hd.development, c[0], c[1]);
                const fresh = [...w.mesh.vertices.values()].filter((v) => !vBefore.has(v.id));
                expect(fresh).toHaveLength(2);
                const hostAfter = railHostOf(w.mesh.faces.get(A.id))!;
                for (const v of fresh) {
                    const uv = polishOntoHost(hd.surfaceAt, hostAfter, v.position)!;
                    expect(uv.gap).toBeLessThan(1e-9 * w.scale);
                    const d = developPoint(hd.development, uv.u, uv.v);
                    expect(Math.abs(Math.hypot(d.x - cD.x, d.y - cD.y) - r) / r).toBeLessThan(1e-7);
                }
                // The two pieces make the whole disc (paper unrolls without stretching).
                const area = soupArea(w.mesh, new Set(res.inside.map((p) => p.id)));
                expect(Math.abs(area / (Math.PI * r * r) - 1)).toBeLessThan(0.01);
            });
        }
    }

    it('on the lens prism the piece on the second wall is the circle unrolled across the crease', () => {
        const w = place(lensPrism(), FRAMES[0], 6);
        const [A] = w.walls;
        const r = 1.2;
        const c = nearEnd(A);
        const hostA = railHostOf(A)!;
        const hd = developSurfaceTrimHost(hostA);
        if (!hd.ok) throw new Error('wall A does not unroll');
        const c3 = hd.surfaceAt(c[0], c[1]);
        const res = imprintCircleOnWall(w.mesh, A, c, r);
        // Arc length round each wall's circle to the crease nearer the
        // center, then up.
        const crease = new Vector3(Math.sign(c3.x) * 2, 0, 0);
        const unrolled = (p: Vector3, R: number, o: Vector3) => {
            const ang = (q: Vector3) => Math.atan2(q.y - o.y, q.x - o.x);
            let d = ang(p) - ang(crease);
            while (d > Math.PI) d -= 2 * Math.PI;
            while (d <= -Math.PI) d += 2 * Math.PI;
            return Math.abs(d) * R;
        };
        const oA = c3.y > 0 ? new Vector3(0, -Math.sqrt(21), 0) : new Vector3(0, Math.sqrt(5), 0);
        const oB = c3.y > 0 ? new Vector3(0, Math.sqrt(5), 0) : new Vector3(0, -Math.sqrt(21), 0);
        const RA = c3.y > 0 ? 5 : 3, RB = c3.y > 0 ? 3 : 5;
        const sc = unrolled(c3, RA, oA);
        let n = 0;
        for (const piece of res.inside) {
            for (const h of w.mesh.getFaceHalfEdges(piece, 'outer')) {
                if (h.curve.type !== 'surface-trim') continue; // (the stretch of the crease between the crossings)
                for (let i = 1; i < 8; i++) {
                    const p = samplePoint(w.mesh, h, i / 8);
                    if (Math.abs(Math.hypot(p.x - oB.x, p.y - oB.y) - RB) > 1e-6) continue; // on the second wall only
                    const dist = Math.hypot(sc + unrolled(p, RB, oB), p.z - c3.z);
                    expect(Math.abs(dist - r) / r).toBeLessThan(1e-6);
                    n++;
                }
            }
        }
        expect(n).toBeGreaterThan(0);
    });
});

/** A prism over a half disk: a half cylinder of radius 3 and a flat side in y = 0, meeting at right-angle creases. */
function halfDiskPrism(H = 6): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const p = (x: number, y: number) => new Vector3(x, y, H);
    const v1 = mesh.addVertex(p(3, 0)), v2 = mesh.addVertex(p(-3, 0));
    mesh.makeFaceEdge(v1, v2);
    mesh.makeArcEdge(v1, v2, arcFromThreePoints(p(-3, 0), p(0, 3), p(3, 0)), false, true);
    const disk = [...mesh.faces.values()][0];
    const bot = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -H);
    closeBottomFromNullFaceLoop(mesh, bot);
    return mesh;
}

describe('ADR-026 4c-X — a circle runs on over a straight edge onto a flat face', () => {
    for (const f of FRAMES) {
        it(`a half-disk prism (${f.name}): an arc on the flat side, of the circle unrolled across the crease`, () => {
            const m = placeMeshForCompose(halfDiskPrism(), f.m);
            const scale = 6 * f.k;
            const A = [...m.faces.values()].find((x) => x.surface.kind === 'ruled' && !isEffectivelyPlanar(m, x))!;
            const r = 1 * f.k;
            const c: [number, number] = [0.95, 0.5];
            const hostA = railHostOf(A)!;
            const hd = developSurfaceTrimHost(hostA);
            if (!hd.ok) throw new Error('wall A does not unroll');
            const c3 = hd.surfaceAt(c[0], c[1]);
            const before = computeEulerPoincareCounts(m);
            const res = imprintCircleOnWall(m, A, c, r);
            expectWatertight(m, scale);
            expect(res.inside).toHaveLength(2);
            const after = computeEulerPoincareCounts(m);
            expect([after.V - before.V, after.E - before.E, after.F - before.F]).toEqual([2, 4, 2]);
            // In the local frame: the crease nearer the center is x = ±3,
            // and the circle unrolled across it has its center that far
            // past the crease, in the flat side's plane, at the center's height.
            const inv = new Matrix4().copy(f.m).invert();
            const local = (p: Vector3) => p.clone().applyMatrix4(inv);
            const cl = local(c3);
            const side = Math.sign(cl.x);
            const s = 3 * Math.atan2(cl.y, Math.abs(cl.x));
            const want = new Vector3(side * (3 + s), 0, cl.z);
            const arcs = [...m.halfEdges.values()].filter((h) => h.curve.type === 'arc' && h.face && h.face.surface.kind === 'planar'
                && Math.abs(local(h.vertex.position).y) < 1e-9 && Math.abs(local((h.curve as ArcCurve).center).y) < 1e-9 && (h.curve as ArcCurve).radius < 2 * r);
            expect(arcs.length).toBeGreaterThan(0);
            for (const h of arcs) {
                const a = h.curve as ArcCurve;
                expect(local(a.center).distanceTo(want)).toBeLessThan(1e-7);
                expect(Math.abs(a.radius - r) / r).toBeLessThan(1e-9);
            }
            const area = soupArea(m, new Set(res.inside.map((p) => p.id)));
            expect(Math.abs(area / (Math.PI * r * r) - 1)).toBeLessThan(0.01);
        });
    }

    it('an arc that would run off the flat face again is not drawn there: the wall keeps its part', () => {
        // A thin flat side: the half-disk prism only 1.2 tall, a circle of radius 1 at mid height.
        const m = halfDiskPrism(1.2);
        const A = [...m.faces.values()].find((x) => x.surface.kind === 'ruled' && !isEffectivelyPlanar(m, x))!;
        const res = imprintCircleOnWall(m, A, [0.97, 0.5], 1);
        expect(validateMesh(m, '+1', { expectClosed: true, ...STRICT })).toEqual([]);
        expect(res.inside.every((p) => p.surface.kind !== 'planar')).toBe(true);
    });
});

import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
function samplePoint(mesh: HalfEdgeMesh, h: Parameters<typeof sampleHalfEdgeAtParameters>[0], t: number): Vector3 {
    void mesh;
    return sampleHalfEdgeAtParameters(h, [t])[0];
}
