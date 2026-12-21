/**
 * The BSP tessellation gateway trims inner loops on
 * curved ruled strips instead of silently filling them in.
 *
 * Two fixtures, both genuinely curved (`isEffectivelyPlanar === false`,
 * so they route to `pushRuledStripFace`, not the planar earcut):
 *
 *  - a **twisted ruled quad sheet** whose hole the kernel's own H2
 *    routing punches (`detectFace` → `punchHole`), i.e. the fixture a
 *    user reaches by drawing on the face;
 *  - a **digon half-cylinder band** (two 180° arc rails) carrying an
 *    inscribed window, which lets us check the hole against closed-form
 *    cylinder geometry — arc length × height minus `r·Δθ·Δz` — and
 *    check the chord budget directly as a per-triangle `Δθ` bound.
 *
 * The rejection matrix (what is still refused, and why) is asserted at
 * the bottom, and mirrored in its limitation regression.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import {
    HalfEdgeMesh,
    type Face,
    type HalfEdge,
} from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import {
    closeBottomFromNullFaceLoop,
    addCuboidShell,
} from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import {
    tessellateMeshForBsp,
    BooleanTessellationRejection,
    BSP_HOLED_CURVED_FACE_TAG,
} from './TessellationGateway';
import { meshDifference } from './MeshBoolean';
import type { BspPolygon } from './BspTree';

// ─── Fixtures ───────────────────────────────────────────────────────

/**
 * Twisted ruled quad at `z = 5·u·v` over the `[0,10]²` footprint — the
 * cheapest genuinely-curved ruled face in the repo (copied from
 * `pointInFaceTrimmed.ruled.innerLoop.test.ts`, where the same fixture
 * proves the kernel routes an inscribed loop as an inner loop).
 */
function makeTwistedRuledQuad(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(0, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(10, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(10, 10, 5));
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, new Vector3(0, 10, 0));
    mesh.makeFaceEdge(v4, v1);
    const face = Array.from(mesh.faces.values())[0];
    return { mesh, face };
}

/** The twisted patch: `S(u, v) = (10u, 10v, 5uv)`. */
function onPatch(u: number, v: number): Vector3 {
    return new Vector3(10 * u, 10 * v, 5 * u * v);
}

/** Author a polygonal loop on a face; `detectFace` routes it as an
 * inner loop when every vertex lies on the face. */
function addPolygonLoop(mesh: HalfEdgeMesh, points: readonly Vector3[]): void {
    const first = mesh.addVertex(points[0]);
    let prev = first;
    for (let i = 1; i < points.length; i++) {
        prev = mesh.makeEdgeVertex(prev, points[i]).vertex;
    }
    mesh.makeFaceEdge(prev, first);
}

/**
 * Closed cylinder whose wall is TWO 180° ruled bands (a digon disk
 * extruded), plus the two digon caps.
 *
 * Why a digon and not a monogon: an OPEN band's `u` domain has honest
 * boundaries at `u = 0` and `u = 1`, so this fixture exercises the trim
 * without the seam question. A monogon (full-circle) wall's `u` domain
 * wraps, and is handled by rotating the seam off the hole — that whole
 * family lives in `TessellationGateway.closedBand.test.ts`.
 */
function buildDigonCylinder(radius: number, height: number): {
    mesh: HalfEdgeMesh;
    /** The band bulging towards +Y (θ ∈ (0, π)). */
    band: Face;
} {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(radius, 0, 0));
    const v2 = mesh.addVertex(new Vector3(-radius, 0, 0));
    const upper: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius,
        startAngle: 0,
        sweepAngle: Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, upper);
    const lower: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius,
        startAngle: Math.PI,
        sweepAngle: Math.PI,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, lower, false, true);
    const disk = Array.from(mesh.faces.values())[0];
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    const bands = Array.from(mesh.faces.values()).filter(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f),
    );
    const band = bands.find((f) => {
        const rail = (f.surface as { railA: HalfEdge }).railA;
        return sampleHalfEdgeUniform(rail, 3)[1].y > 0;
    });
    if (!band) throw new Error('buildDigonCylinder: no +Y band');
    return { mesh, band };
}

/** Point on the cylinder of `radius` at angle `theta`, height `z`. */
function onCylinder(radius: number, theta: number, z: number): Vector3 {
    return new Vector3(radius * Math.cos(theta), radius * Math.sin(theta), z);
}

