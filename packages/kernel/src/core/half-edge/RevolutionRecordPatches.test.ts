/**
 * ADR-028 R4 slice 5 — band 4 on the patches. A profile edit on a revolve
 * whose walls are rational patches (slices 3 and 4) re-fits the record:
 * the edited ring's curves take the curve rule, every other station's
 * meridian is that curve turned, every rim the arc about the axis, every
 * patch net the piece turned through its station (pole rows kept as one
 * value), every pole triangle of a straight piece its new cone or disc.
 * It demotes, with a reason, only where the revolve's topology no longer
 * fits the edit. See `RevolutionRecord.ts`.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import {
    isProfileCurve,
    patchPoleSide,
    pointOnProfileCurve,
    splitProfileSegments,
    type ProfileCurve,
    type ProfileSegment,
} from './RevolvePatch';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { normalizeArcBasis, type ArcCurve, type BezierCurve } from './EdgeCurve';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { pointOnArc } from '../math/ArcMath';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { railIsPoint } from '../math/RailPairSurface';
import { developedArcImplOrNull, loadDevelopedArcEvaluator, registerDevelopedArcImpl } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { faceFillTriangles } from './FaceFillTriangles';
import {
    captureRevolutions,
    reconcileRevolutions,
    revolutionPatchRefitOrNull,
    type RevolutionRecord,
} from './RevolutionRecord';
import { recordRevolve } from './RecordRevolution';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { captureCurveBaseline, reconcileCurvesOf } from '../commands/CurveReconciler';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

type Axis = { origin: Vector3; direction: Vector3 };
type RZ = readonly [number, number];
const AXIS: Axis = { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) };
/** A skew, off-origin frame. */
const SKEW: Axis = { origin: new Vector3(1.3, -2.1, 0.7), direction: new Vector3(0.3, 0.5, 0.8).normalize() };
const FRAMES: [string, Axis][] = [['axis-aligned', AXIS], ['skew, off-origin', SKEW]];

/** The profile plane of `axis`: `e` square to it (the `r` direction), `d` along it. */
function frame(axis: Axis): { e: Vector3; d: Vector3 } {
    const d = axis.direction.clone().normalize();
    const e = new Vector3(1, 0, 0).addScaledVector(d, -d.x);
    if (e.lengthSq() < 1e-6) e.set(0, 1, 0).addScaledVector(d, -d.y);
    return { e: e.normalize(), d };
}
function at(axis: Axis, [r, z]: RZ): Vector3 {
    const { e, d } = frame(axis);
    return axis.origin.clone().addScaledVector(e, r).addScaledVector(d, z);
}
function rzOf(axis: Axis, p: Vector3): { r: number; z: number } {
    const { d } = frame(axis);
    const q = p.clone().sub(axis.origin);
    const z = q.dot(d);
    return { r: q.addScaledVector(d, -z).length(), z };
}

/** The circle arc in the profile plane from `from` to `to` about `center` (`ccw` in `(r, z)`). */
function arc(axis: Axis, from: RZ, to: RZ, center: RZ, ccw = false): ArcCurve {
    const { e, d } = frame(axis);
    const t0 = Math.atan2(from[1] - center[1], from[0] - center[0]);
    const t1 = Math.atan2(to[1] - center[1], to[0] - center[0]);
    let sweep = t1 - t0;
    if (ccw) { while (sweep <= 0) sweep += 2 * Math.PI; } else { while (sweep >= 0) sweep -= 2 * Math.PI; }
    const radius = Math.hypot(from[0] - center[0], from[1] - center[1]);
    return normalizeArcBasis({ type: 'arc', center: at(axis, center), normal: e.clone().cross(d), radius, startAngle: t0, sweepAngle: sweep, refAxis: e.clone() });
}
function cubic(axis: Axis, c: readonly RZ[]): BezierCurve {
    return { type: 'bezier-cubic', controls: [at(axis, c[0]), at(axis, c[1]), at(axis, c[2]), at(axis, c[3])] };
}

const segmentsOf = (points: Vector3[], curves: (ProfileCurve | null)[]): ProfileSegment[] =>
    curves.map((curve, k) => ({ a: points[k], b: points[(k + 1) % points.length], curve }));

type Built = { mesh: HalfEdgeMesh; cmds: MeshHistory; rec: RevolutionRecord; axis: Axis };

