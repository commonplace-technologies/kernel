/**
 * Splitting the rim of a cylinder raised from a circle.
 *
 * The wall of such a cylinder is one `ruled` face whose two rails are
 * the two self-loop circles, with a seam pillar between them: its loop is
 * rail, pillar up, rail, pillar down. `splitEdge` on a rim did two things
 * wrong:
 *
 * - It took the piece of the circle from the old vertex to the new one as
 *   the curve's `[0, t]`, which is right only for a half-edge that walks
 *   the circle forward. The wall walks its top rim backward, so the wall
 *   and the cap each got the other's piece and ran the circle the wrong
 *   way round (the cap's normal turned over).
 * - It downgraded the wall to `planar`, because its loop was no longer
 *   four edges. That lost the surface, and a flat face may not run both
 *   ways along a seam: validator rule 13 (loop simplicity) failed.
 *
 * Now the pieces follow the half-edge's own sense, and the wall keeps its
 * surface by value as a `trimmed-rail`. Ground truth is the cylinder's own
 * equation and its closed-form areas and volume. Three frames: axis-aligned;
 * rotated about a skew axis and off the origin; building scale, tilted and
 * off the origin. A frustum and a digon band are controls.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { hasRails } from './FaceSurface';
import { pointOnArc } from '../math/ArcMath';
import { railPairPoint } from '../math/RailPairSurface';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { tessellateHalfEdge } from './EdgeTessellation';
import { computeFaceSurfaceArea } from './FaceArea';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { digonBand, openEdges, quantKey } from '../bsp/TessellationGateway.hostPatch.testutil';
import { FRAMES, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { emitViewportFaceFill, resolveHostPatchViewportFill, type FaceColorContext } from './ViewportFill';
import { imprintIntersections } from './SurfaceIntersectionImprint';
import { sheet } from './MeshCheck.testutil';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 60_000);

const OPTS = { expectClosed: true, checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
const errorsOf = (mesh: HalfEdgeMesh): string[] => validateMesh(mesh, '+1', OPTS);

interface Cyl {
    mesh: HalfEdgeMesh;
    wall: Face;
    center: Vector3;
    axis: Vector3;
    R: number;
    H: number;
    /** Radius at height fraction `v` (a cylinder: R). */
    radiusAt: (v: number) => number;
}

function cylinder(f: Frame, scale = 1): Cyl {
    const R = 2 * f.k, H = 3 * f.k;
    const center = f.map(new Vector3());
    const axis = f.dir(new Vector3(0, 0, 1)).normalize();
    const { mesh, wall } = buildMonogonSolid({ center, axis, radius: R, height: H, scale });
    return { mesh, wall, center, axis, R, H, radiusAt: (v) => R * (1 - v + v * scale) };
}

/** `p`'s height fraction and its distance from the analytic wall (across the axis). */
function offWall(c: Cyl, p: Vector3): { v: number; off: number } {
    const d = p.clone().sub(c.center);
    const h = d.dot(c.axis);
    const v = h / c.H;
    const rho = d.addScaledVector(c.axis, -h).length();
    return { v, off: Math.abs(rho - c.radiusAt(v)) };
}

/** The rim rail of the wall: `top` is the rail at the far end of the axis. */
function rim(c: Cyl, top: boolean): HalfEdge {
    if (!hasRails(c.wall.surface)) throw new Error('wall has no rails');
    const { railA, railB } = c.wall.surface;
    const isTop = (h: HalfEdge) => offWall(c, h.vertex.position).v > 0.5;
    return isTop(railA) === top ? railA : railB;
}

/** The point of a rim's circle at the fraction `t` of the curve's own sweep. */
function rimPoint(he: HalfEdge, t: number): Vector3 {
    if (he.curve.type !== 'arc') throw new Error('rim is not an arc');
    return pointOnArc(he.curve, t);
}

/** Every wall boundary sample, and every point of the carried surface, is on the analytic wall. */
function expectWallOnSurface(c: Cyl): void {
    const tol = 1e-9 * Math.max(c.R, c.H, c.center.length());
    for (const he of c.mesh.getFaceHalfEdges(c.wall)) {
        for (const p of tessellateHalfEdge(he, 0.01 * c.R, c.mesh)) expect(offWall(c, p).off).toBeLessThan(tol);
    }
    const s = c.wall.surface;
    expect(s.kind).toBe('trimmed-rail');
    if (s.kind !== 'trimmed-rail') return;
    for (let i = 0; i <= 8; i++) {
        for (const v of [0, 0.37, 1]) {
            expect(offWall(c, railPairPoint(s.rails, i / 8, v)).off).toBeLessThan(tol);
        }
    }
}

