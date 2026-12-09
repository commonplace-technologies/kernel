/**
 * A holed wall on a CONE: every emitted triangle faces out of the solid.
 *
 * The holed-strip and `host-patch` emitters triangulate a wall in `(u, v)`
 * per grid column. On a cylinder a column's flat facet is a rectangle and
 * `(u, v)` is an affine picture of it. On a cone the facet is a trapezoid:
 * the facet point at `(u, v)` sits at `x = (u − u₀)·(1 + (λ − 1)·v)` across
 * the column (`λ` = top chord over bottom chord), so a straight line of
 * the facet is not a straight line of `(u, v)`, and a triangle that is
 * counter-clockwise in `(u, v)` can be clockwise in space. Emitted by its
 * `(u, v)` sign such a triangle faces INTO the solid. The soup still
 * closes (every edge keeps its partner), so nothing downstream refuses
 * it; the BSP tree built from it reads a sliver of solid as air, and a
 * Boolean near the opening comes back `open-result`.
 *
 * ADR-026 §G slice 4a found this on `trimmed-rail` faces. The
 * shipped emitters had the same defect, measured here on a frustum
 * (R = 5, H = 8, taper 0.6) before the fix, over the placements below:
 *
 *   - decals: 6 of 36 placements had 1–2 inverted BSP polygons (areas
 *     2e-4 to 1.2e-1, so not only needles), 4 more had an inverted
 *     triangle in the compose soup, and 3 misclassified a point 0.001
 *     under the wall;
 *   - windows: 1 of 16 placements inverted in the BSP soup, 2 in the
 *     compose soup;
 *   - Offset bumps (raised and recessed caps): 3 of 14 placements each;
 *   - a small cuboid cut placed ON an inverted polygon came back
 *     `numerical-failure` (open-result) in 7 of 30 tries, 2 of 30 after.
 *
 * They now take `triangulateTrimmedByColumnFacing` under the column taper
 * (`columnTaperOf`); a strip with no taper keeps the plain triangulation.
 *
 * NOT covered here: a cuboid that cuts through a decal's rim fails
 * `meshDifference` (`open-result`, operands untouched) at some placements
 * whatever the wall — 7 of 72 on a plain CYLINDER in the same sweep, with
 * no inverted polygon anywhere. That is a separate defect; the Boolean
 * test below uses only cutters that sat on an inverted polygon, failed
 * before and pass now.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { tagWindowPanesAsHostPatch } from '../half-edge/WindowPaneHostPatch';
import { halfEdgeToMeshGL } from '../half-edge/MeshGLConverter';
import { hasRails } from '../half-edge/FaceSurface';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { columnTaperOf } from '../math/RuledStripTrim';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree, classifyPointAgainstBspTree, type BspPolygon } from './BspTree';
import {
    BOOLEAN_TIMEOUT,
    TILT_AXIS,
    TILT_CENTER,
    cuboidAround,
    cylinderWall,
    expectClosedSolid,
    frustumWall,
    openEdges,
    quantKey,
    runDifference,
    surfaceAt,
    type Wall,
} from './TessellationGateway.hostPatch.testutil';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../half-edge/MeshSurfaceTrimEdges';

beforeAll(async () => { await loadHostPatchImpl(); });

const R = 5;
const H = 8;
const TAPER = 0.6;
/** How far off the wall a probe point stands: well inside one facet's
 * thickness of solid, well clear of the weld grid. */
const PROBE = 1e-3;

/** The frustum's true outward unit normal at `p` (closed form: the cone
 * about +Z whose radius falls by `R·(1 − TAPER)` over `H`). */
function outward(p: Vector3): Vector3 {
    const rad = Math.hypot(p.x, p.y);
    return new Vector3((p.x / rad) * H, (p.y / rad) * H, R * (1 - TAPER)).normalize();
}

const centroid = (q: BspPolygon): Vector3 =>
    q.vertices.reduce((s, v) => s.add(v), new Vector3()).divideScalar(q.vertices.length);

/** Decal placements: the center steps across a column (64 columns, so one
 * is 1/63 wide) in steps that land the ring's vertices at every offset
 * from the column lines. */
const DECALS: Array<{ r: number; u: number }> = [];
for (const r of [0.8, 1.2, 1.6]) for (let i = 0; i < 12; i++) DECALS.push({ r, u: 0.3 + i * 0.00137 });

/** Window placements: a jamb steps across a column the same way. */
const WINDOWS: number[] = [];
for (let i = 0; i < 16; i++) WINDOWS.push(0.3 + i * 0.0011);

