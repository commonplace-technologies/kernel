/**
 * ADR-028 R4 slice 6 — Offset of a revolved solid. The offset of a surface
 * of revolution by `d` is the surface of revolution of the profile offset
 * by `d` in its meridian plane: a circle arc's offset is the concentric
 * arc, so a sphere or torus piece offsets to a sphere or torus piece (its
 * net moved along its normals, exact), a straight edge's is the parallel
 * line (a cylinder or cone, and a cone's tip, whose apex slides along the
 * axis). With the whole solid selected, Offset moves every face in place
 * (`offsetFaceSet`) or gives it a wall (`offsetWall`, the sealed hollow).
 * What has no exact offset of its kind is refused: a Bézier or ellipse
 * swept round an axis, a sphere or torus piece meeting a face it is not
 * tangent to (a dome's base, a partial sweep's end caps), and one face
 * pushed or pulled on its own.
 *
 * The last block runs the composer Boolean on a torus and on a cylinder
 * with a quarter round (the BSP Boolean of a patch-bearing revolve costs
 * 15–50 s; RevolveArcs.test.ts runs the sphere through it).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import { splitProfileSegments, type ProfileCurve, type ProfileSegment } from './RevolvePatch';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { normalizeArcBasis, type ArcCurve, type BezierCurve } from './EdgeCurve';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { faceFrame } from './PlaneResolveFrames';
import { applyPlaneMove, isPlaneResolveRejection, offsetFaceSet, planPlaneMove } from './PlaneResolve';
import { offsetWall } from './OffsetWall';
import { densifiedOuterBoundary, offsetFaceNormal, planOffset } from './OffsetPlan';
import { sweepDirection } from './SweptFaceCutter';
import { pinchedVertices } from './PinchedVertices';
import { loadExactBooleanEngine, meshDifference } from '../bsp/MeshBoolean';
import { freeformSweep } from './FreeformShift';
import { faceFillTriangles } from './FaceFillTriangles';
import { addCuboidShell } from './CuboidBuilder';
import { composePolyhedral } from '../bsp/BooleanComposer.testutil';
import { recordRevolve } from './RecordRevolution';
import { MeshHistory, meshVerbContext } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { railIsPoint } from '../math/RailPairSurface';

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
/** `(r, z)` of a point about `axis`. */
function rz(axis: Axis, p: Vector3): [number, number] {
    const { d } = frame(axis);
    const q = p.clone().sub(axis.origin);
    const z = q.dot(d);
    return [q.addScaledVector(d, -z).length(), z];
}

/** A profile step: straight to `to`, or along the circle about `center` (counter-clockwise in `(r, z)` when `ccw`). */
type Step = { to: RZ; center?: RZ; ccw?: boolean; bezier?: [RZ, RZ] };

function curveOf(axis: Axis, from: RZ, s: Step): ProfileCurve | null {
    const { e, d } = frame(axis);
    if (s.bezier) {
        return { type: 'bezier-cubic', controls: [at(axis, from), at(axis, s.bezier[0]), at(axis, s.bezier[1]), at(axis, s.to)] } satisfies BezierCurve;
    }
    if (!s.center) return null;
    const [cr, cz] = s.center;
    const t0 = Math.atan2(from[1] - cz, from[0] - cr);
    const t1 = Math.atan2(s.to[1] - cz, s.to[0] - cr);
    let sweep = t1 - t0;
    if (s.ccw) { while (sweep <= 0) sweep += 2 * Math.PI; } else { while (sweep >= 0) sweep -= 2 * Math.PI; }
    const radius = Math.hypot(from[0] - cr, from[1] - cz);
    return normalizeArcBasis({ type: 'arc', center: at(axis, s.center), normal: e.clone().cross(d), radius, startAngle: t0, sweepAngle: sweep, refAxis: e.clone() } satisfies ArcCurve);
}