/** The compose soup: open directed edges and signed volume. */
function composeSoup(mesh: HalfEdgeMesh): { open: number; volume: number } {
    const g = halfEdgeToMeshGL(mesh, 0);
    const P = g.vertProperties, T = g.triVerts;
    const at = (i: number) => new Vector3(P[3 * i], P[3 * i + 1], P[3 * i + 2]);
    const count = new Map<string, number>();
    const o = at(T[0]);
    let volume = 0;
    for (let t = 0; t < T.length; t += 3) {
        const [a, b, c] = [T[t], T[t + 1], T[t + 2]];
        for (const [x, y] of [[a, b], [b, c], [c, a]]) count.set(`${x}>${y}`, (count.get(`${x}>${y}`) ?? 0) + 1);
        const pa = at(a).sub(o), pb = at(b).sub(o), pc = at(c).sub(o);
        volume += pa.dot(pb.cross(pc)) / 6;
    }
    let open = 0;
    for (const [e, n] of count) {
        const [x, y] = e.split('>');
        open += Math.abs(n - (count.get(`${y}>${x}`) ?? 0));
    }
    return { open: open / 2, volume };
}

/** The BSP gateway's soup: open edges and signed volume. */
function bspSoup(mesh: HalfEdgeMesh, scale: number): { open: number; volume: number } {
    const polys = tessellateMeshForBsp(mesh, 'solid');
    const o = polys[0].vertices[0];
    let volume = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices.map((q) => q.clone().sub(o));
        volume += a.dot(b.cross(c)) / 6;
    }
    return { open: openEdges(polys, quantKey(scale)), volume };
}

/** The viewport's fill: total area (each face is filled on its own, so
 * the fill is not one closed soup and has no volume to read). */
function viewportFill(mesh: HalfEdgeMesh): { area: number } {
    const sinks = {
        facePositions: [] as number[],
        faceNormals: [] as number[],
        colorContexts: [] as FaceColorContext[],
        rulingPositions: [] as Vector3[],
        idToIndex: new Map(),
    };
    emitViewportFaceFill(mesh, {
        isCurvatureOn: false,
        isFaceDebugOn: false,
        smoothNormalByFaceVertex: new Map(),
        hostPatchFill: resolveHostPatchViewportFill(mesh).fill,
    }, sinks);
    const fp = sinks.facePositions;
    let area = 0;
    for (let i = 0; i < fp.length; i += 9) {
        const a = new Vector3(fp[i], fp[i + 1], fp[i + 2]);
        const b = new Vector3(fp[i + 3], fp[i + 4], fp[i + 5]);
        const c = new Vector3(fp[i + 6], fp[i + 7], fp[i + 8]);
        area += b.sub(a).cross(c.sub(a)).length() / 2;
    }
    return { area };
}

/** Closed-form volume and wall area of a frustum (a cylinder at `s = 1`). */
function closedForm(c: Cyl): { volume: number; wallArea: number; capAreas: number } {
    const r0 = c.radiusAt(0), r1 = c.radiusAt(1);
    return {
        volume: (Math.PI * c.H * (r0 * r0 + r0 * r1 + r1 * r1)) / 3,
        wallArea: Math.PI * (r0 + r1) * Math.hypot(c.H, r0 - r1),
        capAreas: Math.PI * (r0 * r0 + r1 * r1),
    };
}

/** Everything a split rim has to keep: the solid, the wall's surface, the measures, the three soups. */
function expectWhole(c: Cyl): void {
    expect(errorsOf(c.mesh)).toEqual([]);
    const { C, G } = computeEulerPoincareCounts(c.mesh);
    expect([C, G]).toEqual([1, 0]);
    expectWallOnSurface(c);
    const want = closedForm(c);
    expect(Math.abs(computeFaceSurfaceArea(c.mesh, c.wall) - want.wallArea)).toBeLessThan(1e-9 * want.wallArea);
    let caps = 0;
    for (const f of c.mesh.faces.values()) if (f !== c.wall) caps += computeFaceSurfaceArea(c.mesh, f);
    expect(Math.abs(caps - want.capAreas)).toBeLessThan(1e-9 * want.capAreas);
    // The soups' chords cut the circles: under the closed form, by under 1%.
    const vol = computeSignedVolume(c.mesh);
    expect(vol).toBeLessThanOrEqual(want.volume * (1 + 1e-6));
    expect(vol).toBeGreaterThan(want.volume * 0.99);
    const scale = Math.max(c.R, c.H);
    const compose = composeSoup(c.mesh);
    expect(compose.open).toBe(0);
    expect(compose.volume).toBeGreaterThan(want.volume * 0.99);
    expect(compose.volume).toBeLessThanOrEqual(want.volume * (1 + 1e-6));
    const bsp = bspSoup(c.mesh, scale);
    expect(bsp.open).toBe(0);
    expect(Math.abs(bsp.volume - want.volume)).toBeLessThan(0.01 * want.volume);
    const fill = viewportFill(c.mesh);
    expect(Math.abs(fill.area - (want.wallArea + want.capAreas))).toBeLessThan(0.01 * (want.wallArea + want.capAreas));
}

