/**
 * A `trimmed-rail` face on a surface that does not unroll is cut into rows.
 *
 * A Boolean with the curved re-fit (ADR-026 §G) gives a twisted wall cut
 * through its rim back as one `trimmed-rail` face carrying its rail pair by
 * value. Its frame (`TrimmedRail.planRailFrame`) is cut into rows where the
 * surface twists, as the rail-pair strips are (`RuledTwistGrid`): the
 * viewport fill and the compose converter by the square-grid plan, the BSP
 * gateway at its own columns. Its rims are split at the rows for the faces
 * across them (`splitLoopRim`).
 *
 * The fixture: an 8 × 8 × 6 box whose top corner is lifted by 4, a corner
 * block cut out of it under the re-fit. In its local frame the top is the
 * bilinear patch `z = 6 + (x + 4)(y + 4)/16`. Everything is measured
 * WITHOUT the tessellators: distance by that equation (through its
 * gradient), area by quadrature of `√(1 + h_x² + h_y²)` over the region in
 * `(x, y)`, volume by the closed-form integral of the height. Three frames:
 * axis-aligned; rotated about a skew axis off the origin; building scale,
 * tilted, off the origin.
 *
 * Developable faces (a cylinder's and a frustum's rim notch) take no rows,
 * and their emission is pinned by count.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { faceFillTriangles } from './FaceFillTriangles';
import { computeFaceSurfaceArea } from './FaceArea';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { planRailFrame, railGridCount, railPairDeviation } from './TrimmedRail';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { projectToRailPair, railPairPoint } from '../math/RailPairSurface';
import { FRAMES, place, tiltedBand, unplace, type Frame } from './GeodesicCircle.testutil';
import { loadHostPatchImpl } from './HostPatchCore';
import { imprintCircleOnWall } from './DevelopedCircleCrossing';
import { meshDifference } from '../bsp/MeshBoolean';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import type { BspPolygon } from '../bsp/BspTree';
import { exactKey, openEdges } from '../bsp/TessellationGateway.hostPatch.testutil';
import { localBox, monogonHost, refit } from '../bsp/TrimmedRailRefit.testutil';
import { OWN_SIZE_DEVIATION, deviationOfSurface } from './RenderDeviation';
import { RENDER_DEVIATION_REL } from '../math/tolerances/halfEdge';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

const T = 300_000;
const DEV = CHORD_5MM;

/**
 * The compose and BSP soups chord a face at its own render deviation
 * (decision 2026-10-21): a rail pair's at its size (`railPairDeviation`),
 * any other at `deviationOfSurface`. `DEV` is the length the fills are
 * asked for explicitly.
 */
function ownDev(face: Face): number {
    return face.surface.kind === 'trimmed-rail'
        ? railPairDeviation(face.surface.rails, OWN_SIZE_DEVIATION)
        : deviationOfSurface(face);
}

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
}, 120_000);

type Rect = [number, number, number, number];

/** The local box `[-4, 4]² × [0, 6]`, corner `(4, 4, 6)` lifted by 4. */
function twistedBox(f: Frame): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-4, -4, 0), max: new Vector3(4, 4, 6) });
    for (const v of mesh.vertices.values()) {
        if (v.position.x > 3 && v.position.y > 3 && v.position.z > 5) v.position.z += 4;
        v.position.copy(place(f, v.position));
    }
    return mesh;
}

/** A local box `[x0, x1] × [y0, y1] × [−1, 20]`, placed. */
function cutter(f: Frame, [x0, x1, y0, y1]: Rect): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(x0, y0, -1), max: new Vector3(x1, y1, 20) });
    for (const v of mesh.vertices.values()) v.position.copy(place(f, v.position));
    return mesh;
}

/** The first corner block: the top's region is `[-4, 4]²` less `[-4, -2]²`. */
const CUT1: Rect = [-5, -2, -5, -2];
/** A second block through the re-fitted top, at another corner. */
const CUT2: Rect = [2, 5, -5, -1];
const REGION1: Rect[] = [[-2, 4, -4, 4], [-4, -2, -2, 4]];
const REGION2: Rect[] = [[-2, 2, -4, 4], [2, 4, -1, 4], [-4, -2, -2, 4]];