function chain(axis: Axis, start: RZ, steps: readonly Step[]) {
    const points = [at(axis, start)];
    const curves: (ProfileCurve | null)[] = [];
    let from = start;
    for (const s of steps) {
        curves.push(curveOf(axis, from, s));
        points.push(at(axis, s.to));
        from = s.to;
    }
    return { points, curves };
}

const segmentsOf = (points: Vector3[], curves: (ProfileCurve | null)[]): ProfileSegment[] =>
    curves.map((curve, k) => ({ a: points[k], b: points[(k + 1) % points.length], curve }));

/** An open profile revolved the way the tool does it, the shell turned outward as a command leaves it. */
function revolveOpen(axis: Axis, start: RZ, steps: readonly Step[], sweep = 2 * Math.PI) {
    const mesh = new HalfEdgeMesh();
    const c = chain(axis, start, steps);
    const sp = splitProfileSegments(c.points, c.curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segmentsOf(sp.points, sp.curves));
    normalizeShellOrientation(mesh);
    return { mesh, profile: sp.points, stations };
}

/** A closed profile face revolved the way the tool does it. */
function revolveFace(axis: Axis, start: RZ, steps: readonly Step[], sweep: number) {
    const mesh = new HalfEdgeMesh();
    const c = chain(axis, start, steps);
    c.points.pop();
    const v0 = mesh.addVertex(c.points[0].clone());
    let prev = v0;
    for (let i = 1; i < c.points.length; i++) prev = mesh.makeEdgeVertex(prev, c.points[i].clone()).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    for (let k = 0; k < c.curves.length; k++) {
        const curve = c.curves[k];
        if (!curve) continue;
        const a = c.points[k], b = c.points[(k + 1) % c.points.length];
        const h = mesh.getFaceHalfEdges(face, 'outer').find((x) =>
            (x.twin!.vertex.position.distanceTo(a) < 1e-9 && x.vertex.position.distanceTo(b) < 1e-9)
            || (x.twin!.vertex.position.distanceTo(b) < 1e-9 && x.vertex.position.distanceTo(a) < 1e-9))!;
        h.curve = curve;
        h.twin!.curve = curve;
    }
    const segs = splitFaceProfile(mesh, face, Math.PI / 2);
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveProfileFaceted(mesh, face, axis, stations, sweep);
    exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segs);
    normalizeShellOrientation(mesh);
    return { mesh };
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

/** The soup's volume as manifold-3d takes it (signed: an outward shell is positive), and its open edges. */
function soupOf(mesh: HalfEdgeMesh): { volume: number; open: number } {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const { Manifold, Mesh } = wasm;
    return { volume: new Manifold(new Mesh(soup)).volume(), open: openEdges(soup) };
}

const relErr = (got: number, want: number) => Math.abs(got - want) / Math.abs(want);
const patches = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
const tips = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail' && (railIsPoint(f.surface.rails.railA) || railIsPoint(f.surface.rails.railB)));

/** Every patch sample and fill point of `faces` on the surface `dist` measures (0 on it), to `tol`. */
function expectOn(mesh: HalfEdgeMesh, faces: Face[], dist: (p: Vector3) => number, tol: number): void {
    let n = 0;
    for (const f of faces) {
        if (f.surface.kind !== 'rational-bezier-bicubic-patch') continue;
        const s = { type: 'rational-bezier-bicubic' as const, controls: f.surface.controls, weights: f.surface.weights };
        for (const u of [0, 0.13, 0.5, 0.91, 1]) for (const v of [0, 0.27, 0.5, 0.77, 1]) {
            expect(Math.abs(dist(pointOnRationalBezierBicubic(s, u, v)))).toBeLessThan(tol);
            n++;
        }
        const t = faceFillTriangles(mesh, f)!;
        expect(t).not.toBeNull();
        for (let i = 0; i < t.length; i += 3) {
            expect(Math.abs(dist(new Vector3(t[i], t[i + 1], t[i + 2])))).toBeLessThan(tol);
            n++;
        }
    }
    expect(n).toBeGreaterThan(0);
}

