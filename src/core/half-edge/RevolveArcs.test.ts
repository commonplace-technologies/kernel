/**
 * ADR-028 R4 slice 3 — an arc or ellipse profile edge revolves to an exact
 * surface: a sphere zone or cap, a torus band, a spheroid. Each wall of an
 * arc piece (at most a quarter-turn) over one station (at most a
 * quarter-turn) is a `rational-bezier-bicubic-patch`, the degree-raised
 * rational biquadratic of the surface of revolution; its sides are the
 * profile arc turned to the two stations and the arcs about the axis. A
 * profile end on the axis is a patch with a collapsed row.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import {
    exactRevolutionWalls,
    profileArcMeetsAxis,
    revolveMeridianIsSimple,
    revolveStations,
    splitFaceProfile,
} from './RevolveExact';
import {
    patchPoleSide,
    splitProfileSegments,
    type ConicCurve,
    type ProfileCurve,
    type ProfileSegment,
} from './RevolvePatch';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { normalizeArcBasis, type ArcCurve, type EllipseCurve } from './EdgeCurve';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { pointOnArc } from '../math/ArcMath';
import { pointOnEllipse } from '../math/EllipseMath';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { raycastFace, tessellateRationalBezierBicubicPatchFace } from './RuledSurface';
import { faceFillTriangles } from './FaceFillTriangles';
import { addCuboidShell } from './CuboidBuilder';
import { emptyRefitReport, meshDifference } from '../bsp/MeshBoolean';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { assembleBrep } from '../bsp/AssembleBrep';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { recordRevolve } from './RecordRevolution';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';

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

/**
 * A profile in `(r, z)`: each step goes to `to`, straight or (with
 * `center`) along the circle about it, counter-clockwise in `(r, z)` when
 * `ccw`; with `ellipse` (`[a, b]`, semi-axes along `r` and `z`) along that
 * ellipse about `center`.
 */
type Step = { to: RZ; center?: RZ; ccw?: boolean; ellipse?: RZ };

function curveOf(axis: Axis, from: RZ, s: Step): ConicCurve | null {
    if (!s.center) return null;
    const { e, d } = frame(axis);
    const [cr, cz] = s.center;
    const center = at(axis, s.center);
    const [a, b] = s.ellipse ?? [1, 1];
    const t0 = Math.atan2((from[1] - cz) / b, (from[0] - cr) / a);
    const t1 = Math.atan2((s.to[1] - cz) / b, (s.to[0] - cr) / a);
    let sweep = t1 - t0;
    if (s.ccw) { while (sweep <= 0) sweep += 2 * Math.PI; } else { while (sweep >= 0) sweep -= 2 * Math.PI; }
    if (s.ellipse) {
        return { type: 'ellipse', center: center, axisU: e.clone().multiplyScalar(a), axisV: d.clone().multiplyScalar(b), startAngle: t0, sweepAngle: sweep } satisfies EllipseCurve;
    }
    const radius = Math.hypot(from[0] - cr, from[1] - cz);
    // `normal × refAxis = d`: angles run from `e` toward `d`.
    return normalizeArcBasis({ type: 'arc', center: center, normal: e.clone().cross(d), radius, startAngle: t0, sweepAngle: sweep, refAxis: e.clone() } satisfies ArcCurve);
}

function chain(axis: Axis, start: RZ, steps: readonly Step[]): { points: Vector3[]; curves: (ConicCurve | null)[] } {
    const points = [at(axis, start)];
    const curves: (ConicCurve | null)[] = [];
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

/** An open profile revolved the way the tool does it: split, revolved, made exact. */
function revolveOpen(axis: Axis, start: RZ, steps: readonly Step[], sweep: number) {
    const mesh = new HalfEdgeMesh();
    const c = chain(axis, start, steps);
    const sp = splitProfileSegments(c.points, c.curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
    const made = exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segmentsOf(sp.points, sp.curves));
    return { mesh, made, stations, profile: sp };
}

/** A closed profile FACE revolved the way the tool does it: its arcs split on the face, then made exact. */
function revolveFace(axis: Axis, start: RZ, steps: readonly Step[], sweep: number) {
    const mesh = new HalfEdgeMesh();
    const c = chain(axis, start, steps);
    c.points.pop(); // the last step closes back to the start
    const v0 = mesh.addVertex(c.points[0].clone());
    let prev = v0;
    for (let i = 1; i < c.points.length; i++) prev = mesh.makeEdgeVertex(prev, c.points[i].clone()).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    expect(face).toBeTruthy();
    // Put each step's curve on its edge.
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
    const made = exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segs);
    return { mesh, made, stations, segs };
}