function withDecal(u: number, r: number): { w: Wall; faces: Set<string> } {
    const w = frustumWall(R, H, TAPER);
    const res = imprintDevelopedCircle(w.mesh, w.host, [u, 0.5], r);
    return { w, faces: new Set([w.host.id, res.disc.id]) };
}

/** The Line tool's kernel calls for a `(u, v)` rectangle, then the pane tag. */
function withWindow(u0: number): { w: Wall; faces: Set<string>; mid: [number, number] } {
    const w = frustumWall(R, H, TAPER);
    const u1 = u0 + 0.137;
    const v0 = 0.21;
    const v1 = 0.63;
    const corners = [
        surfaceAt(w.host, u0, v0), surfaceAt(w.host, u1, v0),
        surfaceAt(w.host, u1, v1), surfaceAt(w.host, u0, v1),
    ].map((p) => w.mesh.addVertex(p));
    const before = new Set(w.mesh.faces.keys());
    for (let k = 0; k < 4; k++) {
        for (const seg of sketchDrawSegment(w.mesh, corners[k], corners[(k + 1) % 4])) {
            retagEdgeAsSurfaceTrim(w.mesh, seg, w.mesh.faces.get(w.host.id)!);
        }
    }
    const pane = [...w.mesh.faces.values()].find((f) => !before.has(f.id))!;
    expect(tagWindowPanesAsHostPatch(w.mesh, w.host, [pane]).get(pane.id)).toBe('host-patch');
    return { w, faces: new Set([w.host.id, pane.id]), mid: [(u0 + u1) / 2, (v0 + v1) / 2] };
}

/**
 * The BSP operand of `w`: closed, every polygon of `faces` facing out of
 * the solid, and a point just above / just under each of them classified
 * out / in by the tree built from the whole soup.
 */
function expectSoundOperand(w: Wall, faces: ReadonlySet<string>): void {
    const polys = tessellateMeshForBsp(w.mesh, 'A');
    expect(openEdges(polys, quantKey(w.scale))).toBe(0);
    const tree = buildBspTree(polys)!;
    let seen = 0;
    for (const q of polys) {
        if (!faces.has(q.sourceFace?.faceId ?? '')) continue;
        seen++;
        const c = centroid(q);
        const n = outward(c);
        expect(q.normal.dot(n), 'a wall polygon faces into the solid').toBeGreaterThan(0);
        expect(classifyPointAgainstBspTree(c.clone().addScaledVector(n, PROBE), tree)).toBe('out');
        expect(classifyPointAgainstBspTree(c.clone().addScaledVector(n, -PROBE), tree)).toBe('in');
    }
    expect(seen).toBeGreaterThan(200);
}

/** Triangles of the compose / render soup on the frustum's wall (between
 * the caps) that face into the solid. */
function inwardWallTriangles(w: Wall): { wall: number; inward: number } {
    const soup = halfEdgeToMeshGL(w.mesh, 0);
    const vp = soup.vertProperties;
    const at = (i: number) => new Vector3(vp[3 * i], vp[3 * i + 1], vp[3 * i + 2]);
    let wall = 0;
    let inward = 0;
    for (let t = 0; t < soup.triVerts.length; t += 3) {
        const a = at(soup.triVerts[t]);
        const b = at(soup.triVerts[t + 1]);
        const c = at(soup.triVerts[t + 2]);
        const mid = a.clone().add(b).add(c).divideScalar(3);
        // The caps are the only triangles lying in z = 0 or z = H.
        if (mid.z < PROBE || mid.z > H - PROBE) continue;
        wall++;
        const n = b.clone().sub(a).cross(c.clone().sub(a));
        // Float32 positions: a triangle thinner than the rounding has no winding to read.
        if (n.length() < 1e-9) continue;
        if (n.dot(outward(mid)) <= 0) inward++;
    }
    return { wall, inward };
}

