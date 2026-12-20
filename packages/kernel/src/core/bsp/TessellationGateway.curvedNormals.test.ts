/**
 * Per-triangle plane normals for CURVED faces in the BSP tessellation
 * gateway.
 *
 * The gateway used to stamp ONE reference normal — the face's
 * corner-loop Newell normal — on every triangle of a curved face. Three
 * things went wrong with that, and this file locks all three:
 *
 *  1. **BSP classification was unsound.** `buildBspTree` takes
 *     `splitter.normal` anchored at `splitter.vertices[0]` as its
 *     splitting plane. On a band whose true normal sweeps, almost none
 *     of the triangles lie in the plane they carry, so a curved splitter
 *     partitioned space with a plane its own polygon is not in.
 *  2. **Winding flipped mid-face.** `emitTriangle` corrected each
 *     triangle's winding against that one reference, so every triangle
 *     more than 90° away from it was inverted — reachable on any band
 *     sweeping past 180°. On the 270° fixture below, `main` emitted 4 of
 *     16 band triangles wound against the other 12.
 *  3. **CLOSED bands emitted nothing.** A monogon (full-circle) wall's
 *     corner loop has only two distinct vertices, so its Newell normal
 *     vanished and the face was skipped outright.
 *
 * **On absolute orientation.** The two-arc lens cylinder used here is an
 * extruded shell whose ruled faces the kernel winds towards the axis;
 * that is the fixture's own pre-existing orientation and this change
 * reproduces it exactly (the emitted vertex order is byte-identical to
 * the previous implementation's on every fixture except the 270° band,
 * where the 4 inverted triangles are corrected). So the assertions here
 * are about **consistency** — one sign per face, and the stored normal
 * tracking the true surface normal up to it. Absolute outwardness is
 * asserted on the monogon cylinder, which is a genuinely closed solid.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import {
    closeBottomFromNullFaceLoop,
    addCuboidShell,
} from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import {
    classifyVertexAgainstPlane,
    type BspPolygon,
} from './BspTree';

// ─── Fixtures ───────────────────────────────────────────────────────

/**
 * Cylinder built from a two-arc "lens" disk extruded along +Z, closed at
 * the bottom. `sweep` is the first arc's sweep in radians; the second
 * arc closes the circle. `sweep = π` gives two 180° bands; `sweep = π/2`
 * gives a 90° band plus the 270° band — the one that reaches past the
 * 90°-from-reference threshold where the old winding correction broke.
 */
function buildLensCylinder(
    radius: number,
    height: number,
    sweep: number,
): { mesh: HalfEdgeMesh; bands: Face[] } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(radius, 0, 0));
    const v2 = mesh.addVertex(
        new Vector3(radius * Math.cos(sweep), radius * Math.sin(sweep), 0),
    );
    const first: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius,
        startAngle: 0,
        sweepAngle: sweep,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, first);
    const second: ArcCurve = {
        type: 'arc',
        center: new Vector3(0, 0, 0),
        normal: new Vector3(0, 0, 1),
        radius,
        startAngle: sweep,
        sweepAngle: 2 * Math.PI - sweep,
        refAxis: new Vector3(1, 0, 0),
    };
    mesh.makeArcEdge(v1, v2, second, false, true);

    const disk = Array.from(mesh.faces.values())[0];
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    const bands = Array.from(mesh.faces.values()).filter(
        (f) => f.surface.kind === 'ruled',
    );
    if (bands.length !== 2) {
        throw new Error(`buildLensCylinder: expected 2 bands, got ${bands.length}`);
    }
    return { mesh, bands };
}

/** Closed monogon cylinder (`makeCircleEdge` disk extruded) + its wall. */
function buildMonogonCylinder(
    radius: number,
    height: number,
): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1),
    );
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, height);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const wall = Array.from(mesh.faces.values()).find(
        (f) => f.surface.kind === 'ruled',
    );
    if (!wall) throw new Error('buildMonogonCylinder: no wall');
    return { mesh, wall };
}

// ─── Helpers ────────────────────────────────────────────────────────

function facePolys(polys: BspPolygon[], faceId: string): BspPolygon[] {
    return polys.filter((p) => p.sourceFace?.faceId === faceId);
}

function centroid(p: BspPolygon): Vector3 {
    return new Vector3()
        .add(p.vertices[0])
        .add(p.vertices[1])
        .add(p.vertices[2])
        .multiplyScalar(1 / 3);
}