/** Edges of a soup used by other than exactly two triangles. */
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

function soupOf(mesh: HalfEdgeMesh): { soup: MeshGLSoup; volume: number; open: number } {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const { Manifold, Mesh } = wasm;
    // Unsigned: outside a command nothing orients the shell.
    return { soup, volume: Math.abs(new Manifold(new Mesh(soup)).volume()), open: openEdges(soup) };
}

const patches = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
function netOf(f: Face): RationalBezierBicubicPatchFaceSurface {
    if (f.surface.kind !== 'rational-bezier-bicubic-patch') throw new Error('not a patch');
    return f.surface;
}

const relErr = (got: number, want: number) => Math.abs(got - want) / want;
/** A soup coordinate is a Float32: a few units in its last place. */
const FLOAT32_REL = 2e-7;

/** Every point on the sphere of radius `r` about `c`, to `rel` of `r`. */
function expectOnSphere(points: Iterable<Vector3>, c: Vector3, r: number, rel = 1e-9): number {
    let n = 0;
    for (const p of points) {
        expect(Math.abs(p.distanceTo(c) - r) / r).toBeLessThan(rel);
        n++;
    }
    return n;
}
function soupPoints(soup: MeshGLSoup): Vector3[] {
    const out: Vector3[] = [];
    const v = soup.vertProperties;
    for (let i = 0; i < v.length; i += soup.numProp) out.push(new Vector3(v[i], v[i + 1], v[i + 2]));
    return out;
}

const R = 2;
/** A half circle from pole to pole, one 180° arc. */
const SPHERE: [RZ, Step[]] = [[0, R], [{ to: [0, -R], center: [0, 0] }]];
/** A quarter circle from the pole down to the rim, closed by a flat disc. */
const DOME: [RZ, Step[]] = [[0, R], [{ to: [R, 0], center: [0, 0] }, { to: [0, 0] }]];
/** A full circle off the axis as four quarter arcs (a closed profile face). */
const TORUS: [RZ, Step[]] = [[4, 0], [
    { to: [3, 1], center: [3, 0], ccw: true },
    { to: [2, 0], center: [3, 0], ccw: true },
    { to: [3, -1], center: [3, 0], ccw: true },
    { to: [4, 0], center: [3, 0], ccw: true },
]];
const TORUS_VOLUME = (sweep: number) => Math.PI * 1 * 1 * 3 * sweep; // Pappus
/** A cylinder with a quarter round at its top edge, a flat disc at each end. */
const MIXED: [RZ, Step[]] = [[0, 0], [
    { to: [2, 0] },
    { to: [2, 2] },
    { to: [1, 3], center: [1, 2], ccw: true },
    { to: [0, 3] },
]];
const MIXED_VOLUME = 8 * Math.PI + Math.PI * (5 / 3 + Math.PI / 2);