/** Save / load keeps the mesh and it still validates. */
function expectRoundTrip(mesh: HalfEdgeMesh): void {
    const json = JSON.stringify(mesh.toJSON());
    const copy = new (mesh.constructor as new () => HalfEdgeMesh)();
    copy.fromJSON(JSON.parse(json));
    expect(JSON.stringify(copy.toJSON())).toBe(json);
    expect(errorsOf(copy)).toEqual([]);
}

// Near the seam on both sides, opposite it, and two in between.
const PARAMS = [0.002, 0.3, 0.5, 0.71, 0.998];

describe.each(FRAMES)('splitting the rim of a cylinder raised from a circle — $name', (f: Frame) => {
    for (const top of [true, false]) {
        for (const t of PARAMS) {
            it(`${top ? 'top' : 'bottom'} rim at ${t} of its sweep: a valid solid, the wall still on its surface`, () => {
                const c = cylinder(f);
                const he = rim(c, top);
                const p = rimPoint(he, t);
                const capBefore = he.twin!.face!;
                const m = c.mesh.splitEdge(he, p);
                expect(m.position.distanceTo(p)).toBeLessThan(1e-12 * Math.max(c.R, c.center.length()));
                // The cap is a digon now, and faces the same way.
                expect(c.mesh.getFaceHalfEdges(capBefore)).toHaveLength(2);
                expect(c.mesh.getFaceHalfEdges(c.wall)).toHaveLength(5);
                expectWhole(c);
                expectRoundTrip(c.mesh);
            });
        }
    }

    it('both rims split twice, and the seam pillar at mid-height: still one valid solid on its surface', () => {
        const c = cylinder(f);
        const rims = [rim(c, true), rim(c, false)];
        for (const he of rims) {
            const a = rimPoint(he, 0.2), b = rimPoint(he, 0.65);
            c.mesh.splitEdge(he, a);
            // The second point is on whichever piece now holds it.
            const piece = c.mesh.getFaceHalfEdges(c.wall).find((h) =>
                h.curve.type === 'arc' && tessellateHalfEdge(h, 0.001 * c.R, c.mesh).some((q) => q.distanceTo(b) < 0.01 * c.R)
                && h.vertex.position.distanceTo(b) > 1e-6 && h.twin!.vertex.position.distanceTo(b) > 1e-6)!;
            c.mesh.splitEdge(piece, b);
        }
        const pillar = c.mesh.getFaceHalfEdges(c.wall).find((h) => h.curve.type === 'line')!;
        const mid = pillar.vertex.position.clone().add(pillar.twin!.vertex.position).multiplyScalar(0.5);
        c.mesh.splitEdge(pillar, mid);
        expect(c.mesh.getFaceHalfEdges(c.wall)).toHaveLength(10);
        expectWhole(c);
        expectRoundTrip(c.mesh);
    });

    it('the seam pillar alone, split at mid-height: the wall keeps its surface', () => {
        const c = cylinder(f);
        const pillar = c.mesh.getFaceHalfEdges(c.wall).find((h) => h.curve.type === 'line')!;
        c.mesh.splitEdge(pillar, pillar.vertex.position.clone().lerp(pillar.twin!.vertex.position, 0.4));
        expectWhole(c);
    });

    it('control: a frustum (top radius 0.6 of the base), its top rim split', () => {
        const c = cylinder(f, 0.6);
        c.mesh.splitEdge(rim(c, true), rimPoint(rim(c, true), 0.42));
        expectWhole(c);
    });

    it('Imprint Intersections: a sheet across the top cap cuts the cap and splits the rim twice', () => {
        const c = cylinder(f);
        // A vertical sheet in the local plane x = 0.8 (R = 2), crossing z = 3 (the top).
        const s = sheet(c.mesh, f, [
            new Vector3(0.8, -3, 2), new Vector3(0.8, 3, 2), new Vector3(0.8, 3, 4), new Vector3(0.8, -3, 4),
        ]);
        const cap = rim(c, true).twin!.face!;
        const res = imprintIntersections(c.mesh, cap, s);
        expect(res.cut.find((x) => x.faceId === cap.id)?.pieces).toHaveLength(2);
        expect(validateMesh(c.mesh, undefined, { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true })).toEqual([]);
        expectWallOnSurface(c);
        const want = closedForm(c);
        expect(Math.abs(computeFaceSurfaceArea(c.mesh, c.wall) - want.wallArea)).toBeLessThan(1e-9 * want.wallArea);
        // The two pieces of the cap: a circular segment beyond x = 0.8 R/2, and the rest.
        const R = c.R, d = 0.8 * f.k;
        const segment = R * R * Math.acos(d / R) - d * Math.sqrt(R * R - d * d);
        const areas = res.cut.find((x) => x.faceId === cap.id)!.pieces
            .map((p) => computeFaceSurfaceArea(c.mesh, p)).sort((a, b) => a - b);
        expect(Math.abs(areas[0] - segment)).toBeLessThan(1e-9 * R * R);
        expect(Math.abs(areas[1] - (Math.PI * R * R - segment))).toBeLessThan(1e-9 * R * R);
    });
});