/** Triangle area from the vertex positions (independent of `normal`). */
function area(p: BspPolygon): number {
    return new Vector3()
        .subVectors(p.vertices[1], p.vertices[0])
        .cross(new Vector3().subVectors(p.vertices[2], p.vertices[0]))
        .length() / 2;
}

/**
 * The largest perpendicular distance from any of the polygon's vertices
 * to the plane it carries (`anchor = vertices[0]`, `normal`). Zero iff
 * the stored plane genuinely contains the triangle — the property
 * `buildBspTree` relies on when it promotes a polygon to a splitter.
 */
function planeResidual(p: BspPolygon): number {
    let worst = 0;
    for (const v of p.vertices) {
        const d = Math.abs(
            new Vector3().subVectors(v, p.vertices[0]).dot(p.normal),
        );
        if (d > worst) worst = d;
    }
    return worst;
}

/** Unit radial (xy) direction at the polygon's centroid — the axis the
 * true cylinder-wall normal points along, up to sign. */
function radialAt(p: BspPolygon): Vector3 {
    const c = centroid(p);
    return new Vector3(c.x, c.y, 0).normalize();
}

/** Azimuthal extent, in radians, spanned by a strip's triangle centroids. */
function azimuthSpan(strip: readonly BspPolygon[]): number {
    const angles = strip
        .map((p) => {
            const c = centroid(p);
            return Math.atan2(c.y, c.x);
        })
        .sort((a, b) => a - b);
    // The widest gap between consecutive (wrapped) angles is the part of
    // the circle the strip does NOT cover.
    let widestGap = angles[0] + 2 * Math.PI - angles[angles.length - 1];
    for (let i = 1; i < angles.length; i++) {
        widestGap = Math.max(widestGap, angles[i] - angles[i - 1]);
    }
    return 2 * Math.PI - widestGap;
}

// ─── 1. The stored plane contains the triangle ──────────────────────

describe('curved-face polygons carry their OWN plane', () => {
    it('every band triangle lies in the plane it carries', () => {
        const { mesh, bands } = buildLensCylinder(5, 8, Math.PI);
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const band of bands) {
            const strip = facePolys(polys, band.id);
            expect(strip.length).toBeGreaterThan(0);
            for (const p of strip) {
                // Was up to ~2·radius off-plane when every triangle
                // carried the band's single corner-loop Newell normal.
                expect(planeResidual(p)).toBeLessThan(1e-9);
            }
        }
    });

    it('every band vertex classifies `on` against its own polygon plane', () => {
        // The property `buildBspTree` actually consumes: a splitter's
        // own vertices must be on its splitting plane, or the partition
        // it induces is meaningless for that polygon.
        const { mesh, bands } = buildLensCylinder(5, 8, Math.PI);
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const band of bands) {
            for (const p of facePolys(polys, band.id)) {
                for (const v of p.vertices) {
                    expect(
                        classifyVertexAgainstPlane(v, p.vertices[0], p.normal),
                    ).toBe('on');
                }
            }
        }
    });

    it('the stored normal tracks the true surface normal, not one face-level average', () => {
        const { mesh, bands } = buildLensCylinder(5, 8, Math.PI);
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const band of bands) {
            const strip = facePolys(polys, band.id);
            expect(strip.length).toBeGreaterThan(0);
            let worstDeg = 0;
            for (const p of strip) {
                // A cylinder-wall facet's normal is radial up to its own
                // half-angle; sign is the face-level orientation, which
                // the consistency tests below pin separately.
                const align = Math.abs(p.normal.dot(radialAt(p)));
                const angle = Math.acos(Math.min(1, align));
                worstDeg = Math.max(worstDeg, (angle * 180) / Math.PI);
            }
            // A single face-level normal is ~90° out at the band's ends.
            expect(worstDeg).toBeLessThan(5);
        }
    });

    it('a planar face still shares ONE analytic normal across its triangles', () => {
        // The change is scoped to curved faces: co-planar triangles must
        // keep a bitwise-identical normal so the coplanar-resolve
        // grouping still bins them together.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        const polys = tessellateMeshForBsp(mesh, 'A');
        expect(polys.length).toBe(12);
        const byFace = new Map<string, BspPolygon[]>();
        for (const p of polys) {
            const id = p.sourceFace!.faceId;
            byFace.set(id, [...(byFace.get(id) ?? []), p]);
        }
        expect(byFace.size).toBe(6);
        for (const group of byFace.values()) {
            expect(group.length).toBe(2);
            expect(group[1].normal.equals(group[0].normal)).toBe(true);
        }
    });
});