/** An open profile revolved and recorded the way the tool does it, in a command. */
function revolveOpen(axis: Axis, points: Vector3[], curves: (ProfileCurve | null)[], sweep = 2 * Math.PI): Built {
    const mesh = new HalfEdgeMesh();
    const sp = splitProfileSegments(points, curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const cmds = new MeshHistory();
    const stations = revolveStations(sweep);
    expect(cmds.execute(new SnapshotCommand(mesh, () => {
        const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
        exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segmentsOf(sp.points, sp.curves));
        expect(recordRevolve(mesh, sp.points, axis, stations, sweep)).not.toBeNull();
    }, 'Revolve'))).toBe(true);
    expect(mesh.records.revolutions.size).toBe(1);
    return { mesh, cmds, rec: [...mesh.records.revolutions.values()][0], axis };
}

/** A closed profile face of arcs (a circle as four quarter arcs) revolved and recorded, in a command. */
function revolveFace(axis: Axis, corners: RZ[], arcs: (RZ | null)[], sweep: number): Built {
    const mesh = new HalfEdgeMesh();
    const pts = corners.map((c) => at(axis, c));
    const v0 = mesh.addVertex(pts[0].clone());
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i].clone()).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    for (let k = 0; k < corners.length; k++) {
        const center = arcs[k];
        if (!center) continue;
        const a = pts[k], b = pts[(k + 1) % pts.length];
        const h = mesh.getFaceHalfEdges(face, 'outer').find((x) =>
            (x.twin!.vertex.position.distanceTo(a) < 1e-9 && x.vertex.position.distanceTo(b) < 1e-9)
            || (x.twin!.vertex.position.distanceTo(b) < 1e-9 && x.vertex.position.distanceTo(a) < 1e-9))!;
        h.curve = arc(axis, corners[k], corners[(k + 1) % corners.length], center, true);
        h.twin!.curve = h.curve;
    }
    const cmds = new MeshHistory();
    const stations = revolveStations(sweep);
    expect(cmds.execute(new SnapshotCommand(mesh, () => {
        const segs = splitFaceProfile(mesh, face, Math.PI / 2);
        const profile = mesh.getFaceVertices(face).map((v) => v.position.clone());
        const { sideFaces } = revolveProfileFaceted(mesh, face, axis, stations, sweep);
        exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segs);
        expect(recordRevolve(mesh, profile, axis, stations, sweep)).not.toBeNull();
    }, 'Revolve'))).toBe(true);
    expect(mesh.records.revolutions.size).toBe(1);
    return { mesh, cmds, rec: [...mesh.records.revolutions.values()][0], axis };
}

const R = 2;
/** A half circle from pole to pole. */
const sphere = (axis: Axis) => revolveOpen(axis, [at(axis, [0, R]), at(axis, [0, -R])], [arc(axis, [0, R], [0, -R], [0, 0])]);
/** A circle off the axis, four quarter arcs: a torus. */
const TORUS_CORNERS: RZ[] = [[4, 0], [3, 1], [2, 0], [3, -1]];
const torus = (axis: Axis, sweep = 2 * Math.PI) => revolveFace(axis, TORUS_CORNERS, [[3, 0], [3, 0], [3, 0], [3, 0]], sweep);
/** A vase: a base disc, a cubic Bézier wall (cut in three), a top disc. */
const VASE_WALL: RZ[] = [[1, 0], [2.2, 1], [0.2, 2], [0.8, 3]];
const vase = (axis: Axis) => revolveOpen(axis,
    [at(axis, [0, 0]), at(axis, [1, 0]), at(axis, [0.8, 3]), at(axis, [0, 3])],
    [null, cubic(axis, VASE_WALL), null]);

function edgeBetween(mesh: HalfEdgeMesh, a: string, b: string): HalfEdge | null {
    for (const h of mesh.halfEdges.values()) {
        if (h.twin && h.vertex.id === a && h.twin.vertex.id === b) return h;
    }
    return null;
}