describe('a holed frustum wall: every emitted triangle faces out of the solid', () => {
    it('BSP operand, developed-circle decal: 36 placements, no polygon faces in, points by the wall classify right', () => {
        for (const { r, u } of DECALS) {
            const { w, faces } = withDecal(u, r);
            expectSoundOperand(w, faces);
        }
    }, BOOLEAN_TIMEOUT);

    it('BSP operand, window with a host-patch pane: 16 placements', () => {
        for (const u0 of WINDOWS) {
            const { w, faces } = withWindow(u0);
            expectSoundOperand(w, faces);
        }
    }, BOOLEAN_TIMEOUT);

    it('BSP operand, an Offset bump on a decal (raised and recessed cap): 28 placements', () => {
        for (const d of [0.9, -0.6]) {
            for (let i = 0; i < 14; i++) {
                const w = frustumWall(R, H, TAPER);
                const res = imprintDevelopedCircle(w.mesh, w.host, [0.3 + i * 0.00137, 0.5], 1.2);
                w.mesh.extrudeFace(res.disc, d);
                const polys = tessellateMeshForBsp(w.mesh, 'A');
                expect(openEdges(polys, quantKey(w.scale))).toBe(0);
                let seen = 0;
                for (const q of polys) {
                    const f: Face | undefined = w.mesh.faces.get(q.sourceFace?.faceId ?? '');
                    // The wall and the cap; the bump's side wall faces sideways.
                    if (!f || (f !== w.host && f.surface.kind !== 'host-patch')) continue;
                    seen++;
                    expect(q.normal.dot(outward(centroid(q)))).toBeGreaterThan(0);
                }
                expect(seen).toBeGreaterThan(200);
            }
        }
    }, BOOLEAN_TIMEOUT);

    it('a cuboid cut where a polygon used to face in differences to a clean closed solid', () => {
        // Each center is the centroid of a polygon that faced into the
        // solid before the fix (decal centered at u = 0.30274, v = 0.5).
        const cuts: Array<{ r: number; at: [number, number, number]; lift: number; half: number }> = [
            { r: 0.8, at: [-2.0175, 3.4523, 3.9937], lift: 0.1, half: 0.25 },
            { r: 1.2, at: [-2.3489, 3.2383, 3.9859], lift: 0.1, half: 0.25 },
            { r: 1.2, at: [-2.3489, 3.2383, 3.9859], lift: 0.2, half: 0.4 },
        ];
        for (const { r, at, lift, half } of cuts) {
            const { w } = withDecal(0.30274, r);
            const radial = new Vector3(at[0], at[1], 0).normalize();
            const cutter = cuboidAround(new Vector3(...at).addScaledVector(radial, lift), half);
            const result = runDifference(w.mesh, cutter);
            expect(result.ok, result.ok ? '' : `${result.reason}: ${result.detail}`).toBe(true);
            if (result.ok) expectClosedSolid(result.mesh, 0);
        }
    }, BOOLEAN_TIMEOUT);

    it('compose / render soup: no wall triangle faces in, decals and windows', () => {
        for (const { r, u } of DECALS) {
            const { wall, inward } = inwardWallTriangles(withDecal(u, r).w);
            expect(wall).toBeGreaterThan(200);
            expect(inward).toBe(0);
        }
        for (const u0 of WINDOWS) {
            const { wall, inward } = inwardWallTriangles(withWindow(u0).w);
            expect(wall).toBeGreaterThan(200);
            expect(inward).toBe(0);
        }
    }, BOOLEAN_TIMEOUT);
});

describe('columnTaperOf on real walls', () => {
    /** The wall's rails sampled on a 64-column grid, as the emitters pair them. */
    const taperOf = (w: Wall) => {
        if (!hasRails(w.host.surface)) throw new Error('not a rail host');
        const us = Array.from({ length: 65 }, (_, i) => i / 64);
        const a = sampleHalfEdgeAtParameters(w.host.surface.railA, us);
        const b = sampleHalfEdgeAtParameters(w.host.surface.railB, us.map((u) => 1 - u));
        return columnTaperOf(64, (i, top) => (top ? b[i] : a[i]));
    };

    it('a cylinder has no taper in any frame, so its emitters keep the plain (u, v) triangulation', () => {
        expect(taperOf(cylinderWall('axis-aligned', 5, 8))).toBeNull();
        expect(taperOf(cylinderWall('tilted', 5, 8, TILT_CENTER, TILT_AXIS))).toBeNull();
        expect(taperOf(cylinderWall('building scale', 20, 40, new Vector3(250, -130, 12)))).toBeNull();
        expect(taperOf(cylinderWall('building scale, tilted', 20, 40, new Vector3(1250, -830, 412), TILT_AXIS))).toBeNull();
    });

    it('a frustum tapers by its radius ratio in every column', () => {
        const taper = taperOf(frustumWall(R, H, TAPER));
        expect(taper).not.toBeNull();
        for (let k = 0; k < 64; k++) expect(taper!(k)).toBeCloseTo(TAPER, 12);
    });
});
