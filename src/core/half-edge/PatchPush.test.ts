/**
 * Push of one piece of a sphere or torus.
 *
 * Ground truth: the piece lands on the offset sphere or torus, every wall
 * is flat or a cone, and the volume gained is the shell between the
 * piece and its copy (closed form, measured on the tessellation to
 * 0.1 % of the solid).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { revolveOpenProfile, revolveProfileFaceted } from './Revolve';
import { exactRevolutionWalls, revolveStations, splitFaceProfile } from './RevolveExact';
import { splitProfileSegments, type ProfileCurve } from './RevolvePatch';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { pointOnRationalBezierBicubic } from '../math/RationalBezierSurfaceMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { normalizeShellOrientation } from '../commands/ShellOrientationNormalizer';
import { patchPushRange, pushablePatchFrame, pushPatch, PatchPushRejection } from './PatchPush';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

type RZ = readonly [number, number];
/** A profile step: straight to `to`, or along the circle about `center` (counter-clockwise in `(r, z)` when `ccw`). */
type Step = { to: RZ; center?: RZ; ccw?: boolean };
const at = ([r, z]: RZ) => new Vector3(r, 0, z);
const AXIS = { origin: new Vector3(), direction: new Vector3(0, 0, 1) };

function curveOf(from: RZ, s: Step): ProfileCurve | null {
    if (!s.center) return null;
    const [cr, cz] = s.center;
    const t0 = Math.atan2(from[1] - cz, from[0] - cr);
    const t1 = Math.atan2(s.to[1] - cz, s.to[0] - cr);
    let sweep = t1 - t0;
    if (s.ccw) { while (sweep <= 0) sweep += 2 * Math.PI; } else { while (sweep >= 0) sweep -= 2 * Math.PI; }
    return normalizeArcBasis({
        type: 'arc', center: at(s.center), normal: new Vector3(0, -1, 0), radius: Math.hypot(from[0] - cr, from[1] - cz),
        startAngle: t0, sweepAngle: sweep, refAxis: new Vector3(1, 0, 0),
    } satisfies ArcCurve);
}

/** An open profile revolved a full turn, as the tool does it. */
function revolveOpen(start: RZ, steps: Step[]): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const points = [at(start)];
    const curves: (ProfileCurve | null)[] = [];
    let from = start;
    for (const s of steps) { curves.push(curveOf(from, s)); points.push(at(s.to)); from = s.to; }
    const sp = splitProfileSegments(points, curves, false, Math.PI / 2);
    const verts = sp.points.map((p) => mesh.addVertex(p.clone()));
    const stations = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveOpenProfile(mesh, verts, AXIS, stations, 2 * Math.PI);
    exactRevolutionWalls(mesh, sideFaces, AXIS, (2 * Math.PI) / stations, sp.curves.map((curve, k) => ({ a: sp.points[k], b: sp.points[k + 1], curve })));
    normalizeShellOrientation(mesh);
    return mesh;
}

/** A torus: the circle of radius 1 about (3, 0) revolved a full turn. */
function torus(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const steps: Step[] = [
        { to: [3, 1], center: [3, 0], ccw: true }, { to: [2, 0], center: [3, 0], ccw: true },
        { to: [3, -1], center: [3, 0], ccw: true }, { to: [4, 0], center: [3, 0], ccw: true },
    ];
    const pts: RZ[] = [[4, 0], [3, 1], [2, 0], [3, -1]];
    const v0 = mesh.addVertex(at(pts[0]));
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, at(pts[i])).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    for (let k = 0; k < 4; k++) {
        const a = at(pts[k]), b = at(pts[(k + 1) % 4]);
        const h = mesh.getFaceHalfEdges(face, 'outer').find((x) =>
            (x.twin!.vertex.position.distanceTo(a) < 1e-9 && x.vertex.position.distanceTo(b) < 1e-9)
            || (x.twin!.vertex.position.distanceTo(b) < 1e-9 && x.vertex.position.distanceTo(a) < 1e-9))!;
        h.curve = curveOf(pts[k], steps[k])!;
        h.twin!.curve = h.curve;
    }
    const segs = splitFaceProfile(mesh, face, Math.PI / 2);
    const stations = revolveStations(2 * Math.PI);
    const { sideFaces } = revolveProfileFaceted(mesh, face, AXIS, stations, 2 * Math.PI);
    exactRevolutionWalls(mesh, sideFaces, AXIS, (2 * Math.PI) / stations, segs);
    normalizeShellOrientation(mesh);
    return mesh;
}

/** The signed volume of the tessellation (some fixtures' soups are not closed where a patch meets a cone, so manifold-3d is not asked). */
function volume(mesh: HalfEdgeMesh): number {
    const g = halfEdgeToMeshGL(mesh, 1);
    const p = g.vertProperties, np = g.numProp, t = g.triVerts;
    let v = 0;
    for (let i = 0; i < t.length; i += 3) {
        const a = t[i] * np, b = t[i + 1] * np, c = t[i + 2] * np;
        v += (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1])
            - p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c])
            + p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) / 6;
    }
    return v;
}
const patches = (mesh: HalfEdgeMesh): Face[] => [...mesh.faces.values()].filter((f) => f.surface.kind === 'rational-bezier-bicubic-patch');
/** The patch whose corners all satisfy `where`. */
const patchWhere = (mesh: HalfEdgeMesh, where: (p: Vector3) => boolean): Face =>
    patches(mesh).find((f) => mesh.getFaceVertices(f).every((v) => where(v.position)))!;

