/**
 * ADR-028 R4 slice 4 — a cubic Bézier profile edge revolves to an exact
 * surface. A cubic in the meridian plane turned through a station (a
 * rational quadratic arc of at most a quarter-turn) is a rational patch of
 * degree 3 × 2; raised to degree 3 round the axis it is a
 * `rational-bezier-bicubic-patch`, exactly the surface of revolution. The
 * cubic is cut (de Casteljau, at even parameters) into as many pieces as
 * its control polygon turns quarter-turns. An end on the axis is a patch
 * with a collapsed row, as an arc's is (slice 3).
 *
 * The profiles here put their controls at even heights, so the height is
 * linear in the curve's parameter and the radius the surface must have at
 * any height is read off the curve in closed form.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import {
    exactRevolutionWalls,
    profileArcMeetsAxis,
    revolveCurveRefusal,
    revolveMeridianIsSimple,
    revolveStations,
    splitFaceProfile,
} from './RevolveExact';
import {
    patchPoleSide,
    pointOnProfileCurve,
    profileCurveTurn,
    splitProfileSegments,
    type ProfileCurve,
    type ProfileSegment,
} from './RevolvePatch';
import { halfEdgeToMeshGL, type MeshGLSoup } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import type { BezierCurve, RationalBezierCubic } from './EdgeCurve';
import type { RationalBezierBicubicPatchFaceSurface } from './FaceSurface';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { faceFillTriangles } from './FaceFillTriangles';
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
/** A point's height along the axis and distance from it. */
function rzOf(axis: Axis, p: Vector3): { r: number; z: number } {
    const { d } = frame(axis);
    const q = p.clone().sub(axis.origin);
    const z = q.dot(d);
    return { r: q.addScaledVector(d, -z).length(), z };
}

/** The cubic Bézier through four `(r, z)` controls, placed about `axis`. */
function cubic(axis: Axis, c: readonly RZ[]): BezierCurve {
    return { type: 'bezier-cubic', controls: [at(axis, c[0]), at(axis, c[1]), at(axis, c[2]), at(axis, c[3])] };
}
/** The `(r, z)` of the plane cubic at `t`. */
function cubicRZ(c: readonly RZ[], t: number): { r: number; z: number } {
    const s = 1 - t;
    const b = [s * s * s, 3 * s * s * t, 3 * s * t * t, t * t * t];
    return { r: b.reduce((a, w, i) => a + w * c[i][0], 0), z: b.reduce((a, w, i) => a + w * c[i][1], 0) };
}
/** `π ∫ r² dz` along a plane cubic (signed by its run in `z`), by Simpson's rule. */
function cubicDisc(c: readonly RZ[], n = 2000): number {
    const f = (t: number) => {
        const { r } = cubicRZ(c, t);
        const h = 1e-6;
        const dz = (cubicRZ(c, Math.min(1, t + h)).z - cubicRZ(c, Math.max(0, t - h)).z) / (Math.min(1, t + h) - Math.max(0, t - h));
        return r * r * dz;
    };
    let s = f(0) + f(1);
    for (let i = 1; i < n; i++) s += (i % 2 ? 4 : 2) * f(i / n);
    return Math.PI * s / (3 * n);
}

/**
 * A vase: a base disc, a wall that is one cubic Bézier swelling out and
 * back in, and a top disc. Its controls stand at even heights.
 */
const VASE_WALL: RZ[] = [[1, 0], [2.2, 1], [0.2, 2], [0.8, 3]];
/** The vase as an open profile from the bottom pole to the top pole. */
const VASE: { points: RZ[]; curve: number } = { points: [[0, 0], [1, 0], [0.8, 3], [0, 3]], curve: 1 };
/** A Bézier from pole to pole whose ends are not square to the axis: two cone points. */
const SPINDLE: RZ[] = [[0, 2], [2, 2 / 3], [2, -2 / 3], [0, -2]];
/** Its volume: `r = 6t(1 − t)`, `z = 2 − 4t`, so `π ∫ r² |dz| = 144π / 30`. */
const SPINDLE_VOLUME = 144 * Math.PI / 30;