/**
 * Punch an inscribed window into a cylinder band: author the 4-corner
 * loop on the wall (which `detectFace` turns into a coincident "pane"
 * face) and register its twin loop as the band's inner loop via the
 * kernel's own `punchHole` — the exact op `FaceDetection`'s H2 routing
 * calls. (Automatic routing declines here: the band's corner loop is
 * coplanar, so `pointInFaceTrimmed` takes its PLANAR branch and finds
 * the on-cylinder window vertices off-plane. That's a separate
 * pre-existing gap in the router's branch selection, not a
 * concern — punching directly gives us the same topology it would.)
 */
function punchCylinderWindow(
    mesh: HalfEdgeMesh,
    band: Face,
    radius: number,
    theta0: number,
    theta1: number,
    z0: number,
    z1: number,
): Face {
    // Corner order runs θ DECREASING so the authored loop is wound
    // opposite to the band's outer loop — the ADR-006 inner-loop
    // convention `punchHole` expects (validator rule: inner-loop
    // direction dot outer ≈ −1).
    const corners = [
        onCylinder(radius, theta1, z0),
        onCylinder(radius, theta0, z0),
        onCylinder(radius, theta0, z1),
        onCylinder(radius, theta1, z1),
    ];
    const before = new Set(mesh.faces.keys());
    addPolygonLoop(mesh, corners);
    const pane = Array.from(mesh.faces.values()).find((f) => !before.has(f.id));
    if (!pane) throw new Error('punchCylinderWindow: no pane face created');
    const fresh = mesh.faces.get(band.id)!;
    if (fresh.innerLoops.length === 0) {
        mesh.punchHole(fresh, pane.outerLoop!.twin!);
    }
    if (fresh.innerLoops.length !== 1) {
        throw new Error(
            `punchCylinderWindow: expected 1 inner loop, got ` +
            `${fresh.innerLoops.length}`,
        );
    }
    return fresh;
}

// ─── Assertions ─────────────────────────────────────────────────────

function facePolys(polys: readonly BspPolygon[], faceId: string): BspPolygon[] {
    return polys.filter((p) => p.sourceFace?.faceId === faceId);
}

function triangleArea(p: BspPolygon): number {
    const [a, b, c] = p.vertices;
    return new Vector3()
        .subVectors(b, a)
        .cross(new Vector3().subVectors(c, a))
        .length() / 2;
}

function totalArea(polys: readonly BspPolygon[]): number {
    let sum = 0;
    for (const p of polys) sum += triangleArea(p);
    return sum;
}

function centroidOf(p: BspPolygon): Vector3 {
    return new Vector3()
        .add(p.vertices[0])
        .add(p.vertices[1])
        .add(p.vertices[2])
        .divideScalar(3);
}

/** No emitted vertex of `polys` splits another triangle's edge — the
 * structural crack-freeness check (a T-junction is how a per-cell
 * clipping scheme leaks). */
function expectNoTJunctions3D(polys: readonly BspPolygon[]): void {
    const key = (p: Vector3) =>
        `${p.x.toFixed(9)},${p.y.toFixed(9)},${p.z.toFixed(9)}`;
    const verts = new Map<string, Vector3>();
    for (const poly of polys) {
        for (const v of poly.vertices) verts.set(key(v), v);
    }
    const offenders: string[] = [];
    for (const poly of polys) {
        const [a, b, c] = poly.vertices;
        for (const [p, q] of [[a, b], [b, c], [c, a]] as [Vector3, Vector3][]) {
            const d = new Vector3().subVectors(q, p);
            const len2 = d.lengthSq();
            if (len2 < 1e-20) continue;
            for (const [k, w] of verts) {
                if (k === key(p) || k === key(q)) continue;
                const s = new Vector3().subVectors(w, p).dot(d) / len2;
                if (s <= 1e-9 || s >= 1 - 1e-9) continue;
                const proj = p.clone().addScaledVector(d, s);
                if (proj.distanceTo(w) < 1e-9) {
                    offenders.push(`${k} splits an edge of a strip triangle`);
                }
            }
        }
    }
    expect(offenders).toEqual([]);
}

// ─── Tests ──────────────────────────────────────────────────────────