const sphereDist = (c: Vector3, r: number) => (p: Vector3) => p.distanceTo(c) - r;
/** Distance from the torus of tube `r` round the circle of radius `R` about `axis`. */
const torusDist = (axis: Axis, R: number, r: number) => (p: Vector3) => {
    const [pr, pz] = rz(axis, p);
    return Math.hypot(pr - R, pz) - r;
};
const save = (m: HalfEdgeMesh) => JSON.stringify(meshToJSON(m));
function expectRoundTrip(mesh: HalfEdgeMesh): void {
    const saved = save(mesh);
    const back = new HalfEdgeMesh();
    meshFromJSON(back, JSON.parse(saved));
    expect(save(back)).toBe(saved);
}

const R = 2;
const SPHERE: [RZ, Step[]] = [[0, R], [{ to: [0, -R], center: [0, 0] }]];
const sphereVolume = (r: number) => (4 / 3) * Math.PI * r ** 3;
/** A circle of radius `r` about `(3, 0)`, as four quarter arcs. */
const torusOf = (r: number): [RZ, Step[]] => [[3 + r, 0], [
    { to: [3, r], center: [3, 0], ccw: true },
    { to: [3 - r, 0], center: [3, 0], ccw: true },
    { to: [3, -r], center: [3, 0], ccw: true },
    { to: [3 + r, 0], center: [3, 0], ccw: true },
]];
const TORUS = torusOf(1);
const torusVolume = (r: number) => Math.PI * r * r * 2 * Math.PI * 3; // Pappus, ring radius 3
/** A cylinder of radius 2 with a quarter round of radius 1 on its top edge (slice 3's MIXED). */
const MIXED: [RZ, Step[]] = [[0, 0], [
    { to: [2, 0] },
    { to: [2, 2] },
    { to: [1, 3], center: [1, 2], ccw: true },
    { to: [0, 3] },
]];
/**
 * The MIXED solid offset by `d`: radius `a = 2 + d`, quarter round
 * `q = 1 + d` about the same center circle, from `z = −d` to `3 + d`
 * (Pappus for the quarter disc).
 */
function mixedVolume(d: number): number {
    const a = 2 + d, q = 1 + d, cylinder = 2 + d;
    return Math.PI * a * a * cylinder + Math.PI * 1 * 1 * q + 2 * Math.PI * (1 + (4 * q) / (3 * Math.PI)) * (Math.PI * q * q / 4);
}
/** A cone of radius 1 and height 2, apex on the axis. */
const CONE: [RZ, Step[]] = [[0, 2], [{ to: [1, 0] }, { to: [0, 0] }]];
/** The cone offset by `d`: its base drops `d`, its apex rises `d·√(1+s²)/|s|` with `s = ½`. */
const coneHeight = (d: number) => 2 + d + d * Math.sqrt(1.25) / 0.5;
function coneVolume(d: number): number {
    const h = coneHeight(d);
    const r = h / 2;
    return (Math.PI * r * r * h) / 3;
}
/** The offset cone revolved afresh: base at `−d`. */
const coneOf = (d: number): [RZ, Step[]] => [[0, 2 + d * Math.sqrt(5)], [{ to: [coneHeight(d) / 2, -d] }, { to: [0, -d] }]];
/**
 * The soup of a revolve is faceted by the converter's cell budget (a cone
 * tip's by ~0.6 %, a thin tube's by ~0.5 %): an offset's volume is held to
 * the closed form within that, and to the same solid revolved afresh at
 * the offset size, which the converter facets the same way, within 0.1 %.
 */
function expectVolume(got: number, closedForm: number, fresh: HalfEdgeMesh, closedTol = 5e-3): void {
    expect(relErr(got, closedForm)).toBeLessThan(closedTol);
    expect(relErr(got, soupOf(fresh).volume)).toBeLessThan(1e-3);
}