/** Ring `k`'s profile as the mesh now has it: its points and the curve of each piece. */
function ringProfile(b: Built, k: number): { points: Vector3[]; curves: (ProfileCurve | null)[] } {
    const ids = b.rec.rings[k];
    const points = ids.map((id) => b.mesh.vertices.get(id)!.position.clone());
    const curves: (ProfileCurve | null)[] = [];
    const closed = edgeBetween(b.mesh, ids[ids.length - 1], ids[0]) !== null && ids.length > 2;
    for (let i = 0; i < (closed ? ids.length : ids.length - 1); i++) {
        const h = edgeBetween(b.mesh, ids[i], ids[(i + 1) % ids.length]);
        const c = h?.curve;
        curves.push(c && isProfileCurve(c) ? c : null);
    }
    return { points, curves };
}

/** Distance in the `(r, z)` half-plane from `p` to the curve `c` (dense samples, then a ternary refine). */
function rzDistanceToCurve(axis: Axis, p: Vector3, c: ProfileCurve | { a: Vector3; b: Vector3 }): number {
    const q = rzOf(axis, p);
    const point = (t: number) => ('a' in c ? c.a.clone().lerp(c.b, t) : pointOnProfileCurve(c, t));
    const dist = (t: number) => {
        const s = rzOf(axis, point(t));
        return Math.hypot(s.r - q.r, s.z - q.z);
    };
    const N = 160;
    let best = 0;
    for (let i = 1; i <= N; i++) if (dist(i / N) < dist(best / N)) best = i;
    let lo = Math.max(0, (best - 1) / N), hi = Math.min(1, (best + 1) / N);
    for (let it = 0; it < 70; it++) {
        const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
        if (dist(m1) < dist(m2)) hi = m2; else lo = m1;
    }
    return dist((lo + hi) / 2);
}

const patches = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
function netOf(f: Face): RationalBezierBicubicPatchFaceSurface {
    if (f.surface.kind !== 'rational-bezier-bicubic-patch') throw new Error('not a patch');
    return f.surface;
}

/**
 * Every patch sample (its net at interior parameters, and its viewport
 * fill) lies on the surface ring `j`'s profile sweeps, to 1e-9; so does
 * every other station's meridian. Returns how many points were checked.
 */
function expectOnRevolution(b: Built, j: number): number {
    const prof = ringProfile(b, j);
    const pieces = prof.curves.map((c, i) => c ?? { a: prof.points[i], b: prof.points[(i + 1) % prof.points.length] });
    const near = (p: Vector3) => Math.min(...pieces.map((c) => rzDistanceToCurve(b.axis, p, c)));
    let n = 0;
    for (const f of patches(b.mesh)) {
        const s = netOf(f);
        const patch = { type: 'rational-bezier-bicubic' as const, controls: s.controls, weights: s.weights };
        for (const u of [0, 0.37, 0.5, 1]) for (const v of [0, 0.21, 0.5, 0.83, 1]) {
            expect(near(pointOnRationalBezierBicubic(patch, u, v))).toBeLessThan(1e-9);
            n++;
        }
        const t = faceFillTriangles(b.mesh, f)!;
        expect(t).not.toBeNull();
        for (let i = 0; i < t.length; i += 3 * 7) {
            expect(near(new Vector3(t[i], t[i + 1], t[i + 2]))).toBeLessThan(1e-9);
            n++;
        }
    }
    for (let k = 0; k < b.rec.rings.length; k++) {
        for (const c of ringProfile(b, k).curves) {
            if (!c) continue;
            for (const t of [0.25, 0.5, 0.75]) expect(near(pointOnProfileCurve(c, t))).toBeLessThan(1e-9);
        }
    }
    return n;
}