describe('TessellationGateway — inner loops on curved ruled strips', () => {
    it('twisted ruled sheet: the routed hole is excluded, area is conserved', () => {
        // Control: the same sheet without a hole.
        const control = makeTwistedRuledQuad();
        expect(isEffectivelyPlanar(control.mesh, control.face)).toBe(false);
        const controlPolys = tessellateMeshForBsp(control.mesh, 'A');
        const controlArea = totalArea(facePolys(controlPolys, control.face.id));

        // Holed: a square hole over (u, v) ∈ [0.4, 0.6]², all corners
        // on the patch so the kernel routes it as an inner loop.
        const { mesh, face } = makeTwistedRuledQuad();
        addPolygonLoop(mesh, [
            onPatch(0.4, 0.4), onPatch(0.6, 0.4),
            onPatch(0.6, 0.6), onPatch(0.4, 0.6),
        ]);
        expect(face.innerLoops.length).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        const strip = facePolys(polys, face.id);
        expect(strip.length).toBeGreaterThan(0);
        expect(strip.every((p) => p.sourceFace?.sourceKind === 'ruled')).toBe(true);

        // Hole interior excluded: no triangle centroid falls in the
        // window's footprint (the patch is a graph over xy, so the xy
        // footprint test is exact).
        for (const p of strip) {
            const c = centroidOf(p);
            const inHole =
                c.x > 4 + 1e-9 && c.x < 6 - 1e-9 &&
                c.y > 4 + 1e-9 && c.y < 6 - 1e-9;
            expect(inHole).toBe(false);
        }

        // Area conservation: the strip lost exactly the hole's area.
        // Reference hole area from a dense direct tessellation of
        // [0.4, 0.6]² through the same patch map.
        let holeArea = 0;
        const M = 64;
        for (let i = 0; i < M; i++) {
            for (let j = 0; j < M; j++) {
                const u0 = 0.4 + 0.2 * (i / M);
                const u1 = 0.4 + 0.2 * ((i + 1) / M);
                const v0 = 0.4 + 0.2 * (j / M);
                const v1 = 0.4 + 0.2 * ((j + 1) / M);
                const p00 = onPatch(u0, v0);
                const p10 = onPatch(u1, v0);
                const p11 = onPatch(u1, v1);
                const p01 = onPatch(u0, v1);
                holeArea += new Vector3().subVectors(p10, p00)
                    .cross(new Vector3().subVectors(p11, p00)).length() / 2;
                holeArea += new Vector3().subVectors(p11, p00)
                    .cross(new Vector3().subVectors(p01, p00)).length() / 2;
            }
        }
        const strippedArea = totalArea(strip);
        // Tolerance note: this patch is a genuine SADDLE (`z = 5uv`), so
        // its triangulated area is triangulation-DEPENDENT — chords cut
        // across the twist differently for the untrimmed 8-column strip
        // and for the trimmed triangulation, and neither equals the
        // analytic ∫∫|S_u × S_v|. So the claim here is bounded, not
        // exact: the trimmed strip loses the hole's area to within 2% of
        // the face's total area. The EXACT conservation claim is made
        // below on the developable cylinder band, whose strip cells are
        // planar and therefore triangulation-independent.
        expect(Math.abs((controlArea - strippedArea) - holeArea))
            .toBeLessThan(controlArea * 0.02);
        expect(strippedArea).toBeLessThan(controlArea);

        expectNoTJunctions3D(strip);
    });

    it('two holes on one curved sheet are both excluded', () => {
        const { mesh, face } = makeTwistedRuledQuad();
        addPolygonLoop(mesh, [
            onPatch(0.15, 0.15), onPatch(0.35, 0.15),
            onPatch(0.35, 0.35), onPatch(0.15, 0.35),
        ]);
        addPolygonLoop(mesh, [
            onPatch(0.6, 0.6), onPatch(0.85, 0.6),
            onPatch(0.85, 0.85), onPatch(0.6, 0.85),
        ]);
        expect(face.innerLoops.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);

        const strip = facePolys(tessellateMeshForBsp(mesh, 'A'), face.id);
        expect(strip.length).toBeGreaterThan(0);
        for (const p of strip) {
            const c = centroidOf(p);
            const inA = c.x > 1.5 + 1e-9 && c.x < 3.5 - 1e-9 &&
                c.y > 1.5 + 1e-9 && c.y < 3.5 - 1e-9;
            const inB = c.x > 6 + 1e-9 && c.x < 8.5 - 1e-9 &&
                c.y > 6 + 1e-9 && c.y < 8.5 - 1e-9;
            expect(inA).toBe(false);
            expect(inB).toBe(false);
        }
        expectNoTJunctions3D(strip);
    });

    it('cylinder band window: closed-form area, hole excluded, chord budget held', () => {
        const radius = 5;
        const height = 8;
        const theta0 = Math.PI / 3;
        const theta1 = (2 * Math.PI) / 3;
        const z0 = 3;
        const z1 = 5;

        // Control band (unholed) — also gives us the column count N−1.
        const control = buildDigonCylinder(radius, height);
        const controlStrip = facePolys(
            tessellateMeshForBsp(control.mesh, 'A'), control.band.id,
        );
        expect(controlStrip.length).toBeGreaterThan(0);
        const columns = controlStrip.length / 2;
        expect(Number.isInteger(columns)).toBe(true);

        const { mesh, band } = buildDigonCylinder(radius, height);
        const holed = punchCylinderWindow(
            mesh, band, radius, theta0, theta1, z0, z1,
        );
        expect(validateMesh(mesh)).toEqual([]);

        const strip = facePolys(tessellateMeshForBsp(mesh, 'A'), holed.id);
        expect(strip.length).toBeGreaterThan(0);

        // Hole excluded, in (θ, z) — the honest coordinates of the wall.
        for (const p of strip) {
            const c = centroidOf(p);
            const theta = Math.atan2(c.y, c.x);
            const inWindow =
                theta > theta0 + 1e-6 && theta < theta1 - 1e-6 &&
                c.z > z0 + 1e-6 && c.z < z1 - 1e-6;
            expect(inWindow).toBe(false);
        }

        // Closed-form area: the polygonal band under-measures the true
        // cylinder by the chord/arc ratio, so compare against the
        // CONTROL band's area minus the window's polygonal area rather
        // than against πrh directly.
        const windowArea = radius * (theta1 - theta0) * (z1 - z0);
        const lost = totalArea(controlStrip) - totalArea(strip);
        expect(lost / windowArea).toBeGreaterThan(0.999);
        expect(lost / windowArea).toBeLessThan(1.001);

        // Chord budget: no triangle spans more than one grid column,
        // i.e. its angular extent is at most π / columns.
        const maxSpan = Math.PI / columns;
        for (const p of strip) {
            const thetas = p.vertices.map((v) => Math.atan2(v.y, v.x));
            const span = Math.max(...thetas) - Math.min(...thetas);
            expect(span).toBeLessThanOrEqual(maxSpan * (1 + 1e-9));
        }

        expectNoTJunctions3D(strip);

        // Every strip triangle still carries the face back-pointer and
        // the ruled source kind (Phase 6 re-tag contract).
        expect(strip.every((p) => p.sourceFace?.sourceKind === 'ruled')).toBe(true);
        expect(strip.every((p) => p.sourceFace?.meshId === 'A')).toBe(true);
    });

    it('cylinder band window grazing the top rail is trimmed (slivers dropped)', () => {
        const radius = 5;
        const height = 8;
        const { mesh, band } = buildDigonCylinder(radius, height);
        // Top edge a hair below the rail: the hole ring's `v` lands at
        // 1 − 1.25e-10, so the clipped cells above it are slivers.
        const holed = punchCylinderWindow(
            mesh, band, radius, Math.PI / 3, (2 * Math.PI) / 3, 4,
            height - 1e-9,
        );
        const strip = facePolys(tessellateMeshForBsp(mesh, 'A'), holed.id);
        expect(strip.length).toBeGreaterThan(0);
        for (const p of strip) {
            const c = centroidOf(p);
            const theta = Math.atan2(c.y, c.x);
            const inWindow =
                theta > Math.PI / 3 + 1e-6 && theta < (2 * Math.PI) / 3 - 1e-6 &&
                c.z > 4 + 1e-6 && c.z < height - 1e-6;
            expect(inWindow).toBe(false);
        }
        // No sliver survived: every emitted triangle has real area.
        for (const p of strip) expect(triangleArea(p)).toBeGreaterThan(1e-9);
        expectNoTJunctions3D(strip);
    });

    it('BOUNDARY: an unholed curved band is byte-for-byte unchanged', () => {
        const a = buildDigonCylinder(5, 8);
        const b = buildDigonCylinder(5, 8);
        const pa = facePolys(tessellateMeshForBsp(a.mesh, 'A'), a.band.id);
        const pb = facePolys(tessellateMeshForBsp(b.mesh, 'A'), b.band.id);
        expect(pa.length).toBe(pb.length);
        for (let i = 0; i < pa.length; i++) {
            for (let j = 0; j < 3; j++) {
                expect(pa[i].vertices[j].equals(pb[i].vertices[j])).toBe(true);
            }
            expect(pa[i].normal.equals(pb[i].normal)).toBe(true);
        }
    });
});