type Chain = { points: Vector3[]; curves: (ProfileCurve | null)[] };
function vaseChain(axis: Axis): Chain {
    return {
        points: VASE.points.map((p) => at(axis, p)),
        curves: VASE.points.slice(1).map((_, k) => (k === VASE.curve ? cubic(axis, VASE_WALL) : null)),
    };
}

const segmentsOf = (points: Vector3[], curves: (ProfileCurve | null)[]): ProfileSegment[] =>
    curves.map((curve, k) => ({ a: points[k], b: points[(k + 1) % points.length], curve }));

/** An open profile revolved the way the tool does it: split, revolved, made exact. */
function revolveOpen(axis: Axis, c: Chain, sweep: number) {
    const mesh = new HalfEdgeMesh();
    const sp = splitProfileSegments(c.points, c.curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveOpenProfile(mesh, verts, axis, stations, sweep);
    const made = exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segmentsOf(sp.points, sp.curves));
    return { mesh, made, stations, profile: sp };
}

/**
 * A profile face: a ring section off the axis whose outer side is a cubic
 * Bézier bulging away from it, `(1, 0) → (2, 0) ⌒ (2, 3) → (1, 3)`.
 */
const BULGE: RZ[] = [[2, 0], [3.5, 1], [3.5, 2], [2, 3]];
function revolveBulgeFace(axis: Axis, sweep: number) {
    const mesh = new HalfEdgeMesh();
    const corners: RZ[] = [[1, 0], [2, 0], [2, 3], [1, 3]];
    const v0 = mesh.addVertex(at(axis, corners[0]));
    let prev = v0;
    for (let i = 1; i < corners.length; i++) prev = mesh.makeEdgeVertex(prev, at(axis, corners[i])).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    expect(face).toBeTruthy();
    const a = at(axis, [2, 0]), b = at(axis, [2, 3]);
    const h = mesh.getFaceHalfEdges(face, 'outer').find((x) =>
        (x.twin!.vertex.position.distanceTo(a) < 1e-9 && x.vertex.position.distanceTo(b) < 1e-9)
        || (x.twin!.vertex.position.distanceTo(b) < 1e-9 && x.vertex.position.distanceTo(a) < 1e-9))!;
    h.curve = cubic(axis, BULGE);
    h.twin!.curve = h.curve;
    const segs = splitFaceProfile(mesh, face, Math.PI / 2);
    const stations = revolveStations(sweep);
    const { sideFaces } = revolveProfileFaceted(mesh, face, axis, stations, sweep);
    const made = exactRevolutionWalls(mesh, sideFaces, axis, sweep / stations, segs);
    return { mesh, made, stations, segs };
}
/**
 * The bulge's volume over `sweep`, by Pappus: `sweep · ∫∫ r dA`, and by
 * Green `∫∫ r dr dz = ∮ r²/2 dz`: the cubic up from z 0 to 3, then the
 * line r = 1 back down (the other two sides are flat in z).
 */