/** Every rim (an arc between one profile point at two stations) is about the axis and ends at its vertices. */
function expectRimsAboutAxis(b: Built): void {
    const { d } = frame(b.axis);
    let rims = 0;
    for (const h of b.mesh.halfEdges.values()) {
        if (h.curve.type !== 'arc' || !h.twin) continue;
        const c = h.curve;
        const foot = rzOf(b.axis, c.center);
        if (foot.r > 1e-9 || Math.abs(Math.abs(c.normal.dot(d)) - 1) > 1e-12) continue; // a meridian arc
        rims++;
        const ends = [pointOnArc(c, 0), pointOnArc(c, 1)];
        const vs = [h.twin.vertex.position, h.vertex.position];
        const gap = Math.min(
            Math.max(ends[0].distanceTo(vs[0]), ends[1].distanceTo(vs[1])),
            Math.max(ends[0].distanceTo(vs[1]), ends[1].distanceTo(vs[0])));
        expect(gap).toBeLessThan(1e-9);
    }
    expect(rims).toBeGreaterThan(0);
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

/** `|π Σ ∫ r² dz|` along ring `j`'s profile (closed by the axis, where it is open): the volume it sweeps in a full turn. */
function profileVolume(b: Built, j: number, sweep = 2 * Math.PI): number {
    const prof = ringProfile(b, j);
    let s = 0;
    prof.curves.forEach((c, i) => {
        const a = prof.points[i], e = prof.points[(i + 1) % prof.points.length];
        const point = (t: number) => (c ? pointOnProfileCurve(c, t) : a.clone().lerp(e, t));
        // Walk the piece from `a`.
        const fwd = point(0).distanceTo(a) <= point(1).distanceTo(a);
        const N = 2000;
        for (let q = 0; q < N; q++) {
            const p0 = rzOf(b.axis, point(fwd ? q / N : 1 - q / N));
            const p1 = rzOf(b.axis, point(fwd ? (q + 1) / N : 1 - (q + 1) / N));
            const rm = (p0.r + p1.r) / 2;
            s += (rm * rm + (p1.r - p0.r) ** 2 / 12) * (p1.z - p0.z);
        }
    });
    return Math.abs(s) * sweep / 2;
}

/** The checks every re-fit must pass: closed, valid, a closed soup manifold-3d takes, on the new surface. */
function expectRefit(b: Built, j: number, sweep = 2 * Math.PI): void {
    expect(b.mesh.records.revolutions.size).toBe(1);
    expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
    expect(expectOnRevolution(b, j)).toBeGreaterThan(0);
    expectRimsAboutAxis(b);
    const soup = halfEdgeToMeshGL(b.mesh, 1);
    expect(openEdges(soup)).toBe(0);
    const { Manifold, Mesh } = wasm;
    const volume = Math.abs(new Manifold(new Mesh(soup)).volume());
    expect(Math.abs(volume - profileVolume(b, j, sweep)) / volume).toBeLessThan(5e-3);
}

/** Move one vertex by `delta` in its meridian frame `(r, z)` as a command; check undo and redo byte for byte. */
function moveAndRoundTrip(b: Built, vid: string, delta: RZ, check: () => void): void {
    const { e: e0, d } = frame(b.axis);
    const v = b.mesh.vertices.get(vid)!;
    // `r` is away from the axis in the vertex's own meridian plane.
    const off = v.position.clone().sub(b.axis.origin);
    off.addScaledVector(d, -off.dot(d));
    const e = off.length() > 1e-9 ? off.normalize() : e0;
    const before = JSON.stringify(meshToJSON(b.mesh));
    expect(b.cmds.execute(new SnapshotCommand(b.mesh, () => {
        v.position.addScaledVector(e, delta[0]).addScaledVector(d, delta[1]);
    }, 'Move'))).toBe(true);
    const after = JSON.stringify(meshToJSON(b.mesh));
    expect(after).not.toBe(before);
    check();
    // Save and load are byte for byte.
    const back = new HalfEdgeMesh();
    meshFromJSON(back, JSON.parse(after));
    expect(JSON.stringify(meshToJSON(back))).toBe(after);
    expect(back.records.revolutions.size).toBe(1);
    b.cmds.undo();
    expect(JSON.stringify(meshToJSON(b.mesh))).toBe(before);
    b.cmds.redo();
    expect(JSON.stringify(meshToJSON(b.mesh))).toBe(after);
    check();
}

describe('ADR-028 R4 slice 5 — band 4 on the patches: a profile edit re-derives rims and nets', () => {
    for (const [label, axis] of FRAMES) {
        it(`a sphere's equator pulled out and up (${label}): the record survives, every patch on the new surface`, () => {
            const b = sphere(axis);
            expect(patches(b.mesh)).toHaveLength(8);
            const eq = b.rec.rings[0][1];
            moveAndRoundTrip(b, eq, [0.5, 0.3], () => {
                expectRefit(b, 0);
                // The other rings followed, and the poles are still one value per row.
                expect(rzOf(axis, b.mesh.vertices.get(b.rec.rings[2][1])!.position).r).toBeCloseTo(R + 0.5, 12);
                for (const f of patches(b.mesh)) expect(patchPoleSide(netOf(f).controls)).not.toBeNull();
            });
        }, 300_000);

        it(`a torus's outer point pulled out (${label}): sixteen patches re-derived, closed`, () => {
            const b = torus(axis);
            expect(patches(b.mesh)).toHaveLength(16);
            moveAndRoundTrip(b, b.rec.rings[0][0], [0.4, 0], () => expectRefit(b, 0));
        }, 300_000);

        it(`a vase's Bézier cut pulled out (${label}): the Bézier pieces follow by the curve rule, nets re-derived`, () => {
            const b = vase(axis);
            expect(patches(b.mesh)).toHaveLength(12);
            moveAndRoundTrip(b, b.rec.rings[0][2], [0.2, 0.1], () => {
                expectRefit(b, 0);
                expect([...b.mesh.halfEdges.values()].filter((h) => h.curve.type === 'bezier-cubic')).toHaveLength(2 * 3 * 4);
            });
        }, 300_000);
    }

    it('two edits in a row (skew frame): the first settles, and undoing both by delta replay restores the revolve byte for byte', () => {
        const b = sphere(SKEW);
        const { e, d } = frame(SKEW);
        const states = [JSON.stringify(meshToJSON(b.mesh))];
        const edits: [string, RZ][] = [[b.rec.rings[0][1], [0.4, 0.2]], [b.rec.rings[0][0], [0, 0.3]]];
        for (const [vid, [dr, dz]] of edits) {
            const v = b.mesh.vertices.get(vid)!;
            expect(b.cmds.execute(new SnapshotCommand(b.mesh, () => {
                v.position.addScaledVector(e, dr).addScaledVector(d, dz);
            }, 'Move'))).toBe(true);
            expectRefit(b, 0);
            states.push(JSON.stringify(meshToJSON(b.mesh)));
        }
        b.cmds.undo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(states[1]);
        b.cmds.undo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(states[0]);
        b.cmds.redo();
        b.cmds.redo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(states[2]);
        expectRefit(b, 0);
    }, 300_000);

    it('a partial torus edited on a middle ring: that ring is the profile, the caps stay flat', () => {
        const sweep = 1.5 * Math.PI;
        const b = torus(SKEW, sweep);
        const k = 1;
        moveAndRoundTrip(b, b.rec.rings[k][2], [-0.3, 0.2], () => expectRefit(b, k, sweep));
        expect([...b.mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(2);
    }, 300_000);

    it('a pole slid along the axis: the pole rows of every patch move with it, as one value', () => {
        for (const [, axis] of FRAMES) {
            const b = sphere(axis);
            const top = b.rec.rings[0][0];
            moveAndRoundTrip(b, top, [0, 0.4], () => {
                expectRefit(b, 0);
                const p = b.mesh.vertices.get(top)!.position;
                let rows = 0;
                for (const f of patches(b.mesh)) {
                    const side = patchPoleSide(netOf(f).controls)!;
                    if (side.point.distanceTo(p) === 0) rows++;
                }
                expect(rows).toBe(4);
            });
        }
    }, 300_000);

    it("a vase's top pole lifted: its flat disc sectors become cone tips, the Bézier walls are kept", () => {
        const b = vase(SKEW);
        const top = b.rec.rings[0][b.rec.rings[0].length - 1];
        moveAndRoundTrip(b, top, [0, 0.5], () => {
            expectRefit(b, 0);
            const tips = [...b.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail'
                && (railIsPoint(f.surface.rails.railA) || railIsPoint(f.surface.rails.railB)));
            expect(tips).toHaveLength(4);
        });
    }, 300_000);

    it('the re-derivation not loaded yet: the edit demotes with its own reason (never silently), and asks for the load', () => {
        expect(revolutionPatchRefitOrNull()).not.toBeNull();
        const loaded = developedArcImplOrNull()!;
        // The developed-arc chunk as it would be without the re-fit.
        registerDevelopedArcImpl({ ...loaded, revolutionPatchRefit: undefined as never });
        try {
            const b = sphere(AXIS);
            const base = captureRevolutions(b.mesh);
            captureCurveBaseline(b.mesh);
            const eq = b.mesh.vertices.get(b.rec.rings[0][1])!;
            const others = new Map([...b.mesh.vertices.values()].map((v) => [v.id, v.position.clone()]));
            eq.position.add(frame(AXIS).e.multiplyScalar(0.4));
            expect(reconcileRevolutions(b.mesh, base, { refitCurves: reconcileCurvesOf }))
                .toEqual([{ id: [...base.keys()][0], outcome: 'demoted', reason: 'patch-refit-not-loaded' }]);
            expect(b.mesh.records.revolutions.size).toBe(0);
            for (const v of b.mesh.vertices.values()) if (v !== eq) expect(v.position.distanceTo(others.get(v.id)!)).toBe(0);
            // Through the seam: committed as ordinary geometry, undo brings the record back.
            const c = sphere(AXIS);
            const before = JSON.stringify(meshToJSON(c.mesh));
            const v = c.mesh.vertices.get(c.rec.rings[0][1])!;
            expect(c.cmds.execute(new SnapshotCommand(c.mesh, () => { v.position.add(frame(AXIS).e.multiplyScalar(0.4)); }, 'Move'))).toBe(true);
            expect(c.mesh.records.revolutions.size).toBe(0);
            expect(validateMesh(c.mesh, undefined, { expectClosed: true })).toEqual([]);
            c.cmds.undo();
            expect(JSON.stringify(meshToJSON(c.mesh))).toBe(before);
            expect(c.mesh.records.revolutions.size).toBe(1);
        } finally {
            registerDevelopedArcImpl(loaded);
        }
    }, 300_000);

    it('demotes, with its reason, where the topology no longer fits; the geometry stays valid and undo restores the record', () => {
        // A point slid along the sphere: the curve rule keeps the circle,
        // so one piece now turns more than a quarter-turn.
        const slide = (b: Built) => {
            const v = b.mesh.vertices.get(b.rec.rings[0][1])!;
            const { e, d } = frame(b.axis);
            const t = 0.35;
            v.position.copy(b.axis.origin).addScaledVector(e, R * Math.cos(t)).addScaledVector(d, -R * Math.sin(t));
        };
        // The equator pulled off its meridian plane: no longer a meridian.
        const skew = (b: Built) => {
            const v = b.mesh.vertices.get(b.rec.rings[0][1])!;
            const { e, d } = frame(b.axis);
            v.position.add(new Vector3().crossVectors(d, e).multiplyScalar(0.3));
        };
        // The equator pulled across the axis.
        const across = (b: Built) => {
            const v = b.mesh.vertices.get(b.rec.rings[0][1])!;
            const { e } = frame(b.axis);
            v.position.addScaledVector(e, -1.5 * R);
        };
        const cases: [string, (b: Built) => void, string, boolean][] = [
            ['slid along the circle', slide, 'piece-count-changed', true],
            ['off the meridian plane', skew, 'not-a-meridian', true],
            ['across the axis', across, 'not-a-meridian', true],
            ['with no curve rule offered', (b) => slide(b), 'curve-not-refit', false],
        ];
        for (const [, edit, reason, rule] of cases) {
            const b = sphere(AXIS);
            const base = captureRevolutions(b.mesh);
            captureCurveBaseline(b.mesh);
            const positions = new Map([...b.mesh.vertices.values()].map((v) => [v.id, v.position.clone()]));
            edit(b);
            const out = reconcileRevolutions(b.mesh, base, rule ? { refitCurves: reconcileCurvesOf } : {});
            expect(out).toEqual([{ id: [...base.keys()][0], outcome: 'demoted', reason }]);
            expect(b.mesh.records.revolutions.size).toBe(0);
            // Nothing else was moved.
            const moved = [...b.mesh.vertices.values()].filter((v) => v.position.distanceTo(positions.get(v.id)!) > 0);
            expect(moved.map((v) => v.id)).toEqual([b.rec.rings[0][1]]);
        }
        // Through the command seam: the slide is committed as ordinary
        // geometry, valid and closed; undo brings the record back.
        const b = sphere(AXIS);
        const before = JSON.stringify(meshToJSON(b.mesh));
        expect(b.cmds.execute(new SnapshotCommand(b.mesh, () => slide(b), 'Move'))).toBe(true);
        expect(b.mesh.records.revolutions.size).toBe(0);
        expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
        b.cmds.undo();
        expect(JSON.stringify(meshToJSON(b.mesh))).toBe(before);
        expect(b.mesh.records.revolutions.size).toBe(1);
    }, 300_000);
});