describe('TessellationGateway — residual holed-curved rejections', () => {
    it('a holed CLOSED band (monogon wall) is TRIMMED now — the seam moves '
        + 'off the hole', () => {
        // This assertion is the inverted form of the one that locked the
        // `closed-band-wall` rejection: it used to demand a thrown
        // `BooleanTessellationRejection`. The rejection survives only
        // where the rings leave no ruling free to serve as the seam; the
        // full matrix (straddling hole, two holes, the wrapping case
        // that still rejects, and the Boolean acceptance numbers) is in
        // `./TessellationGateway.closedBand.test.ts`.
        const radius = 5;
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1),
        );
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, 8);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        const wall = Array.from(mesh.faces.values()).find(
            (f) => f.surface.kind === 'ruled',
        )!;
        const corners = [
            onCylinder(radius, Math.PI / 4, 3),
            onCylinder(radius, Math.PI / 2, 3),
            onCylinder(radius, Math.PI / 2, 5),
            onCylinder(radius, Math.PI / 4, 5),
        ];
        addPolygonLoop(mesh, corners);
        expect(mesh.faces.get(wall.id)!.innerLoops.length).toBe(1);

        const polys = tessellateMeshForBsp(mesh, 'A');
        const band = facePolys(polys, wall.id);
        expect(band.length).toBeGreaterThan(64);
        // The hole is really excluded: the emitted lateral area is the
        // full band minus the window patch, not the full band.
        const full = 2 * Math.PI * radius * 8;
        const hole = radius * (Math.PI / 4) * 2;
        expect(totalArea(band)).toBeLessThan(full - hole);
        expect(totalArea(band)).toBeGreaterThan((full - hole) * 0.999);
        expect(BooleanTessellationRejection).toBeDefined();
        expect(BSP_HOLED_CURVED_FACE_TAG).toBe('bsp-holed-curved-face');
    });

    it('an inner loop that is not ON the surface is rejected, not silently trimmed', () => {
        const radius = 5;
        const { mesh, band } = buildDigonCylinder(radius, 8);
        // Loop floating 1.5 units outside the wall — its (u, v)
        // pre-image would place the window somewhere it isn't.
        const corners = [
            onCylinder(radius + 1.5, Math.PI / 3, 3),
            onCylinder(radius + 1.5, (2 * Math.PI) / 3, 3),
            onCylinder(radius + 1.5, (2 * Math.PI) / 3, 5),
            onCylinder(radius + 1.5, Math.PI / 3, 5),
        ];
        const before = new Set(mesh.faces.keys());
        addPolygonLoop(mesh, corners);
        const pane = Array.from(mesh.faces.values()).find((f) => !before.has(f.id))!;
        mesh.punchHole(mesh.faces.get(band.id)!, pane.outerLoop!.twin!);

        let caught: unknown = null;
        try {
            tessellateMeshForBsp(mesh, 'A');
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(BooleanTessellationRejection);
        expect((caught as BooleanTessellationRejection).reason)
            .toBe('inner-loop-off-surface');
    });
});