/** Every sample of the patch `f` is `dist` 0, to 1e-9. */
function expectOn(f: Face, dist: (p: Vector3) => number): void {
    if (f.surface.kind !== 'rational-bezier-bicubic-patch') throw new Error('not a patch');
    const s = { type: 'rational-bezier-bicubic' as const, controls: f.surface.controls, weights: f.surface.weights };
    for (const u of [0, 0.3, 0.5, 1]) for (const v of [0, 0.4, 0.5, 1]) {
        expect(Math.abs(dist(pointOnRationalBezierBicubic(s, u, v)))).toBeLessThan(1e-9);
    }
}

const R = 2;
const dome = () => revolveOpen([0, R], [{ to: [R, 0], center: [0, 0] }, { to: [0, 0] }]);
/** A sphere's top down to 45°, closed by a cone to its center. */
const S = Math.SQRT1_2 * R;
const cap = () => revolveOpen([0, R], [{ to: [S, S], center: [0, 0] }, { to: [0, 0] }]);

describe('Push of one piece of a sphere or torus', () => {
    {
        const d = 0.3;
        it(`a quarter of a dome pushed ${d}: the same quarter of the sphere of radius ${R + d}, flat walls, the shell between gained`, () => {
            const mesh = dome();
            const before = volume(mesh);
            const face = patchWhere(mesh, (p) => p.x >= -1e-9 && p.y >= -1e-9);
            const { face: moved, walls } = pushPatch(mesh, face, d);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expectOn(moved, (p) => p.length() - (R + d));
            expect(walls).toHaveLength(3);
            expect(walls.every((w) => w.surface.kind === 'planar')).toBe(true);
            expect(Math.abs(volume(mesh) - before - (Math.PI / 6) * ((R + d) ** 3 - R ** 3))).toBeLessThan(1e-3 * before);
        });
    }

    it('a quarter of a dome pushed in is refused: its rim wall would lie across the base', () => {
        const mesh = dome();
        const before = JSON.stringify(mesh.toJSON());
        const face = patchWhere(mesh, (p) => p.x >= -1e-9 && p.y >= -1e-9);
        expect(() => pushPatch(mesh, face, -0.3)).toThrow(PatchPushRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('a piece of a cap: its rim wall is the cone between the circle and its copy', () => {
        const mesh = cap();
        const before = volume(mesh);
        const face = patchWhere(mesh, (p) => p.x >= -1e-9 && p.y >= -1e-9);
        const d = 0.4;
        const { face: moved, walls } = pushPatch(mesh, face, d);
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expectOn(moved, (p) => p.length() - (R + d));
        expect(walls.map((w) => w.surface.kind).sort()).toEqual(['planar', 'planar', 'ruled']);
        const sector = (r: number) => (2 / 3) * Math.PI * r ** 3 * (1 - Math.SQRT1_2) / 4;
        // This solid's soup is open where its patches meet its cone, so its
        // volume is read to 1 % of the gain.
        const gain = sector(R + d) - sector(R);
        expect(Math.abs(volume(mesh) - before - gain)).toBeLessThan(1e-2 * gain);
    });

    for (const d of [0.25, -0.25]) {
        it(`a piece of a torus pushed ${d}: the same piece of the torus of tube ${1 + d}`, () => {
            const mesh = torus();
            const before = volume(mesh);
            // The outer top quarter of the tube, over the first quarter turn.
            const face = patchWhere(mesh, (p) => p.x >= -1e-9 && p.y >= -1e-9 && p.z >= -1e-9 && Math.hypot(p.x, p.y) >= 3 - 1e-9);
            const { face: moved, walls } = pushPatch(mesh, face, d);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expectOn(moved, (p) => Math.hypot(Math.hypot(p.x, p.y) - 3, p.z) - (1 + d));
            expect(walls.map((w) => w.surface.kind).sort()).toEqual(['planar', 'planar', 'planar', 'ruled']);
            // ∫ over the quarter turn and θ ∈ [0, π/2] of (3 + s cos θ) s ds dθ, s from 1 to 1 + d.
            const r1 = 1 + d;
            const want = (Math.PI / 2) * (3 * (Math.PI / 2) * (r1 ** 2 - 1) / 2 + (r1 ** 3 - 1) / 3);
            expect(Math.abs(volume(mesh) - before - want)).toBeLessThan(1e-3 * before);
        });
    }

    it('refuses a push that carries a torus piece across its axis; short of it, the push is made', () => {
        // Found by fuzzing: the inside of a ring pulled out by more than the ring's
        // radius less the tube's crossed the axis, and the piece and its walls folded through
        // themselves (kernel volume 2.31, the surface 1.99).
        const mesh = torus();
        const before = JSON.stringify(mesh.toJSON());
        const inner = patchWhere(mesh, (p) => Math.hypot(p.x, p.y) <= 3 + 1e-9);
        const frame = pushablePatchFrame(mesh, inner)!;
        // Its innermost points are 2 from the axis, and move straight at it.
        expect(patchPushRange(mesh, inner, frame).toFront).toBeCloseTo(2, 5);
        expect(() => pushPatch(mesh, inner, 2.5)).toThrow(/across the axis/);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        pushPatch(mesh, inner, 1.5);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('refuses a push to the center, and a face that is no sphere or torus piece; nothing changes', () => {
        const mesh = dome();
        const before = JSON.stringify(mesh.toJSON());
        const face = patches(mesh)[0];
        expect(() => pushPatch(mesh, face, -R)).toThrow(PatchPushRejection);
        const base = [...mesh.faces.values()].find((f) => f.surface.kind === 'planar')!;
        expect(() => pushPatch(mesh, base, 0.2)).toThrow(PatchPushRejection);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