function bulgeVolume(sweep: number): number {
    const outer = cubicDisc(BULGE) / (2 * Math.PI); // ∫ r²/2 dz along the cubic
    const inner = (1 * 1) / 2 * -3;
    return sweep * (outer + inner);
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
function soupOf(mesh: HalfEdgeMesh): { soup: MeshGLSoup; volume: number; open: number } {
    const soup = halfEdgeToMeshGL(mesh, 1);
    const { Manifold, Mesh } = wasm;
    return { soup, volume: Math.abs(new Manifold(new Mesh(soup)).volume()), open: openEdges(soup) };
}

const patches = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
function netOf(f: Face): RationalBezierBicubicPatchFaceSurface {
    if (f.surface.kind !== 'rational-bezier-bicubic-patch') throw new Error('not a patch');
    return f.surface;
}
const relErr = (got: number, want: number) => Math.abs(got - want) / want;

/** Points of every patch: its net at interior parameters, and its viewport fill. */
function patchPoints(mesh: HalfEdgeMesh): Vector3[] {
    const pts: Vector3[] = [];
    for (const f of patches(mesh)) {
        const s = netOf(f);
        for (const u of [0, 0.13, 0.5, 0.91, 1]) for (const v of [0, 0.27, 0.5, 0.77, 1]) {
            pts.push(pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls: s.controls, weights: s.weights }, u, v));
        }
        const t = faceFillTriangles(mesh, f)!;
        expect(t).not.toBeNull();
        for (let i = 0; i < t.length; i += 3) pts.push(new Vector3(t[i], t[i + 1], t[i + 2]));
    }
    return pts;
}

/**
 * Every point is on the surface the plane cubic `c` sweeps about `axis`:
 * its controls stand at even heights, so the curve's parameter at a height
 * is linear in it, and the radius there is the curve's, to 1e-9.
 */
function expectOnRevolvedCubic(axis: Axis, c: readonly RZ[], points: readonly Vector3[]): void {
    const z0 = c[0][1], z3 = c[3][1];
    for (const p of points) {
        const { r, z } = rzOf(axis, p);
        const t = (z - z0) / (z3 - z0);
        expect(t).toBeGreaterThan(-1e-9);
        expect(t).toBeLessThan(1 + 1e-9);
        expect(Math.abs(r - cubicRZ(c, Math.min(1, Math.max(0, t))).r)).toBeLessThan(1e-9);
    }
}