/**
 * Plan 041 P3 (class 7 D2): the off-surface band of a hole outline is
 * 1e-3 of the face's diameter, with no floor at 1, so the same cylinder
 * at k× the size takes a window on its wall and refuses one 1% of the
 * radius off it.
 */
describe('TessellationGateway — the hole-outline residual at any size', () => {
    /** Tessellate a k-scaled digon cylinder with a window `lift·k` outside its wall; the rejection reason, or null. */
    function windowAt(k: number, lift: number): string | null {
        const radius = 5 * k;
        const { mesh, band } = buildDigonCylinder(radius, 8 * k);
        const r = radius + lift * k;
        const corners = [
            onCylinder(r, Math.PI / 3, 3 * k),
            onCylinder(r, (2 * Math.PI) / 3, 3 * k),
            onCylinder(r, (2 * Math.PI) / 3, 5 * k),
            onCylinder(r, Math.PI / 3, 5 * k),
        ];
        const before = new Set(mesh.faces.keys());
        addPolygonLoop(mesh, corners);
        const pane = Array.from(mesh.faces.values()).find((f) => !before.has(f.id))!;
        mesh.punchHole(mesh.faces.get(band.id)!, pane.outerLoop!.twin!);
        try {
            tessellateMeshForBsp(mesh, 'A');
            return null;
        } catch (err) {
            if (err instanceof BooleanTessellationRejection) return err.reason;
            throw err;
        }
    }

    it.each([1e-3, 1, 1e3])('a window on the wall is trimmed at %s× the size', (k) => {
        expect(windowAt(k, 0)).toBeNull();
    });

    it.each([1e-3, 1, 1e3])('a window a hundredth of the radius off the wall is refused at %s× the size', (k) => {
        expect(windowAt(k, 0.05)).toBe('inner-loop-off-surface');
    });
});