// ─── 2. Winding stays consistent past 90° ───────────────────────────

/** Count how many of a strip's triangles wind towards / away from the
 * cylinder axis. A correctly emitted face is unanimous. */
function windingSplit(
    strip: readonly BspPolygon[],
): { outward: number; inward: number } {
    let outward = 0;
    let inward = 0;
    for (const p of strip) {
        const geometric = new Vector3()
            .subVectors(p.vertices[1], p.vertices[0])
            .cross(new Vector3().subVectors(p.vertices[2], p.vertices[0]));
        if (geometric.dot(radialAt(p)) >= 0) outward++;
        else inward++;
    }
    return { outward, inward };
}

describe('curved-face winding is resolved once per face', () => {
    it('a 270° band winds the same way along its WHOLE sweep', () => {
        // The regression: the old per-triangle correction against one
        // reference normal inverted every triangle more than 90° away
        // from it, so this band emitted inward- and outward-facing
        // triangles side by side (4 of 16 at the coarse density).
        const { mesh, bands } = buildLensCylinder(4, 6, Math.PI / 2);
        const polys = tessellateMeshForBsp(mesh, 'A');

        let widest = 0;
        for (const band of bands) {
            const strip = facePolys(polys, band.id);
            expect(strip.length).toBeGreaterThan(0);
            const { outward, inward } = windingSplit(strip);
            expect(Math.min(outward, inward)).toBe(0);
            widest = Math.max(widest, azimuthSpan(strip));
        }
        // Sanity: one band really does sweep past 180°, so the >90°
        // regime that broke the old correction is exercised.
        expect(widest).toBeGreaterThan(Math.PI);
    });

    it('the same holds at the default (fine) chord density', () => {
        const { mesh, bands } = buildLensCylinder(4, 6, Math.PI / 2);
        const coarse = tessellateMeshForBsp(mesh, 'A', 0.5);
        const fine = tessellateMeshForBsp(mesh, 'A', 1e-4);
        for (const band of bands) {
            for (const polys of [coarse, fine]) {
                const { outward, inward } = windingSplit(
                    facePolys(polys, band.id),
                );
                expect(Math.min(outward, inward)).toBe(0);
            }
        }
        expect(fine.length).toBeGreaterThan(coarse.length);
    });

    it('CCW winding relative to the stored normal holds by construction', () => {
        const { mesh, bands } = buildLensCylinder(5, 8, Math.PI);
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const band of bands) {
            for (const p of facePolys(polys, band.id)) {
                const cross = new Vector3()
                    .subVectors(p.vertices[1], p.vertices[0])
                    .cross(
                        new Vector3().subVectors(p.vertices[2], p.vertices[0]),
                    );
                expect(cross.dot(p.normal)).toBeGreaterThan(0);
            }
        }
    });
});

// ─── 3. The grid kinds get the same treatment ───────────────────────