function cutOnce(f: Frame) {
    const r = meshDifference(twistedBox(f), cutter(f, CUT1), { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`the Boolean failed (${f.name})`);
    return { mesh: r.mesh, top: topOf(r.mesh) };
}

function cutTwice(f: Frame) {
    const once = cutOnce(f).mesh;
    const r = meshDifference(once, cutter(f, CUT2), { refitCurvedFaces: true });
    if (!r.ok) throw new Error(`the second Boolean failed (${f.name}): ${JSON.stringify(r).slice(0, 200)}`);
    return { mesh: r.mesh, top: topOf(r.mesh) };
}

function topOf(mesh: HalfEdgeMesh): Face {
    const tops = [...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
    if (tops.length !== 1) throw new Error(`expected one trimmed-rail face, got ${tops.length}`);
    return tops[0];
}

// ─── Ground truth ─────────────────────────────────────────────────

const h = (x: number, y: number) => 6 + ((x + 4) * (y + 4)) / 16;

/** Distance (world) from the top `z = h(x, y)`, through its gradient. */
function off(f: Frame, p: Vector3): number {
    const q = unplace(f, p);
    const gx = (q.y + 4) / 16, gy = (q.x + 4) / 16;
    return (Math.abs(q.z - h(q.x, q.y)) / Math.sqrt(1 + gx * gx + gy * gy)) * f.k;
}

/** `∫∫ √(1 + h_x² + h_y²) dx dy` over the rectangles, by composite
 * Gauss–Legendre (4 points, 32 × 32 panels each), placed (× k²). */
function trueArea(f: Frame, region: Rect[]): number {
    const gx = [-0.8611363115940526, -0.3399810435848563, 0.3399810435848563, 0.8611363115940526];
    const gw = [0.3478548451374538, 0.6521451548625461, 0.6521451548625461, 0.3478548451374538];
    const P = 32;
    let total = 0;
    for (const [x0, x1, y0, y1] of region) {
        const dx = (x1 - x0) / P, dy = (y1 - y0) / P;
        for (let i = 0; i < P; i++) for (let j = 0; j < P; j++) {
            for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) {
                const x = x0 + (i + 0.5 * (gx[a] + 1)) * dx;
                const y = y0 + (j + 0.5 * (gx[b] + 1)) * dy;
                const hx = (y + 4) / 16, hy = (x + 4) / 16;
                total += (gw[a] * gw[b] * dx * dy / 4) * Math.sqrt(1 + hx * hx + hy * hy);
            }
        }
    }
    return total * f.k * f.k;
}

/** `∫∫ h dx dy` over the rectangles in closed form, placed (× k³). */
function trueVolume(f: Frame, region: Rect[]): number {
    let v = 0;
    for (const [x0, x1, y0, y1] of region) {
        const X = ((x1 + 4) ** 2 - (x0 + 4) ** 2) / 2;
        const Y = ((y1 + 4) ** 2 - (y0 + 4) ** 2) / 2;
        v += 6 * (x1 - x0) * (y1 - y0) + (X * Y) / 16;
    }
    return v * f.k ** 3;
}

// ─── Measures ─────────────────────────────────────────────────────

type Tri = [Vector3, Vector3, Vector3];

const trisOf = (P: ArrayLike<number>): Tri[] => {
    const out: Tri[] = [];
    for (let t = 0; t + 8 < P.length; t += 9) {
        out.push([0, 3, 6].map((k) => new Vector3(P[t + k], P[t + k + 1], P[t + k + 2])) as Tri);
    }
    return out;
};

/** The farthest a vertex, centroid or edge midpoint is from the top. */
function sag(f: Frame, tris: readonly Tri[]): { vertex: number; inner: number } {
    let vertex = 0, inner = 0;
    for (const [a, b, c] of tris) {
        for (const p of [a, b, c]) vertex = Math.max(vertex, off(f, p));
        for (const m of [
            a.clone().add(b).add(c).divideScalar(3), a.clone().add(b).multiplyScalar(0.5),
            b.clone().add(c).multiplyScalar(0.5), c.clone().add(a).multiplyScalar(0.5),
        ]) inner = Math.max(inner, off(f, m));
    }
    return { vertex, inner };
}

const triArea = (tris: readonly Tri[]) =>
    tris.reduce((s, [p, q, r]) => s + q.clone().sub(p).cross(r.clone().sub(p)).length() / 2, 0);

function compose(mesh: HalfEdgeMesh, face: Face): { tris: Tri[]; open: number } {
    const ids = new Map<string, number>();
    let k = 1;
    for (const x of mesh.faces.values()) ids.set(x.id, k++);
    const gl = halfEdgeToMeshGL(mesh, 0, undefined, ids);
    const id = ids.get(face.id)!;
    const flat: number[] = [];
    for (let t = 0; t < gl.triVerts.length / 3; t++) {
        if (gl.faceID![t] !== id) continue;
        for (let j = 0; j < 3; j++) {
            const i = gl.triVerts[3 * t + j];
            flat.push(gl.vertProperties[3 * i], gl.vertProperties[3 * i + 1], gl.vertProperties[3 * i + 2]);
        }
    }
    // Directed edges of the whole soup with no reverse partner.
    const count = new Map<string, number>();
    const tv = gl.triVerts;
    for (let i = 0; i < tv.length; i += 3) {
        for (let j = 0; j < 3; j++) {
            const e = `${tv[i + j]}>${tv[i + (j + 1) % 3]}`;
            count.set(e, (count.get(e) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [e, n] of count) {
        const [a, b] = e.split('>');
        open += Math.abs(n - (count.get(`${b}>${a}`) ?? 0));
    }
    return { tris: trisOf(flat), open };
}

const bspTris = (polys: readonly BspPolygon[]): Tri[] => polys.map((p) => [...p.vertices] as Tri);

// ─── Tests ────────────────────────────────────────────────────────

for (const f of FRAMES) {
    describe(`a cut twisted top is drawn on its surface (${f.name})`, () => {
        it('the viewport fill: on the surface within the render deviation, its area the surface\'s', () => {
            const { mesh, top } = cutOnce(f);
            const tris = trisOf(faceFillTriangles(mesh, top, DEV)!);
            const s = sag(f, tris);
            expect(s.vertex).toBeLessThan(1e-9 * 12 * f.k);
            expect(s.inner).toBeLessThan(1.05 * DEV);
            const A = trueArea(f, REGION1);
            // A chord mesh within `DEV` of the surface is short of its area
            // by a fraction of order (DEV / curvature radius)².
            expect(Math.abs(triArea(tris) - A) / A).toBeLessThan(2e-4);
        }, T);

        it('the compose soup: on the surface within the render deviation, and closed', () => {
            const { mesh, top } = cutOnce(f);
            const { tris, open } = compose(mesh, top);
            expect(sag(f, tris).inner).toBeLessThan(1.05 * ownDev(top));
            expect(open).toBe(0);
            const A = trueArea(f, REGION1);
            // Chords at the top's own sag (1e-3 of its size) are short of
            // its area by a few parts in 1e4, at every scale.
            expect(Math.abs(triArea(tris) - A) / A).toBeLessThan(RENDER_DEVIATION_REL);
        }, T);

        it('the BSP soup: on the surface within the render deviation, closed bitwise', () => {
            const { mesh, top } = cutOnce(f);
            const polys = tessellateMeshForBsp(mesh, 'A');
            const mine = polys.filter((p) => p.sourceFace?.faceId === top.id);
            expect(sag(f, bspTris(mine)).inner).toBeLessThan(1.05 * ownDev(top));
            // Every rim point the top emits is a point the flat face across
            // it emits too, bit for bit.
            expect(openEdges(polys, exactKey)).toBe(0);
        }, T);

        it('the face\'s area (quadrature on its carried surface) is the surface\'s', () => {
            const { mesh, top } = cutOnce(f);
            const A = trueArea(f, REGION1);
            expect(Math.abs(computeFaceSurfaceArea(mesh, top) - A) / A).toBeLessThan(1e-6);
        }, T);

        it('the tessellated pick lands on the surface and misses the cut-out corner', () => {
            const { top } = cutOnce(f);
            const impl = trimmedRailImplOrNull()!;
            const down = place(f, new Vector3(0, 0, -1)).sub(place(f, new Vector3()));
            const hit = new Vector3();
            for (const [x, y] of [[0, 0], [3.1, 3.3], [-3, 1.7], [1.3, -3.6]]) {
                const ray = new Ray(place(f, new Vector3(x, y, 30)), down.clone().normalize());
                expect(impl.raycast(top, ray, hit)).toBe(true);
                // The pick lands on the face's own tessellation.
                expect(off(f, hit)).toBeLessThan(1.05 * ownDev(top));
                const q = unplace(f, hit);
                expect(Math.hypot(q.x - x, q.y - y)).toBeLessThan(1e-6);
            }
            const miss = new Ray(place(f, new Vector3(-3, -3, 30)), down.clone().normalize());
            expect(impl.raycast(top, miss, hit)).toBe(false);
        }, T);

        it('a circle drawn on the cut top: the top and the disc on the surface, every soup closed', () => {
            const { mesh, top } = cutOnce(f);
            if (top.surface.kind !== 'trimmed-rail') throw new Error('not trimmed-rail');
            const c = projectToRailPair(top.surface.rails, place(f, new Vector3(1, 1, h(1, 1))));
            const res = imprintDevelopedCircle(mesh, top, [c.u, c.v], 1.2 * f.k);
            const disc = res.disc;
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(sag(f, trisOf(faceFillTriangles(mesh, top, DEV)!)).inner).toBeLessThan(1.05 * DEV);
            // The disc is drawn by the converter, on the top's frame (the
            // viewport's patch fill runs it): both on the surface, the soup
            // closed across the circle.
            for (const face of [top, disc]) {
                const composed = compose(mesh, face);
                expect(sag(f, composed.tris).inner).toBeLessThan(1.05 * ownDev(top));
                expect(composed.open).toBe(0);
            }
            const polys = tessellateMeshForBsp(mesh, 'A');
            for (const face of [top, disc]) {
                expect(sag(f, bspTris(polys.filter((p) => p.sourceFace?.faceId === face.id))).inner)
                    .toBeLessThan(1.05 * ownDev(top));
            }
            expect(openEdges(polys, exactKey)).toBe(0);
        }, T);

        it('a second Boolean through the re-fitted top is clean, and its top is on the surface', () => {
            const { mesh, top } = cutTwice(f);
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            const tris = trisOf(faceFillTriangles(mesh, top, DEV)!);
            expect(sag(f, tris).inner).toBeLessThan(1.05 * DEV);
            const A = trueArea(f, REGION2);
            expect(Math.abs(computeFaceSurfaceArea(mesh, top) - A) / A).toBeLessThan(1e-6);
            // The volume is read off the compose soup: the closed form less
            // at most the top's chords (its area times the deviation).
            const V = trueVolume(f, REGION2);
            expect(Math.abs(computeSignedVolume(mesh) - V)).toBeLessThan(A * ownDev(top));
            expect(openEdges(tessellateMeshForBsp(mesh, 'A'), exactKey)).toBe(0);
        }, T);
    });
}

describe('a developable trimmed-rail face takes no rows', () => {
    const CASES = [
        // fill 214 → 146 and 247 → 168 (2026-12-21): a face's fill is the
        // tessellation core's, the triangles the viewport draws it with
        // (`CoreFaceTriangles`), not the earlier drawing path's.
        { name: 'cylinder', host: () => monogonHost('cylinder', { radius: 5, height: 8 }), fill: 146, bsp: 132 },
        // fill 250 → 247 (2026-11-25): two flat quads the cut leaves with a
        // straight corner are kept planar, not re-fitted as ruled strips
        // (`FaceRetag.retagRailBearingFace`), and the wall beside them is
        // filled with three triangles fewer.
        { name: 'frustum', host: () => monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }), fill: 168, bsp: 150 },
    ];
    for (const c of CASES) {
        it(`${c.name} rim notch: no rows in either frame, and the emission pinned by count`, () => {
            const host = c.host();
            const { mesh } = refit(host, localBox(host, new Vector3(-1.5, 3, 4.8), new Vector3(1.5, 7, 10.4)));
            const wall = topOf(mesh);
            if (wall.surface.kind !== 'trimmed-rail') throw new Error('not trimmed-rail');
            const rails = wall.surface.rails;
            const N = railGridCount(rails, DEV, 8, 4096);
            expect(planRailFrame(rails, N, DEV, 'grid').vGrid).toBeNull();
            expect(planRailFrame(rails, 65, DEV, 'rows').vGrid).toBeNull();
            expect(faceFillTriangles(mesh, wall, DEV)!.length / 9).toBe(c.fill);
            expect(tessellateMeshForBsp(mesh, 'A').filter((p) => p.sourceFace?.faceId === wall.id).length).toBe(c.bsp);
        }, T);
    }
});

/**
 * A closed band that twists (between tilted circles), cut by a circle over
 * its top rim (ADR-026 4c-X): the wall and the piece inside the circle are
 * both `trimmed-rail` faces carrying one rail pair by value, and the wall's
 * outer loop runs up its seam pillar on one side of the ring (`u = 0`) and
 * down it on the other (`u = 1`). The rim split puts a point on the pillar
 * at every row, made once at `u = 0`; read back at `u = 0` on the `u = 1`
 * side too, the ring folded across the whole band and the rows came out as
 * a helix, the soups open. Measured without the tessellators: the face's
 * area is its quadrature on the carried surface (`computeFaceSurfaceArea`,
 * no rows).
 */
describe('a closed twisted band cut over its rim: the seam pillar is read on both sides of the ring', () => {
    function crossedRim(f: Frame) {
        const w = tiltedBand(f);
        imprintCircleOnWall(w.mesh, w.host, [0.75, 0.95], 0.08 * w.scale);
        const pieces = [...w.mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
        return { w, pieces };
    }
    for (const f of FRAMES) {
        it(`the wall has a seam pillar and rows; the compose soup is closed, on the surface, its area the surface's (${f.name})`, () => {
            const { w, pieces } = crossedRim(f);
            expect(validateMesh(w.mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(pieces).toHaveLength(2);
            const wall = pieces.find((x) => {
                const loop = w.mesh.getFaceHalfEdges(x, 'outer');
                return loop.some((h) => loop.includes(h.twin!));
            })!;
            expect(wall).toBeDefined();
            if (wall.surface.kind !== 'trimmed-rail') throw new Error('not trimmed-rail');
            const rails = wall.surface.rails;
            expect(planRailFrame(rails, railGridCount(rails, DEV, 8, 4096), DEV, 'grid').vGrid).not.toBeNull();
            let tris: Tri[] = [];
            let open = 0;
            for (const x of pieces) {
                const c = compose(w.mesh, x);
                tris = tris.concat(c.tris);
                open = c.open;
            }
            expect(open).toBe(0);
            const offBand = (p: Vector3) => {
                const q = projectToRailPair(rails, p);
                return railPairPoint(rails, q.u, q.v).distanceTo(p);
            };
            let inner = 0;
            for (const [a, b, c] of tris) inner = Math.max(inner, offBand(a.clone().add(b).add(c).divideScalar(3)));
            expect(inner).toBeLessThan(1.05 * railPairDeviation(rails, OWN_SIZE_DEVIATION));
            const A = pieces.reduce((s, x) => s + computeFaceSurfaceArea(w.mesh, x), 0);
            expect(Math.abs(triArea(tris) - A) / A).toBeLessThan(1e-3);
        }, T);

        it(`the BSP soup is closed bitwise (${f.name})`, () => {
            const { w } = crossedRim(f);
            expect(openEdges(tessellateMeshForBsp(w.mesh, 'A'), exactKey)).toBe(0);
        }, T);
    }
});