describe('MeshBoolean with a holed curved operand (scope boundary)', () => {
    /**
     * What a full `meshDifference` can and cannot show here.
     *
     * **The arc-cap gap this describe originally locked is CLOSED.** When inner-loop
     * trimming shipped, `pushPlanarFace` triangulated a planar face from its
     * OUTER-LOOP VERTICES ONLY and never densified an arc boundary edge,
     * so a cylinder's caps either chorded their boundary or emitted
     * nothing at all (a digon cap has 2 vertices → `< 3` → dropped) next
     * to a wall emitted at full strip density: the soup opened along
     * every arc and NO closed solid with a curved wall could be
     * Boolean'd. That is fixed — `pushPlanarFace` consumes the shared
     * per-edge densification, curved facets carry their own supporting
     * plane, and an unholed digon cylinder now differences to a
     * watertight solid. That contract lives in
     * `./TessellationGateway.arcBounded.test.ts`; the caps-are-emitted
     * half is re-asserted below so this file's fixture stays honest.
     *
     * **What still blocks THIS fixture.** Two things, neither of them the
     * holed-curved rejection:
     *
     *  1. `punchCylinderWindow` leaves the coincident chord-rectangle
     *     "pane" face in the mesh (that is how it registers the band's
     *     inner loop without the router), so the operand is a shell with
     *     an interior face rather than a clean solid. An offset-through
     *     in the app consumes the pane; the fixture cannot.
     *  2. The trimmed band re-densifies its hole ring against the strip's
     *     `u`-grid (that is what keeps the chord budget — see
     *     `../math/RuledStripTrim.ts`), so a window rim edge becomes several
     *     sub-segments, while the pane's matching edge is one chord
     *     segment. The rim is therefore T-junctioned between the two
     *     faces.
     *
     *  3. The digon cylinder is wound inside out (signed volume −628),
     *     so a Boolean now refuses it up front as `inverted-operand`
     *     (it used to reach the BSP engine and come back
     *     `numerical-failure` / `open-result`).
     *
     * What this test pins is that the reason is NOT the hole being
     * refused: no `unsupported-input`, no `bsp-holed-curved-face` tag,
     * and the operand is left untouched.
     */
    it('the hole no longer blocks the Boolean; the arc-bounded caps are now emitted', () => {
        const cutter = () => {
            const m = new HalfEdgeMesh();
            addCuboidShell(m, {
                min: new Vector3(2, 3, 3),
                max: new Vector3(8, 7, 6),
            });
            return m;
        };

        const { mesh, band } = buildDigonCylinder(5, 8);
        const holed = punchCylinderWindow(
            mesh, band, 5, Math.PI / 3, (2 * Math.PI) / 3, 3, 5,
        );
        const result = meshDifference(mesh, cutter());
        expect(result.ok).toBe(false);
        if (result.ok) throw new Error('unreachable');
        expect(result.reason).toBe('inverted-operand');
        expect(result.reason).not.toBe('unsupported-input');
        expect(result.detail).not.toContain(BSP_HOLED_CURVED_FACE_TAG);

        // Non-destructive: the operand still validates and still has its
        // window.
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.get(holed.id)!.innerLoops.length).toBe(1);

        // The holed wall IS emitted (trimmed) — and so, now, are the
        // 2-vertex digon caps, at the density of the rails they share
        // with the wall. This assertion is the inverted form of the one
        // that locked the old gap: it used to demand `.toBe(0)`.
        const polys = tessellateMeshForBsp(mesh, 'A');
        expect(facePolys(polys, holed.id).length).toBeGreaterThan(0);
        const caps = Array.from(mesh.faces.values()).filter(
            (f) => f.surface.kind === 'planar' &&
                mesh.getFaceVertices(f, 'outer').length < 3,
        );
        expect(caps.length).toBe(2);
        for (const cap of caps) {
            expect(facePolys(polys, cap.id).length).toBeGreaterThan(100);
        }
    });
});