describe('ADR-028 R4 slice 3 — arc profile edges revolve to exact patches', () => {
    it('a half circle from pole to pole: a sphere of eight patches, two poles, closed, on the sphere', () => {
        for (const axis of [AXIS, SKEW]) {
            const { mesh } = revolveOpen(axis, ...SPHERE, 2 * Math.PI);
            // The 180° arc is cut into two quarter arcs; four stations.
            expect(patches(mesh)).toHaveLength(8);
            expect(mesh.faces.size).toBe(8);
            for (const f of patches(mesh)) {
                expect(mesh.getFaceHalfEdges(f, 'outer')).toHaveLength(3);
                expect(patchPoleSide(netOf(f).controls)).not.toBeNull();
            }
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const { soup, volume, open } = soupOf(mesh);
            expect(open).toBe(0);
            expect(relErr(volume, (4 / 3) * Math.PI * R ** 3)).toBeLessThan(5e-3);
            // Every boundary and interior sample of the soup is on the
            // sphere, to the soup's own Float32 precision (`vertProperties`
            // rounds a coordinate to ~6e-8 of it); the samples themselves
            // are exact, as the fill below shows to 1e-9.
            expect(expectOnSphere(soupPoints(soup), axis.origin, R, FLOAT32_REL)).toBeGreaterThan(50);
            const fill: Vector3[] = [];
            for (const f of patches(mesh)) {
                const t = faceFillTriangles(mesh, f)!;
                for (let i = 0; i < t.length; i += 3) fill.push(new Vector3(t[i], t[i + 1], t[i + 2]));
            }
            expect(expectOnSphere(fill, axis.origin, R)).toBeGreaterThan(50);
            // The patches themselves, at interior parameters.
            for (const f of patches(mesh)) {
                const s = netOf(f);
                const pts: Vector3[] = [];
                for (const u of [0, 0.13, 0.5, 0.91, 1]) for (const v of [0, 0.27, 0.5, 0.77, 1]) {
                    pts.push(pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls: s.controls, weights: s.weights }, u, v));
                }
                expectOnSphere(pts, axis.origin, R);
            }
        }
    });

    it('a hemisphere dome with a disc base: four cap patches and four flat sectors', () => {
        const { mesh } = revolveOpen(AXIS, ...DOME, 2 * Math.PI);
        expect(patches(mesh)).toHaveLength(4);
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(4);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const { soup, volume, open } = soupOf(mesh);
        expect(open).toBe(0);
        expect(relErr(volume, (2 / 3) * Math.PI * R ** 3)).toBeLessThan(5e-3);
        expectOnSphere(soupPoints(soup).filter((p) => p.z > 1e-6), AXIS.origin, R, FLOAT32_REL);
    });

    it('a torus from a circle face of four arcs: sixteen patches, by Pappus, in a skew frame too', () => {
        for (const axis of [AXIS, SKEW]) {
            const { mesh } = revolveFace(axis, ...TORUS, 2 * Math.PI);
            expect(patches(mesh)).toHaveLength(16);
            expect(mesh.faces.size).toBe(16);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupOf(mesh);
            expect(open).toBe(0);
            expect(relErr(volume, TORUS_VOLUME(2 * Math.PI))).toBeLessThan(5e-3);
            // Every meridian and round side is an arc on the torus.
            const { e, d } = frame(axis);
            void e;
            for (const h of mesh.halfEdges.values()) {
                expect(h.curve.type).toBe('arc');
                const arc = h.curve as ArcCurve;
                for (const t of [0, 0.3, 0.7, 1]) {
                    const p = pointOnArc(arc, t).sub(axis.origin);
                    const z = p.dot(d);
                    const r = p.addScaledVector(d, -z).length();
                    expect(Math.hypot(r - 3, z)).toBeCloseTo(1, 9);
                }
            }
        }
    });

    for (const [label, sweep] of [['90°', Math.PI / 2], ['270°', 1.5 * Math.PI]] as const) {
        it(`a partial ${label} torus: patches between two flat caps whose edges are the arcs`, () => {
            const { mesh, stations } = revolveFace(AXIS, ...TORUS, sweep);
            expect(patches(mesh)).toHaveLength(4 * stations);
            const caps = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar');
            expect(caps).toHaveLength(2);
            for (const cap of caps) expect(mesh.getFaceHalfEdges(cap, 'outer').every((h) => h.curve.type === 'arc')).toBe(true);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupOf(mesh);
            expect(open).toBe(0);
            expect(relErr(volume, TORUS_VOLUME(sweep))).toBeLessThan(5e-3);
        });
    }

    it('a cylinder with a quarter round on its top edge: ruled walls and patches share their rim', () => {
        for (const axis of [AXIS, SKEW]) {
            const { mesh } = revolveOpen(axis, ...MIXED, 2 * Math.PI);
            expect(patches(mesh)).toHaveLength(4);
            expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled')).toHaveLength(4);
            expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(8);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupOf(mesh);
            expect(open).toBe(0);
            expect(relErr(volume, MIXED_VOLUME)).toBeLessThan(5e-3);
        }
    });

    it('an ellipse profile: a spheroid, every sample on it', () => {
        // Half an ellipse, semi-axes 1.5 (r) and 2.5 (z), pole to pole.
        const steps: Step[] = [{ to: [0, -2.5], center: [0, 0], ellipse: [1.5, 2.5] }];
        const { mesh } = revolveOpen(AXIS, [0, 2.5], steps, 2 * Math.PI);
        expect(patches(mesh)).toHaveLength(8);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        const { soup, volume, open } = soupOf(mesh);
        expect(open).toBe(0);
        expect(relErr(volume, (4 / 3) * Math.PI * 1.5 * 1.5 * 2.5)).toBeLessThan(5e-3);
        for (const p of soupPoints(soup)) {
            expect(Math.abs(Math.hypot(p.x / 1.5, p.y / 1.5, p.z / 2.5) - 1)).toBeLessThan(FLOAT32_REL);
        }
        for (const f of patches(mesh)) {
            const t = faceFillTriangles(mesh, f)!;
            for (let i = 0; i < t.length; i += 3) {
                expect(Math.abs(Math.hypot(t[i] / 1.5, t[i + 1] / 1.5, t[i + 2] / 2.5) - 1)).toBeLessThan(1e-9);
            }
        }
        // Its meridians are ellipses turned to each station.
        expect([...mesh.halfEdges.values()].filter((h) => h.curve.type === 'ellipse').length).toBe(2 * 8);
        for (const h of mesh.halfEdges.values()) {
            if (h.curve.type !== 'ellipse') continue;
            for (const t of [0.25, 0.5]) {
                const p = pointOnEllipse(h.curve, t);
                expect(Math.abs(Math.hypot(p.x / 1.5, p.y / 1.5, p.z / 2.5) - 1)).toBeLessThan(1e-9);
            }
        }
    });

    it('save and load are byte for byte, in a skew, off-origin frame', () => {
        for (const build of [() => revolveOpen(SKEW, ...SPHERE, 2 * Math.PI).mesh, () => revolveFace(SKEW, ...TORUS, 1.5 * Math.PI).mesh, () => revolveOpen(SKEW, ...MIXED, 2 * Math.PI).mesh]) {
            const mesh = build();
            const saved = JSON.stringify(meshToJSON(mesh));
            const back = new HalfEdgeMesh();
            meshFromJSON(back, JSON.parse(saved));
            expect(JSON.stringify(meshToJSON(back))).toBe(saved);
            expect(validateMesh(back, undefined, { expectClosed: true })).toEqual([]);
            expect(soupOf(back).open).toBe(0);
        }
    });

    it('a pick lands on the sphere, the viewport fill is the sphere, and its normals are smooth', () => {
        const { mesh } = revolveOpen(AXIS, ...SPHERE, 2 * Math.PI);
        // A ray down onto the sphere off its pole, and one through the pole.
        const rays: Array<[Vector3, Vector3]> = [
            [new Vector3(0.7, 0.4, 10), new Vector3(0, 0, -1)],
            [new Vector3(0, 0, 10), new Vector3(0, 0, -1)], // through the pole
            [new Vector3(10, 0.3, -0.2), new Vector3(-1, 0, 0)],
        ];
        for (const [origin, dir] of rays) {
            const ray = new Ray(origin, dir);
            const out = new Vector3();
            const hits: Vector3[] = [];
            for (const f of patches(mesh)) if (raycastFace(f, mesh.getFaceVertices(f), ray, out)) hits.push(out.clone());
            expect(hits.length).toBeGreaterThanOrEqual(1);
            const near = hits.sort((a, b) => a.distanceTo(origin) - b.distanceTo(origin))[0];
            expect(Math.abs(near.length() - R)).toBeLessThan(1e-6);
        }
        let area = 0;
        for (const f of patches(mesh)) {
            const t = faceFillTriangles(mesh, f);
            expect(t).not.toBeNull();
            for (let i = 0; i < t!.length; i += 9) {
                const a = new Vector3(t![i], t![i + 1], t![i + 2]);
                const b = new Vector3(t![i + 3], t![i + 4], t![i + 5]);
                const c = new Vector3(t![i + 6], t![i + 7], t![i + 8]);
                for (const p of [a, b, c]) expect(Math.abs(p.length() - R)).toBeLessThan(1e-9);
                area += b.sub(a).cross(c.sub(a)).length() / 2;
            }
            // The viewport strip: every normal is the sphere's, outward.
            const strip = tessellateRationalBezierBicubicPatchFace(f)!;
            for (let k = 0; k < strip.positions.length; k += 3) {
                const p = new Vector3(strip.positions[k], strip.positions[k + 1], strip.positions[k + 2]);
                const n = new Vector3(strip.normals[k], strip.normals[k + 1], strip.normals[k + 2]);
                expect(n.dot(p.normalize())).toBeGreaterThan(1 - 1e-9);
            }
        }
        expect(relErr(area, 4 * Math.PI * R * R)).toBeLessThan(5e-3);
    });

    it('a box through the sphere: the BSP difference is valid and closed', () => {
        const { mesh } = revolveOpen(AXIS, ...SPHERE, 2 * Math.PI);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(-0.5, -0.5, -3), max: new Vector3(0.5, 0.5, 3) });
        // The BSP tree of a convex soup is a chain, so this costs n² in the
        // patch triangles (~7.7k at the Boolean's cell budget): ~6 s. The
        // §G re-fit run (`refitCurvedFaces`) passes the same checks and is
        // left out for the time.
        {
            const r = meshDifference(mesh, box);
            expect(r.ok).toBe(true);
            if (!r.ok) return;
            expect(validateMesh(r.mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupOf(r.mesh);
            expect(open).toBe(0);
            // The sphere less the square column through it: each slice z is
            // the disc of radius √(R² − z²) less the square |x|, |y| ≤ ½.
            const n = 4000;
            let column = 0;
            for (let i = 0; i < n; i++) {
                const z = -R + ((i + 0.5) / n) * 2 * R;
                const rr = Math.sqrt(R * R - z * z);
                const a = 0.5;
                const slice = rr <= a ? Math.PI * rr * rr : rr >= a * Math.SQRT2 ? 4 * a * a
                    : Math.PI * rr * rr - 4 * (rr * rr * Math.acos(a / rr) - a * Math.sqrt(rr * rr - a * a));
                column += slice * (2 * R / n);
            }
            const exact = (4 / 3) * Math.PI * R ** 3 - column;
            expect(relErr(volume, exact)).toBeLessThan(1e-2);
        }
    }, 120_000);

    it('a profile vertex moved on a revolve with patches: the record re-fits (slice 5), rims and nets follow', () => {
        // Until ADR-028 R4 slice 5 this demoted the record; the nets are
        // now re-derived from the moved profile (RevolutionRecordPatches.test.ts).
        const mesh = new HalfEdgeMesh();
        const c = chain(AXIS, ...MIXED);
        const sp = splitProfileSegments(c.points, c.curves, false, Math.PI / 2);
        const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
        const cmds = new MeshHistory();
        const sweep = 2 * Math.PI;
        const stations = revolveStations(sweep);
        cmds.execute(new SnapshotCommand(mesh, () => {
            const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, stations, sweep);
            exactRevolutionWalls(mesh, sideFaces, AXIS, sweep / stations, segmentsOf(sp.points, sp.curves));
            expect(recordRevolve(mesh, sp.points, AXIS, stations, sweep)).not.toBeNull();
        }, 'Revolve'));
        expect(mesh.records.revolutions.size).toBe(1);
        const rec = [...mesh.records.revolutions.values()][0];
        // The corner between the cylinder and the quarter round, on ring 0.
        const corner = mesh.vertices.get(rec.rings[0][2])!;
        const saved = JSON.stringify(meshToJSON(mesh));
        cmds.execute(new SnapshotCommand(mesh, () => { corner.position.add(new Vector3(0.3, 0, 0)); }, 'Move'));
        expect(mesh.records.revolutions.size).toBe(1);
        // Every ring's corner followed it out to r = 2.3.
        for (const ring of rec.rings) expect(Math.hypot(mesh.vertices.get(ring[2])!.position.x, mesh.vertices.get(ring[2])!.position.y)).toBeCloseTo(2.3, 12);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(soupOf(mesh).open).toBe(0);
        // The quarter round's patches are on the torus its moved arc sweeps.
        const quarter = [...mesh.halfEdges.values()].find((h) => h.curve.type === 'arc' && Math.abs((h.curve as ArcCurve).normal.z) < 0.5)!.curve as ArcCurve;
        const foot = Math.hypot(quarter.center.x, quarter.center.y);
        for (const f of patches(mesh)) {
            const s = netOf(f);
            for (const u of [0.2, 0.7]) for (const v of [0.3, 0.6]) {
                const p = pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls: s.controls, weights: s.weights }, u, v);
                expect(Math.abs(Math.hypot(Math.hypot(p.x, p.y) - foot, p.z - quarter.center.z) - quarter.radius)).toBeLessThan(1e-9);
            }
        }
        cmds.undo();
        expect(JSON.stringify(meshToJSON(mesh))).toBe(saved);
        expect(mesh.records.revolutions.size).toBe(1);
    });

    it('a profile cut and read the way the tool does: arcs over a quarter-turn split, crossings proven absent', () => {
        const c = chain(AXIS, ...SPHERE);
        const sp = splitProfileSegments(c.points, c.curves, false, Math.PI / 2);
        expect(sp.points).toHaveLength(3);
        expect(sp.source).toEqual([0, -1, 1]);
        expect(sp.points[1].distanceTo(new Vector3(R, 0, 0))).toBeLessThan(1e-12);
        for (const curve of sp.curves) expect(Math.abs((curve as ArcCurve).sweepAngle)).toBeCloseTo(Math.PI / 2, 12);
        // A meridian profile with arcs is proven simple; a half circle
        // bowed back over itself (a lens folded on the axis side) is not.
        expect(revolveMeridianIsSimple(sp.points, AXIS, false, sp.curves)).toBe(true);
        const t = chain(AXIS, ...TORUS);
        t.points.pop();
        expect(revolveMeridianIsSimple(t.points, AXIS, true, t.curves)).toBe(true);
        // A circle about a center ON the axis crosses it.
        const across = chain(AXIS, [1, 0], [{ to: [-1, 0], center: [0, 0], ccw: true }, { to: [1, 0] }]);
        expect(profileArcMeetsAxis(across.points, across.curves, AXIS)).toBe(true);
        expect(profileArcMeetsAxis(sp.points, sp.curves, AXIS)).toBe(false);
    });
});