describe('grid-tessellated curved faces carry their own planes', () => {
    /** A curved cubic-Bezier directrix — the cheapest tangent-developable
     * fixture in the repo (shared with `TessellationGateway.test.ts`). */
    function buildTangentDevelopable(): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeTangentDevelopableFace(
            {
                type: 'bezier-cubic',
                controls: [
                    new Vector3(0, 0, 0),
                    new Vector3(1, 1, 0.3),
                    new Vector3(2, 1, 0.7),
                    new Vector3(3, 0, 1),
                ],
            },
            [0.2, 1.0],
        );
        if (!face) throw new Error('no tangent-developable face');
        return { mesh, face };
    }

    it('every tangent-developable triangle lies in the plane it carries', () => {
        const { mesh, face } = buildTangentDevelopable();
        const grid = facePolys(tessellateMeshForBsp(mesh, 'A'), face.id);
        expect(grid.length).toBeGreaterThan(0);
        for (const p of grid) {
            expect(planeResidual(p)).toBeLessThan(1e-9);
            for (const v of p.vertices) {
                expect(
                    classifyVertexAgainstPlane(v, p.vertices[0], p.normal),
                ).toBe('on');
            }
        }
    });

    it('a doubly-curved patch stores DISTINCT normals, not one repeated', () => {
        // The point of the change: the stored normal has to vary with the
        // surface. One shared reference would collapse to a single value.
        const { mesh, face } = buildTangentDevelopable();
        const grid = facePolys(tessellateMeshForBsp(mesh, 'A'), face.id);
        const distinct = new Set(
            grid.map(
                (p) =>
                    `${p.normal.x.toFixed(6)},${p.normal.y.toFixed(6)},` +
                    `${p.normal.z.toFixed(6)}`,
            ),
        );
        expect(distinct.size).toBeGreaterThan(10);
    });

    it('the resolved orientation is unanimous across the patch', () => {
        const { mesh, face } = buildTangentDevelopable();
        const grid = facePolys(tessellateMeshForBsp(mesh, 'A'), face.id);
        for (const p of grid) {
            const cross = new Vector3()
                .subVectors(p.vertices[1], p.vertices[0])
                .cross(new Vector3().subVectors(p.vertices[2], p.vertices[0]));
            expect(cross.dot(p.normal)).toBeGreaterThan(0);
        }
        // All facet normals share a half-space with the patch's mean (the
        // cells are wound as the face's loops run in (u, v), ADR-108 K4).
        const mean = new Vector3();
        for (const p of grid) mean.addScaledVector(p.normal, area(p));
        mean.normalize();
        for (const p of grid) {
            expect(p.normal.dot(mean)).toBeGreaterThan(0);
        }
    });
});

// ─── 4. Closed (monogon) bands now tessellate ───────────────────────

describe('closed-band (monogon) walls tessellate', () => {
    it('an UNHOLED full-circle wall emits polygons instead of being dropped', () => {
        const radius = 5;
        const height = 8;
        const { mesh, wall } = buildMonogonCylinder(radius, height);
        // The precondition for the old skip: the corner loop has only
        // two distinct positions, so its Newell normal vanishes.
        const distinct = new Set(
            mesh.getFaceVertices(wall, 'outer').map(
                (v) => `${v.position.x},${v.position.y},${v.position.z}`,
            ),
        );
        expect(distinct.size).toBe(2);

        const strip = facePolys(tessellateMeshForBsp(mesh, 'A'), wall.id);
        expect(strip.length).toBeGreaterThan(0);

        // Closed form: the band's area is the full lateral surface.
        // Inscribed facets under-report by the chord sagitta.
        const total = strip.reduce((s, p) => s + area(p), 0);
        const exact = 2 * Math.PI * radius * height;
        expect(total).toBeLessThanOrEqual(exact + 1e-6);
        expect(total).toBeGreaterThan(exact * 0.99);
    });

    it('every full-circle wall triangle is radially outward and on its own plane', () => {
        // The monogon cylinder IS a closed solid, so "outward" is
        // absolute here — unlike the lens fixture above.
        const { mesh, wall } = buildMonogonCylinder(5, 8);
        const strip = facePolys(tessellateMeshForBsp(mesh, 'A'), wall.id);
        expect(strip.length).toBeGreaterThan(0);
        for (const p of strip) {
            expect(p.normal.dot(radialAt(p))).toBeGreaterThan(0.9);
            expect(Math.abs(p.normal.z)).toBeLessThan(1e-9);
            expect(planeResidual(p)).toBeLessThan(1e-9);
        }
        // The whole circle is covered: normals reach every quadrant.
        const quadrants = new Set(
            strip.map(
                (p) => `${p.normal.x >= 0 ? '+' : '-'}${p.normal.y >= 0 ? '+' : '-'}`,
            ),
        );
        expect(quadrants.size).toBe(4);
        expect(azimuthSpan(strip)).toBeGreaterThan(2 * Math.PI - 0.6);
    });

    it('triangle count scales with the chord budget', () => {
        const { mesh, wall } = buildMonogonCylinder(5, 8);
        const coarse = facePolys(tessellateMeshForBsp(mesh, 'A', 1.0), wall.id);
        const fine = facePolys(tessellateMeshForBsp(mesh, 'A', 1e-4), wall.id);
        expect(coarse.length).toBeGreaterThan(0);
        expect(fine.length).toBeGreaterThan(coarse.length);
    });
});