describe('ADR-028 R4 slice 6 — the whole revolved solid offsets exactly', () => {
    it('reads a revolved sphere, torus and cone tip as what they are', () => {
        const s = revolveOpen(AXIS, ...SPHERE).mesh;
        for (const f of patches(s)) {
            const fr = faceFrame(s, f);
            expect(fr?.kind).toBe('tube');
            if (fr?.kind === 'tube') {
                expect(fr.ring).toBe(0);
                expect(fr.radius).toBeCloseTo(R, 12);
                expect(fr.front).toBe(1);
            }
        }
        const t = revolveFace(AXIS, ...TORUS, 2 * Math.PI).mesh;
        for (const f of patches(t)) {
            const fr = faceFrame(t, f);
            expect(fr?.kind).toBe('tube');
            if (fr?.kind === 'tube') {
                expect(fr.ring).toBeCloseTo(3, 12);
                expect(fr.radius).toBeCloseTo(1, 12);
            }
        }
        const c = revolveOpen(AXIS, ...CONE).mesh;
        expect(tips(c)).toHaveLength(4);
        for (const f of tips(c)) expect(faceFrame(c, f)?.kind).toBe('cone');
    });

    for (const axis of [AXIS, SKEW]) {
        const where = axis === AXIS ? 'on the z axis' : 'in a skew, off-origin frame';
        for (const d of [0.3, -0.3]) {
            it(`a sphere moved ${d > 0 ? 'out' : 'in'} by ${Math.abs(d)} ${where}: the sphere of radius ${R + d}, exact`, () => {
                const { mesh } = revolveOpen(axis, ...SPHERE);
                offsetFaceSet(mesh, [...mesh.faces.values()], d);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const { volume, open } = soupOf(mesh);
                expect(open).toBe(0);
                expect(relErr(volume, sphereVolume(R + d))).toBeLessThan(5e-3);
                expectOn(mesh, patches(mesh), sphereDist(axis.origin, R + d), 1e-9);
                expectRoundTrip(mesh);
            });

            it(`a sphere hollowed ${d > 0 ? 'outward' : 'inward'} by ${Math.abs(d)} ${where}: two spheres, the copy exact`, () => {
                const { mesh } = revolveOpen(axis, ...SPHERE);
                const before = new Set(mesh.faces.keys());
                const { copies } = offsetWall(mesh, [...mesh.faces.values()], d);
                expect(copies).toHaveLength(8);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const { volume, open } = soupOf(mesh);
                expect(open).toBe(0);
                expect(relErr(volume, Math.abs(sphereVolume(R + d) - sphereVolume(R)))).toBeLessThan(5e-3);
                expectOn(mesh, copies, sphereDist(axis.origin, R + d), 1e-9);
                expectOn(mesh, [...mesh.faces.values()].filter((f) => before.has(f.id)), sphereDist(axis.origin, R), 1e-9);
                expectRoundTrip(mesh);
            });
        }

        it(`a torus moved out and in, and hollowed, ${where}: tube radius 1 ± d about the same circle`, () => {
            for (const d of [0.25, -0.25]) {
                const { mesh } = revolveFace(axis, ...TORUS, 2 * Math.PI);
                offsetFaceSet(mesh, [...mesh.faces.values()], d);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const moved = soupOf(mesh);
                expect(moved.open).toBe(0);
                expectVolume(moved.volume, torusVolume(1 + d), revolveFace(axis, ...torusOf(1 + d), 2 * Math.PI).mesh, 1e-2);
                expectOn(mesh, patches(mesh), torusDist(axis, 3, 1 + d), 1e-9);
                expectRoundTrip(mesh);

                const hollow = revolveFace(axis, ...TORUS, 2 * Math.PI).mesh;
                const { copies } = offsetWall(hollow, [...hollow.faces.values()], d);
                expect(validateMesh(hollow, '+1', { expectClosed: true })).toEqual([]);
                const h = soupOf(hollow);
                expect(h.open).toBe(0);
                expect(relErr(h.volume, Math.abs(moved.volume - soupOf(revolveFace(axis, ...TORUS, 2 * Math.PI).mesh).volume))).toBeLessThan(5e-3);
                expect(relErr(h.volume, Math.abs(torusVolume(1 + d) - torusVolume(1)))).toBeLessThan(2e-2);
                expectOn(hollow, copies, torusDist(axis, 3, 1 + d), 1e-9);
                expectRoundTrip(hollow);
            }
        }, 60_000);

        it(`a cylinder with a quarter round, moved and hollowed ${where}: cylinder, torus band and discs follow, by Pappus`, () => {
            for (const d of [0.2, -0.2]) {
                const { mesh } = revolveOpen(axis, ...MIXED);
                offsetFaceSet(mesh, [...mesh.faces.values()], d);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const moved = soupOf(mesh);
                expect(moved.open).toBe(0);
                expect(relErr(moved.volume, mixedVolume(d))).toBeLessThan(5e-3);
                // The quarter round's center circle: radius 1 at height 2.
                const { d: up } = frame(axis);
                expectOn(mesh, patches(mesh), torusDist({ origin: axis.origin.clone().addScaledVector(up, 2), direction: axis.direction }, 1, 1 + d), 1e-9);
                expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled')).toHaveLength(4);
                expectRoundTrip(mesh);

                const hollow = revolveOpen(axis, ...MIXED).mesh;
                offsetWall(hollow, [...hollow.faces.values()], d);
                expect(validateMesh(hollow, '+1', { expectClosed: true })).toEqual([]);
                const h = soupOf(hollow);
                expect(h.open).toBe(0);
                expect(relErr(h.volume, Math.abs(mixedVolume(d) - mixedVolume(0)))).toBeLessThan(5e-3);
            }
        });

        it(`a cone moved and hollowed ${where}: the tips stay cone tips, the apex slides along the axis`, () => {
            for (const d of [0.2, -0.2]) {
                const { mesh } = revolveOpen(axis, ...CONE);
                offsetFaceSet(mesh, [...mesh.faces.values()], d);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                expect(tips(mesh)).toHaveLength(4);
                const moved = soupOf(mesh);
                expect(moved.open).toBe(0);
                expectVolume(moved.volume, coneVolume(d), revolveOpen(axis, ...coneOf(d)).mesh, 1e-2);
                // The apex is on the axis at 2 + d·√5.
                const apex = [...mesh.vertices.values()].map((v) => rz(axis, v.position)).find(([r, z]) => r < 1e-9 && z > 1)!;
                expect(apex[1]).toBeCloseTo(2 + d * Math.sqrt(5), 12);
                expectRoundTrip(mesh);

                const hollow = revolveOpen(axis, ...CONE).mesh;
                const { copies } = offsetWall(hollow, [...hollow.faces.values()], d);
                expect(validateMesh(hollow, '+1', { expectClosed: true })).toEqual([]);
                expect(copies.filter((f) => f.surface.kind === 'trimmed-rail')).toHaveLength(4);
                const h = soupOf(hollow);
                expect(h.open).toBe(0);
                expect(relErr(h.volume, Math.abs(moved.volume - soupOf(revolveOpen(axis, ...CONE).mesh).volume))).toBeLessThan(5e-3);
                expect(relErr(h.volume, Math.abs(coneVolume(d) - coneVolume(0)))).toBeLessThan(2e-2);
            }
        });
    }

    it('the live preview moves the nets with the vertices, and back to zero puts every bit back', () => {
        const { mesh } = revolveOpen(SKEW, ...MIXED);
        const saved = save(mesh);
        const plan = planPlaneMove(mesh, new Map([...mesh.faces.values()].map((f) => [f.id, 1])));
        for (const t of [0.1, 0.35, -0.2]) {
            applyPlaneMove(plan, t);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        }
        applyPlaneMove(plan, 0);
        expect(save(mesh)).toBe(saved);
    });

    it('through the command manager, on a recorded revolve: one undo step, byte for byte, and the record keeps the offset', () => {
        for (const build of [() => revolveOpen(SKEW, ...SPHERE), () => revolveOpen(SKEW, ...MIXED)]) {
            const mesh = new HalfEdgeMesh();
            const cmds = new MeshHistory();
            const sweep = 2 * Math.PI;
            let profile: Vector3[] = [];
            let stations = 0;
            cmds.execute(new SnapshotCommand(mesh, () => {
                const built = build();
                mesh.fromJSON(built.mesh.toJSON());
                profile = built.profile;
                stations = built.stations;
                expect(recordRevolve(mesh, profile, SKEW, stations, sweep)).not.toBeNull();
            }, 'Revolve'));
            const saved = save(mesh);
            cmds.execute(new SnapshotCommand(mesh, () => { offsetFaceSet(mesh, [...mesh.faces.values()], 0.25); }, 'Offset'));
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const isSphere = profile.length === 3;
            const { d: up } = frame(SKEW);
            const dist = isSphere
                ? sphereDist(SKEW.origin, R + 0.25)
                : torusDist({ origin: SKEW.origin.clone().addScaledVector(up, 2), direction: SKEW.direction }, 1, 1.25);
            expectOn(mesh, patches(mesh), dist, 1e-9);
            const offsetSaved = save(mesh);
            cmds.undo();
            expect(save(mesh)).toBe(saved);
            cmds.redo();
            expect(save(mesh)).toBe(offsetSaved);
        }
    });
});