/**
 * ADR-028 R4 — BSP Booleans on revolved patch walls. Each operand is
 * oriented outward first, as the tool's command boundary leaves it (a
 * bare `revolveOpen` of a profile drawn out from the axis is inside out,
 * and a Boolean refuses that as `open-result`). Each result's soup has
 * every edge on exactly two triangles, manifold-3d takes it, and its
 * volume is the closed form's to 0.5%.
 */
describe('ADR-028 R4 — BSP Booleans on revolved patch walls', () => {
    const box = (min: [number, number, number], max: [number, number, number]) => {
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(...min), max: new Vector3(...max) });
        return b;
    };
    /** `solid` less `cutter`, checked; the re-fit run when `refit`. */
    function cut(solid: HalfEdgeMesh, cutter: HalfEdgeMesh, want: number, refit = false): void {
        normalizeShellOrientation(solid);
        const report = emptyRefitReport();
        const r = meshDifference(solid, cutter, refit ? { refitCurvedFaces: true, refitReport: report } : {});
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { volume, open } = soupOf(r.mesh); // manifold-3d throws on a soup it refuses
        expect(open).toBe(0);
        expect(relErr(volume, want)).toBeLessThan(5e-3);
    }
    /** A half circle pole to pole turned a quarter-turn: two patches between two flat half discs. */
    const quarterSphere = () => revolveOpen(AXIS, ...SPHERE, Math.PI / 2).mesh;
    const QUARTER = (4 / 3) * Math.PI * R ** 3 / 4;
    /** A quarter of the slice of the sphere between heights `a` and `b`. */
    const slice = (a: number, b: number) => (Math.PI / 4) * (R * R * (b - a) - (b ** 3 - a ** 3) / 3);

    // The slab's plane crosses each half disc right beside the patch's
    // rim, where the BSP leaves thin triangles a corner of which is a
    // tenth of a millimeter off the line of the others. The merge folded
    // them into the patch's facets as if they were straight, and the
    // facet came back with a spike along its own boundary that the soup
    // could not triangulate (three edges on one triangle; manifold-3d
    // refused it).
    it('a quarter sphere less a slab across it: the cut meets the flat caps beside the patches', () => {
        cut(quarterSphere(), box([-5, -5, -0.3], [5, 5, 0.4]), QUARTER - slice(-0.3, 0.4));
    });
    it('… and the re-fit run of it', () => {
        cut(quarterSphere(), box([-5, -5, -0.3], [5, 5, 0.4]), QUARTER - slice(-0.3, 0.4), true);
    });

    // Near a pole the patch's cells along a row lean by less than the
    // merge's orientation filter, so the merge fuses them; two fused faces
    // then share a run of edges that bends by a hair, and each fanned
    // across it: the chord's four triangles were a fin.
    it('a quarter sphere less its bottom: no fin where merged facets meet', () => {
        cut(quarterSphere(), box([-5, -5, -5], [5, 5, -1.5]), QUARTER - slice(-R, -1.5));
    });
    it('a quarter sphere less a slice near its top: no fin where merged facets meet', () => {
        cut(quarterSphere(), box([-5, -5, 1.0], [5, 5, 1.3]), QUARTER - slice(1.0, 1.3));
    });
    it('a quarter torus assembled again from its own BSP soup, merged: no fin along a patch row', () => {
        const { mesh } = revolveFace(AXIS, ...TORUS, Math.PI / 2);
        normalizeShellOrientation(mesh);
        const merged = assembleBrep(tessellateMeshForBsp(mesh, 'A'), { retagSurfaces: true });
        expect(validateMesh(merged, '+1', { expectClosed: true })).toEqual([]);
        const { volume, open } = soupOf(merged);
        expect(open).toBe(0);
        expect(relErr(volume, TORUS_VOLUME(Math.PI / 2))).toBeLessThan(5e-3);
    });

    // The cylinder's wall fixes the samples along the round's lower rim
    // (64 a quarter-turn, the strip's density cap at the Boolean chord).
    // The patch took a cell line at each, ~2k triangles a patch and 9.2k
    // in the operand: a BSP tree a chain that deep overflowed the call
    // stack, and ~25 s once it did not. It now takes as many of them as
    // its own budget asks for.
    const notch = () => box([1.5, -0.3, 0.5], [2.5, 0.3, 1.5]);
    /** The notch's part inside the cylinder of radius 2: `∫ (√(4 − y²) − 1.5) dy` over |y| ≤ 0.3, one high. */
    const NOTCH = (() => {
        const F = (y: number) => (y * Math.sqrt(4 - y * y)) / 2 + 2 * Math.asin(y / 2);
        return F(0.3) - F(-0.3) - 1.5 * 0.6;
    })();
    it('the cylinder with a quarter round, notched below the round: the patch takes its own count of the wall\'s samples', () => {
        const { mesh } = revolveOpen(AXIS, ...MIXED, 2 * Math.PI);
        const polys = tessellateMeshForBsp(mesh, 'A');
        const onPatches = polys.filter((p) => p.sourceFace?.sourceKind === 'rational-bezier-bicubic-patch').length;
        // Four patches; at a line per wall sample it was 8184.
        expect(onPatches).toBeLessThan(4 * 900);
        cut(mesh, notch(), MIXED_VOLUME - NOTCH);
    });
    it('… and the re-fit run of it', () => {
        cut(revolveOpen(AXIS, ...MIXED, 2 * Math.PI).mesh, notch(), MIXED_VOLUME - NOTCH, true);
    });
});