describe('ADR-028 R4 slice 4 — a cubic Bézier profile edge revolves to exact patches', () => {
    it('a vase (a wire: base, a Bézier wall, top) turned 360°: closed, by quadrature, on its surface', () => {
        // The wall's control polygon turns ~208°, so it is cut in three
        // pieces; four stations.
        expect(profileCurveTurn(cubic(AXIS, VASE_WALL))).toBeGreaterThan(Math.PI);
        for (const axis of [AXIS, SKEW]) {
            const { mesh, profile } = revolveOpen(axis, vaseChain(axis), 2 * Math.PI);
            expect(profile.points).toHaveLength(6);
            expect(profile.curves.filter((c) => c?.type === 'bezier-cubic')).toHaveLength(3);
            expect(patches(mesh)).toHaveLength(12);
            // Base and top: four flat sectors each.
            expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(8);
            expect(mesh.faces.size).toBe(20);
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupOf(mesh);
            expect(open).toBe(0);
            expect(relErr(volume, cubicDisc(VASE_WALL))).toBeLessThan(5e-3);
            expectOnRevolvedCubic(axis, VASE_WALL, patchPoints(mesh));
            // Its meridians are the cubic's pieces turned to each station.
            const meridians = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'bezier-cubic');
            expect(meridians).toHaveLength(2 * 3 * 4);
            expectOnRevolvedCubic(axis, VASE_WALL, meridians.flatMap((h) =>
                [0.2, 0.5, 0.8].map((t) => pointOnProfileCurve(h.curve as BezierCurve, t))));
            expect(revolveMeridianIsSimple(profile.points, axis, false, profile.curves)).toBe(true);
        }
    });

    for (const [label, sweep] of [['90°', Math.PI / 2], ['270°', 1.5 * Math.PI]] as const) {
        it(`a Bézier-sided face turned ${label}: patches between flat caps that carry the Bézier, by Pappus`, () => {
            for (const axis of [AXIS, SKEW]) {
                const { mesh, stations, segs } = revolveBulgeFace(axis, sweep);
                // The bulge's polygon turns ~113°: two pieces on the face.
                expect(segs.filter((g) => g.curve?.type === 'bezier-cubic')).toHaveLength(2);
                expect(patches(mesh)).toHaveLength(2 * stations);
                const caps = [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar');
                expect(caps).toHaveLength(2);
                for (const cap of caps) {
                    expect(mesh.getFaceHalfEdges(cap, 'outer').filter((h) => h.curve.type === 'bezier-cubic')).toHaveLength(2);
                }
                expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
                const { volume, open } = soupOf(mesh);
                expect(open).toBe(0);
                expect(relErr(volume, bulgeVolume(sweep))).toBeLessThan(5e-3);
                expectOnRevolvedCubic(axis, BULGE, patchPoints(mesh));
            }
        });
    }

    it('a Bézier from pole to pole whose ends are slanted: two cone points, each a collapsed patch row', () => {
        for (const axis of [AXIS, SKEW]) {
            const c: Chain = { points: [at(axis, SPINDLE[0]), at(axis, SPINDLE[3])], curves: [cubic(axis, SPINDLE)] };
            const { mesh, profile } = revolveOpen(axis, c, 2 * Math.PI);
            // Its polygon turns ~113°: two pieces, each ending on a pole.
            expect(profile.points).toHaveLength(3);
            expect(patches(mesh)).toHaveLength(8);
            expect(mesh.faces.size).toBe(8);
            for (const f of patches(mesh)) {
                expect(mesh.getFaceHalfEdges(f, 'outer')).toHaveLength(3);
                expect(patchPoleSide(netOf(f).controls)).not.toBeNull();
            }
            expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
            const { volume, open } = soupOf(mesh);
            expect(open).toBe(0);
            expect(relErr(volume, SPINDLE_VOLUME)).toBeLessThan(5e-3);
            expectOnRevolvedCubic(axis, SPINDLE, patchPoints(mesh));
        }
    });

    it('a rational cubic profile edge: each patch is its meridian turned, exactly', () => {
        const axis = SKEW;
        const rz: RZ[] = [[0, 2], [2.5, 1], [1.5, -1], [0, -2]];
        const curve: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [at(axis, rz[0]), at(axis, rz[1]), at(axis, rz[2]), at(axis, rz[3])],
            weights: [1, 2, 0.5, 1],
        };
        expect(revolveCurveRefusal([curve])).toBeNull();
        const { mesh } = revolveOpen(axis, { points: [curve.controls[0].clone(), curve.controls[3].clone()], curves: [curve] }, 2 * Math.PI);
        expect(patches(mesh).length).toBeGreaterThanOrEqual(4);
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(soupOf(mesh).open).toBe(0);
        // The surface at (u, v) is the meridian at v turned round the axis:
        // same height and radius as the side curve there.
        for (const f of patches(mesh)) {
            const side = mesh.getFaceHalfEdges(f, 'outer').find((h) => h.curve.type === 'rational-bezier-cubic')!;
            const m = side.curve as RationalBezierCubic;
            const s = netOf(f);
            for (const u of [0.1, 0.5, 0.9]) for (const v of [0.2, 0.5, 0.8]) {
                const p = rzOf(axis, pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls: s.controls, weights: s.weights }, u, v));
                const err = Math.min(...[v, 1 - v].map((t) => {
                    const q = rzOf(axis, pointOnProfileCurve(m, t));
                    return Math.hypot(q.r - p.r, q.z - p.z);
                }));
                expect(err).toBeLessThan(1e-9);
            }
        }
    });

    it('save and load are byte for byte, in a skew, off-origin frame', () => {
        const builds = [
            () => revolveOpen(SKEW, vaseChain(SKEW), 2 * Math.PI).mesh,
            () => revolveBulgeFace(SKEW, 1.5 * Math.PI).mesh,
            () => revolveOpen(SKEW, { points: [at(SKEW, SPINDLE[0]), at(SKEW, SPINDLE[3])], curves: [cubic(SKEW, SPINDLE)] }, 2 * Math.PI).mesh,
        ];
        for (const build of builds) {
            const mesh = build();
            const saved = JSON.stringify(meshToJSON(mesh));
            const back = new HalfEdgeMesh();
            meshFromJSON(back, JSON.parse(saved));
            expect(JSON.stringify(meshToJSON(back))).toBe(saved);
            expect(validateMesh(back, undefined, { expectClosed: true })).toEqual([]);
            expect(soupOf(back).open).toBe(0);
        }
    });

    it('a profile vertex moved on a revolve with Bézier patches: the record re-fits (slice 5), the nets follow', () => {
        // Until ADR-028 R4 slice 5 this demoted the record; the nets are
        // now re-derived from the moved profile (RevolutionRecordPatches.test.ts).
        const mesh = new HalfEdgeMesh();
        const c = vaseChain(AXIS);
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
        // A cut between two pieces of the Bézier wall, on ring 0.
        const cut = mesh.vertices.get(rec.rings[0][2])!;
        const saved = JSON.stringify(meshToJSON(mesh));
        cmds.execute(new SnapshotCommand(mesh, () => { cut.position.add(new Vector3(0.2, 0, 0)); }, 'Move'));
        expect(mesh.records.revolutions.size).toBe(1);
        const r = Math.hypot(cut.position.x, cut.position.y);
        for (const ring of rec.rings) {
            const p = mesh.vertices.get(ring[2])!.position;
            expect(Math.hypot(p.x, p.y)).toBeCloseTo(r, 12);
        }
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        expect(soupOf(mesh).open).toBe(0);
        // Each patch is its meridian side turned: same height and radius.
        for (const f of patches(mesh)) {
            const side = mesh.getFaceHalfEdges(f, 'outer').find((h) => h.curve.type === 'bezier-cubic')!;
            const m = side.curve as BezierCurve;
            const s = netOf(f);
            for (const u of [0.1, 0.5, 0.9]) for (const v of [0.2, 0.5, 0.8]) {
                const p = rzOf(AXIS, pointOnRationalBezierBicubic({ type: 'rational-bezier-bicubic', controls: s.controls, weights: s.weights }, u, v));
                const err = Math.min(...[v, 1 - v].map((t) => {
                    const q = rzOf(AXIS, pointOnProfileCurve(m, t));
                    return Math.hypot(q.r - p.r, q.z - p.z);
                }));
                expect(err).toBeLessThan(1e-9);
            }
        }
        cmds.undo();
        expect(JSON.stringify(meshToJSON(mesh))).toBe(saved);
        expect(mesh.records.revolutions.size).toBe(1);
    });

    it('a profile read the way the tool does: a Bézier the axis meets between its ends is caught, higher degrees refused', () => {
        // An S whose middle crosses the axis.
        const across = cubic(AXIS, [[1, 0], [-2, 1], [-2, 2], [1, 3]]);
        expect(profileArcMeetsAxis([at(AXIS, [1, 0]), at(AXIS, [1, 3])], [across], AXIS)).toBe(true);
        const c = vaseChain(AXIS);
        expect(profileArcMeetsAxis(c.points, c.curves, AXIS)).toBe(false);
        // A meridian folded back over itself is not proven simple.
        const fold = cubic(AXIS, [[1, 0], [3, 4], [3, -1], [1, 3]]);
        expect(revolveMeridianIsSimple([at(AXIS, [1, 0]), at(AXIS, [1, 3]), at(AXIS, [0.5, 1.5])], AXIS, true, [fold, null, null])).toBe(false);
        expect(revolveCurveRefusal([{ type: 'bezier-general', controls: [0, 1, 2, 3, 4].map((k) => at(AXIS, [1 + (k % 2), k])) }]))
            .toMatch(/degree above 3/);
        expect(revolveCurveRefusal([{ ...cubic(AXIS, VASE_WALL), type: 'rational-bezier-cubic', weights: [1, -1, 1, 1] }]))
            .toMatch(/not positive/);
    });
});