describe('ADR-028 R4 slice 6 — what has no exact offset of its kind is refused, and says so', () => {
    const reasonOf = (fn: () => unknown): string | null => {
        try { fn(); } catch (e) { if (isPlaneResolveRejection(e)) return e.reason; throw e; }
        return null;
    };

    it('a dome on a flat base: the sphere meets the base at an angle, so a move keeps no corner', () => {
        // Since the exactness work its wall is the full turn of the offset
        // profile (`RevolvedHollow.test.ts`); the move in place is still refused.
        const { mesh } = revolveOpen(AXIS, [0, R], [{ to: [R, 0], center: [0, 0] }, { to: [0, 0] }]);
        const saved = save(mesh);
        expect(reasonOf(() => offsetFaceSet(mesh, [...mesh.faces.values()], 0.2))).toBe('curved-neighbor');
        expect(save(mesh)).toBe(saved);
    });

    it('a partial torus: its end caps cut the tube square; with the exact Boolean engine loaded it is hollowed', async () => {
        // Without the engine the wall is refused (`curved-neighbor`): the
        // offset corner where a cap meets the tube is no arc. The engine
        // cuts it exactly, so whether a run refuses depended on whether an
        // earlier test in the same worker had loaded it. Load it here.
        await loadExactBooleanEngine();
        const { mesh } = revolveFace(AXIS, ...TORUS, Math.PI / 2);
        const solid = computeSignedVolume(mesh);
        expect(reasonOf(() => offsetWall(mesh, [...mesh.faces.values()], -0.2))).toBeNull();
        expect(validateMesh(mesh, undefined, { checkFacesMeet: true })).toEqual([]);
        // Less than the solid; more than the tube's annulus alone (Pappus:
        // pi (1 - 0.8^2) times the quarter ring's length, 3 pi / 2), the caps' own material.
        const hollow = computeSignedVolume(mesh);
        expect(hollow).toBeLessThan(solid);
        expect(hollow).toBeGreaterThan(Math.PI * (1 - 0.64) * (3 * Math.PI / 2));
    }, 60_000);

    it('a Bézier or an ellipse swept round the axis: its offset is no patch of that kind, so the wall is fitted', () => {
        // A vase wall: a Bézier from the base rim to the top rim, flat discs at each end.
        const vase = revolveOpen(AXIS, [0, 0], [{ to: [1, 0] }, { to: [0.8, 2], bezier: [[2, 0.5], [0.2, 1.4]] }, { to: [0, 2] }]).mesh;
        expect(patches(vase).length).toBeGreaterThan(0);
        for (const f of patches(vase)) expect(faceFrame(vase, f)).toBeNull();
        // The plane solve has no frame for it; the Offset step moves it as
        // its fitted copy (`RevolvedHollow.fitted.test.ts`).
        expect(reasonOf(() => offsetFaceSet(vase, [...vase.faces.values()], 0.1))).toBe('unsupported-face');
        // Since 2026-12-28 its wall is the full turn of its profile's fitted parallel.
        expect(reasonOf(() => offsetWall(vase, [...vase.faces.values()], -0.1))).toBeNull();
        expect(validateMesh(vase, '+1', { expectClosed: true })).toEqual([]);
    });

    it('one cone tip pushed in is carved under its shift, pulled out shifted; one sphere piece is pushed', async () => {
        // Since the exactness work a sphere piece is pushed on its own,
        // walled (`PatchPush`); pushed in to its center it is refused.
        const sphere = revolveOpen(AXIS, ...SPHERE).mesh;
        for (const d of [0.2, -0.2]) expect(planOffset(sphere, patches(sphere)[0], d).kind).toBe('patch-push');
        const deep = planOffset(sphere, patches(sphere)[0], -R);
        expect(deep.kind === 'reject' && deep.code).toBe('past-center');
        // A cone's tip has no offset at its apex: pushed in, the solid its
        // shift sweeps is carved; pulled out, it is shifted rigidly.
        const cone = revolveOpen(AXIS, ...CONE).mesh;
        expect(planOffset(cone, tips(cone)[0], 0.2).kind).toBe('patch-push');
        expect(planOffset(cone, tips(cone)[0], -0.2).kind).toBe('composer-carve');
        // The cutter: the tip, its copy moved in, and the walls between, a
        // closed shell facing out (the far cap's rails swapped to face away).
        const tip = tips(cone)[0];
        const sweep = freeformSweep(cone, tip, offsetFaceNormal(cone, tip).normalize().multiplyScalar(-0.2));
        expect(sweep).not.toBeNull();
        expect(validateMesh(sweep!, '+1', { expectClosed: true })).toEqual([]);
        expect(computeSignedVolume(sweep!)).toBeGreaterThan(0);
        // Pushed in, the exact Boolean carves it. The cutter's walls lie on
        // the cone's other tips, so the result is the cone pinched at its
        // apex: kept (ADR-110 ruling 5 as amended 2026-11-25), and exactly
        // the cone less the push's own cutter (its sweep along the outline's
        // normal, `sweepDirection`).
        const live = new HalfEdgeMesh();
        const ctx = meshVerbContext(live);
        live.fromJSON(cone.toJSON());
        const r = await pushFaceVerb(ctx, { faceId: tips(live)[0].id, distance: -0.2 });
        expect(r.ok).toBe(true);
        expect(validateMesh(live, '+1', { expectClosed: true })).toEqual([]);
        expect(pinchedVertices(live)).toHaveLength(1);
        await loadExactBooleanEngine();
        const cutter = freeformSweep(cone, tip, sweepDirection(densifiedOuterBoundary(cone, tip)).multiplyScalar(-0.2))!;
        const expected = meshDifference(cone, cutter, { exactFirst: true, exactOnly: true });
        expect(expected.ok && computeSignedVolume(expected.mesh)).toBeCloseTo(computeSignedVolume(live), 9);
        live.fromJSON(cone.toJSON());
        // Pulled out: the tip is shifted out, apex and all, with a straight wall along each of its edges.
        const v0 = computeSignedVolume(live);
        const pulled = await pushFaceVerb(ctx, { faceId: tips(live)[0].id, distance: 0.2 });
        expect(pulled.ok).toBe(true);
        expect(validateMesh(live, '+1', { expectClosed: true })).toEqual([]);
        expect(live.faces.size).toBe(11);
        // The shift sweeps the tip's vector area (1, 1, π/4 for a quarter of a cone 1 wide, 2 tall) along 0.2 of itself.
        expect(computeSignedVolume(live) - v0).toBeCloseTo(0.2 * Math.hypot(1, 1, Math.PI / 4), 2);
        // One wall of a revolved cylinder still takes the straight push it took.
        const cylinder = revolveOpen(AXIS, [0, 0], [{ to: [2, 0] }, { to: [2, 2] }, { to: [0, 2] }]).mesh;
        const wall = [...cylinder.faces.values()].find((f) => f.surface.kind === 'ruled')!;
        expect(planOffset(cylinder, wall, 0.2).kind).toBe('grow');
    }, 60_000); // Four pushes and an exact subtract: past a host's 5 s default.

    it('a small cone tip validates: the chord check samples finer than the sag it allows', () => {
        // Before slice 6 the boundary check sampled at the render deviation
        // (0.005, absolute), and a tip under ~0.8 across failed it.
        const { mesh } = revolveOpen(AXIS, [0, 1], [{ to: [0.5, 0] }, { to: [0, 0] }]);
        expect(tips(mesh)).toHaveLength(4);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});

describe('ADR-028 R4 slice 6 — the Booleans take revolved walls', () => {
    // The composer here. The BSP Boolean of a patch-bearing revolve costs
    // 15–50 s (its gateway grids each patch at the grid kinds' cell
    // budget); RevolveArcs.test.ts runs the box through the sphere.
    /** The volume of the torus (ring 3, tube 1, swept `sweep`) between z = ±½. */
    const torusSlab = (sweep: number) => sweep * 3 * 2 * (0.5 * Math.sqrt(0.75) + Math.asin(0.5));

    it('a slab less a whole torus, and a cylinder with a quarter round less a box (the composer): valid, closed, the volume right', async () => {
        const torus = revolveFace(AXIS, ...TORUS, 2 * Math.PI).mesh;
        const slab = new HalfEdgeMesh();
        addCuboidShell(slab, { min: new Vector3(-5, -5, -0.5), max: new Vector3(5, 5, 0.5) });
        const a = await composePolyhedral(slab, torus);
        expect(validateMesh(a.mesh, undefined, { expectClosed: true })).toEqual([]);
        const sa = soupOf(a.mesh);
        expect(sa.open).toBe(0);
        expect(relErr(Math.abs(sa.volume), 100 - torusSlab(2 * Math.PI))).toBeLessThan(5e-3);

        const host = revolveOpen(AXIS, ...MIXED).mesh;
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(1, -0.5, 2.5), max: new Vector3(3, 0.5, 4) });
        const b = await composePolyhedral(host, box);
        expect(validateMesh(b.mesh, undefined, { expectClosed: true })).toEqual([]);
        const sb = soupOf(b.mesh);
        expect(sb.open).toBe(0);
        // The piece the box takes: the solid's slab |y| ≤ ½ above z = 2.5, x ≥ 1.
        let cut = 0;
        const n = 400;
        for (let i = 0; i < n; i++) for (let k = 0; k < n; k++) {
            const y = -0.5 + (i + 0.5) / n, z = 2.5 + (k + 0.5) * (0.5 / n);
            const rr = 1 + Math.sqrt(Math.max(0, 1 - (z - 2) ** 2));
            cut += Math.max(0, Math.sqrt(Math.max(0, rr * rr - y * y)) - 1) * (1 / n) * (0.5 / n);
        }
        expect(relErr(Math.abs(sb.volume), mixedVolume(0) - cut)).toBeLessThan(5e-3);
    }, 60_000);
});