describe('control: a digon band (a cylinder drawn as two half circles)', () => {
    it('one band\'s top rim arc split: a valid solid, the band on its surface', () => {
        const w = digonBand(2, 3);
        const band = w.host;
        if (!hasRails(band.surface)) throw new Error('no rails');
        const { railA, railB } = band.surface;
        const top = railA.vertex.position.z > 1.5 ? railA : railB;
        if (top.curve.type !== 'arc') throw new Error('not an arc');
        w.mesh.splitEdge(top, pointOnArc(top.curve, 0.37));
        expect(errorsOf(w.mesh)).toEqual([]);
        expect(band.surface.kind).toBe('trimmed-rail');
        for (const he of w.mesh.getFaceHalfEdges(band)) {
            for (const p of tessellateHalfEdge(he, 0.01, w.mesh)) expect(w.offSurface(p)).toBeLessThan(1e-9 * w.scale);
        }
        expect(Math.abs(computeFaceSurfaceArea(w.mesh, band) - Math.PI * 2 * 3)).toBeLessThan(1e-9 * 6 * Math.PI);
        const vol = computeSignedVolume(w.mesh);
        expect(vol).toBeGreaterThan(0.99 * Math.PI * 12);
        expect(vol).toBeLessThanOrEqual(Math.PI * 12 * (1 + 1e-6));
        expect(composeSoup(w.mesh).open).toBe(0);
        expect(bspSoup(w.mesh, 3).open).toBe(0);
    });
});

describe('a flat face keeps going to planar', () => {
    it('an ADR-003 quad side of a box still goes to planar when an edge is split', async () => {
        const { HalfEdgeMesh: Mesh } = await import('./HalfEdgeMesh');
        const { addCuboidShell } = await import('./CuboidBuilder');
        const mesh = new Mesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 3, 5) });
        const side = [...mesh.faces.values()].find((fc) => mesh.getFaceVertices(fc).every((v) => v.position.y === 0))!;
        const he = mesh.getFaceHalfEdges(side)[0];
        mesh.splitEdge(he, he.vertex.position.clone().lerp(he.twin!.vertex.position, 0.5));
        expect(side.surface.kind).toBe('planar');
        expect(validateMesh(mesh, '+1', OPTS)).toEqual([]);
    });
});


describe('a small cylinder\'s rim split: the trimmed-rail sag check tessellates within its own tolerance (found by the tool fuzzer)', () => {
    // The check took the boundary's chords at the absolute render
    // deviation (0.005) against a tolerance of 2e-3 of the wall's scale,
    // so on a wall under 2.5 across a rim lying exactly on the surface
    // failed on its chords' sagitta (`line-trimmed-rail-off-surface`).
    for (const R of [0.5, 0.75, 1]) {
        it(`radius ${R}: the split wall validates`, () => {
            const { mesh, wall } = buildMonogonSolid({ radius: R, height: 0.25 });
            if (!hasRails(wall.surface)) throw new Error('wall has no rails');
            const he = wall.surface.railA;
            if (he.curve.type !== 'arc') throw new Error('rim is not an arc');
            mesh.splitEdge(he, pointOnArc(he.curve, 0.37));
            expect(wall.surface.kind).toBe('trimmed-rail');
            expect(errorsOf(mesh)).toEqual([]);
        });
    }
});
