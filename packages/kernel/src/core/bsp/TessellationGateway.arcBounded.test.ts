/**
 * Arc-bounded PLANAR faces on the BSP Boolean path — the closure of a
 * gap filed earlier as its own follow-up.
 *
 * `pushPlanarFace` used to build its `earcut` input from
 * `mesh.getFaceVertices(face, 'outer')` — outer-loop VERTICES only —
 * and never densified a curved boundary edge. Two consequences, both
 * silent:
 *
 *  - a **digon** cap (a disk bounded by two 180° arcs: 2 vertices)
 *    yielded `outerVerts.length < 3` and emitted ZERO triangles, so the
 *    face simply vanished from the Boolean input;
 *  - a cap with ≥3 corners and arc edges was triangulated as a
 *    straight-chord polygon, so the region between chord and arc was
 *    missing.
 *
 * Meanwhile the adjacent ruled wall was emitted at full strip density,
 * so the soup opened along every arc and `MeshBoolean`'s watertight
 * postcondition failed with `numerical-failure` / `open-result`: NO
 * closed solid with a curved wall could be Boolean'd, holes or not.
 *
 * Closing it took TWO independent fixes, and neither is sufficient
 * alone:
 *
 *  1. **`emitCurvedTriangle`** (landed separately as a
 *     follow-on) — a curved facet carries its OWN supporting plane
 *     instead of the face's corner-loop Newell normal. `buildBspTree`
 *     takes the splitter plane to be `(vertices[0], normal)`, so a
 *     half-cylinder band's facets used to partition space with a roughly
 *     TANGENTIAL plane and the recombination leaked along the cut even
 *     once the caps were dense.
 *  2. **`BspEdgeSampler`** (this change) — one per-EDGE densification
 *     shared by every emitter, so two faces meeting on a curved edge
 *     emit the identical points along it. The planar ear-clip consumes
 *     that dense boundary (outer loop and inner loops), and the ruled
 *     strip reads its `N` off the same map rather than re-deriving it.
 *
 * The complementarity is visible on the plainest case: `emitCurvedTriangle` made an
 * unholed MONOGON wall emit; this change makes its monogon CAPS emit;
 * only together does a plain cylinder raised from a circle Boolean.
 *
 * The digon fixture is the one the holed-curved-band tests use, oriented OUTWARD (see
 * {@link buildDigonCylinder}) because `MeshBoolean` validates its
 * operands' assembled soup with `componentSign '+1'`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import {
    closeBottomFromNullFaceLoop,
    addCuboidShell,
} from '../half-edge/CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import { meshDifference } from './MeshBoolean';
import type { BspPolygon } from './BspTree';

// ─── Fixtures ───────────────────────────────────────────────────────

const RADIUS = 5;
const HEIGHT = 8;

/**
 * Closed cylinder whose wall is TWO 180° ruled bands (a digon disk
 * extruded) plus the two digon caps — the fixture, but
 * OUTWARD-oriented.
 *
 * **Why the disk is authored at `z = HEIGHT` and extruded DOWN.**
 * `detectFace` gives the digon disk a clockwise-in-XY outer loop (its
 * Newell normal is `−Z`), so extruding along `+Z` produces an
 * inward-facing shell — a void, in ADR-005 terms — whose signed volume
 * is `−πr²h`. `MeshBoolean` validates with `componentSign '+1'`, so the
 * operand has to be a solid: author the cap on top and sweep down, which
 * extrudes along the disk's own normal and lands the solid on
 * `z ∈ [0, HEIGHT]` outward-oriented. (The fixture extrudes up and
 * is therefore inverted; that was invisible there because those tests
 * only assert on gateway output, and because the validator's
 * signed-volume rule cannot see a 2-vertex cap loop.)
 */
function buildDigonCylinder(): { mesh: HalfEdgeMesh; bands: Face[]; caps: Face[] } {
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(new Vector3(RADIUS, 0, HEIGHT));
    const v2 = mesh.addVertex(new Vector3(-RADIUS, 0, HEIGHT));
    const arc = (startAngle: number): ArcCurve => ({
        type: 'arc',
        center: new Vector3(0, 0, HEIGHT),
        normal: new Vector3(0, 0, 1),
        radius: RADIUS,
        startAngle,
        sweepAngle: Math.PI,
        refAxis: new Vector3(1, 0, 0),
    });
    mesh.makeArcEdge(v1, v2, arc(0));
    mesh.makeArcEdge(v1, v2, arc(Math.PI), false, true);
    const disk = Array.from(mesh.faces.values())[0];
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, -HEIGHT);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    const bands = Array.from(mesh.faces.values()).filter(
        (f) => f.surface.kind === 'ruled' && !isEffectivelyPlanar(mesh, f),
    );
    const caps = Array.from(mesh.faces.values()).filter(
        (f) => f.surface.kind === 'planar',
    );
    if (bands.length !== 2 || caps.length !== 2) {
        throw new Error(
            `buildDigonCylinder: expected 2 bands + 2 caps, got ` +
            `${bands.length} + ${caps.length}`,
        );
    }
    return { mesh, bands, caps };
}

/**
 * The outward digon cylinder with a window punched into its +Y band —
 * the configuration that exposes the tier-3 hole-rim contract.
 *
 * The window is registered with `punchHole` rather than by drawing,
 * because `detectFace` declines to route a loop drawn on a curved band
 * as an inner loop (its planar branch finds the on-cylinder vertices
 * off-plane). The resulting "pane" face is not a fixture artifact to be
 * apologized for: it is the face ACROSS the rim, and having one is the
 * whole point here — a real offset-through leaves the window's mouth
 * walls in the same position.
 *
 * θ runs INCREASING, which is the inner-loop winding that validates
 * against this shell's outward orientation (the fixture, whose
 * shell is inverted, needs θ decreasing).
 */
function buildDigonCylinderWithWindow(): { mesh: HalfEdgeMesh; band: Face; pane: Face } {
    const { mesh, bands } = buildDigonCylinder();
    const band = bands.find((f) => {
        const rail = (f.surface as { railA: HalfEdge }).railA;
        return sampleHalfEdgeUniform(rail, 3)[1].y > 0;
    })!;
    const onCyl = (t: number, z: number) =>
        new Vector3(RADIUS * Math.cos(t), RADIUS * Math.sin(t), z);
    const corners = [
        onCyl(Math.PI / 3, 3), onCyl((2 * Math.PI) / 3, 3),
        onCyl((2 * Math.PI) / 3, 5), onCyl(Math.PI / 3, 5),
    ];
    const before = new Set(mesh.faces.keys());
    const v0 = mesh.addVertex(corners[0]);
    const v1 = mesh.makeEdgeVertex(v0, corners[1]).vertex;
    const v2 = mesh.makeEdgeVertex(v1, corners[2]).vertex;
    const v3 = mesh.makeEdgeVertex(v2, corners[3]).vertex;
    mesh.makeFaceEdge(v3, v0);
    const pane = [...mesh.faces.values()].find((f) => !before.has(f.id));
    if (!pane) throw new Error('buildDigonCylinderWithWindow: no pane face');
    const fresh = mesh.faces.get(band.id)!;
    if (fresh.innerLoops.length === 0) mesh.punchHole(fresh, pane.outerLoop!.twin!);
    if (fresh.innerLoops.length !== 1) {
        throw new Error(`expected 1 inner loop, got ${fresh.innerLoops.length}`);
    }
    return { mesh, band: fresh, pane };
}

/** A standalone full-circle disk: ONE monogon planar face whose outer
 * loop is a single self-loop arc half-edge (1 corner vertex). */
function buildMonogonDisk(radius: number): { mesh: HalfEdgeMesh; disk: Face } {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0), radius, new Vector3(0, 0, 1),
    );
    return { mesh, disk: face };
}

function cuboid(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

// ─── Helpers ────────────────────────────────────────────────────────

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

/** Divergence-theorem signed volume of a triangle soup. Positive for an
 * outward-oriented closed shell. */
function soupSignedVolume(polys: readonly BspPolygon[]): number {
    let sum = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        sum += a.dot(new Vector3().crossVectors(b, c)) / 6;
    }
    return sum;
}

/**
 * A densified circular cap is the regular polygon INSCRIBED on its
 * circle (the boundary samples land on the arc, evenly spaced in the
 * parameter), so its area is exactly `½·n·r²·sin(2π/n)` for the `n`
 * distinct rim points emitted — closed form, with no dependence on the
 * gateway's density constants. The chorded-boundary bug this locks
 * against would show up as a much smaller area (a 2-corner digon cap
 * emitted NOTHING at all); a hole-filling bug as a larger one.
 */
function expectInscribedDiskArea(
    polys: readonly BspPolygon[],
    radius: number,
): void {
    const rim = new Set<string>();
    for (const p of polys) for (const v of p.vertices) rim.add(key(v));
    const n = rim.size;
    expect(n).toBeGreaterThan(32);
    const inscribed = 0.5 * n * radius * radius * Math.sin((2 * Math.PI) / n);
    expect(totalArea(polys)).toBeCloseTo(inscribed, 9);
    // And it approaches — never exceeds — the true disk.
    const exact = Math.PI * radius * radius;
    expect(inscribed).toBeLessThan(exact);
    expect(inscribed).toBeGreaterThan(exact * 0.998);
}

const key = (p: Vector3) =>
    `${p.x.toFixed(9)},${p.y.toFixed(9)},${p.z.toFixed(9)}`;

/** No emitted vertex splits another triangle's edge — the structural
 * crack-freeness check (a T-junction is how a density mismatch leaks). */
function expectNoTJunctions(polys: readonly BspPolygon[]): void {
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
                if (p.clone().addScaledVector(d, s).distanceTo(w) < 1e-9) {
                    offenders.push(`${k} splits a triangle edge`);
                }
            }
        }
    }
    expect(offenders).toEqual([]);
}

// ─── The arc-bounded planar boundary ────────────────────────────────

describe('pushPlanarFace densifies arc boundaries', () => {
    it('a digon cap is emitted at all (it used to vanish: 2 vertices < 3)', () => {
        const { mesh, caps } = buildDigonCylinder();
        // The premise: both caps really do have only 2 corner vertices,
        // which is what the old `< 3` guard tripped on.
        for (const cap of caps) {
            expect(mesh.getFaceVertices(cap, 'outer').length).toBe(2);
        }
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const cap of caps) {
            expect(facePolys(polys, cap.id).length).toBeGreaterThan(100);
        }
    });

    it('a monogon (full-circle) disk is emitted too (1 vertex < 3)', () => {
        const { mesh, disk } = buildMonogonDisk(3);
        expect(mesh.getFaceVertices(disk, 'outer').length).toBe(1);
        const polys = tessellateMeshForBsp(mesh, 'A');
        const emitted = facePolys(polys, disk.id);
        expect(emitted.length).toBeGreaterThan(10);
        expectInscribedDiskArea(emitted, 3);
    });

    it('the digon caps now carry the disk area, not a chord sliver', () => {
        const { mesh, caps } = buildDigonCylinder();
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const cap of caps) {
            expectInscribedDiskArea(facePolys(polys, cap.id), RADIUS);
        }
    });

    it('a straight-edged face is unchanged — same triangles as the ' +
        'corner-vertex path', () => {
        const box = cuboid(new Vector3(0, 0, 0), new Vector3(2, 3, 4));
        const polys = tessellateMeshForBsp(box, 'A');
        // A cuboid is 6 quads → 12 triangles, exactly as before the
        // densification landed. Every emitted point is a mesh vertex (no
        // synthetic samples were introduced on a `line` edge).
        expect(polys.length).toBe(12);
        const meshVerts = new Set(
            Array.from(box.vertices.values()).map((v) => key(v.position)),
        );
        for (const p of polys) {
            for (const v of p.vertices) expect(meshVerts.has(key(v))).toBe(true);
        }
        expect(totalArea(polys)).toBeCloseTo(2 * (2 * 3 + 3 * 4 + 2 * 4), 9);
    });
});

// ─── The shared per-edge density (no T-junction on the seam) ─────────

describe('BspEdgeSampler shares one density per edge', () => {
    it('the cap boundary and the wall rail agree point-for-point', () => {
        const { mesh, bands, caps } = buildDigonCylinder();
        const polys = tessellateMeshForBsp(mesh, 'A');

        // Every point a cap emits on the z = HEIGHT plane must also be a
        // point some band emits there, and vice versa. That set equality
        // IS the seam contract: matched counts alone would leave the two
        // sides evaluating `i/(N−1)` versus `1 − i/(N−1)`.
        const onPlane = (v: Vector3) => Math.abs(v.z - HEIGHT) < 1e-9;
        const capRim = new Set<string>();
        for (const cap of caps) {
            for (const p of facePolys(polys, cap.id)) {
                for (const v of p.vertices) if (onPlane(v)) capRim.add(key(v));
            }
        }
        const bandRim = new Set<string>();
        for (const band of bands) {
            for (const p of facePolys(polys, band.id)) {
                for (const v of p.vertices) if (onPlane(v)) bandRim.add(key(v));
            }
        }
        expect(capRim.size).toBeGreaterThan(64);
        expect([...capRim].sort()).toEqual([...bandRim].sort());
    });

    it('the whole operand soup is T-junction-free', () => {
        const { mesh } = buildDigonCylinder();
        expectNoTJunctions(tessellateMeshForBsp(mesh, 'A'));
    });

    it('the operand soup assembles into a watertight outward solid', () => {
        const { mesh } = buildDigonCylinder();
        const polys = tessellateMeshForBsp(mesh, 'A');
        // Outward: the divergence-theorem volume is +πr²h up to the
        // inscribed-polygon deficit.
        const exact = Math.PI * RADIUS * RADIUS * HEIGHT;
        expect(soupSignedVolume(polys)).toBeGreaterThan(exact * 0.999);
        expect(soupSignedVolume(polys)).toBeLessThanOrEqual(exact);

        const plain = assembleBrep(polys);
        expect(validateMesh(plain, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(plain);
        expect(V - E + F - H).toBe(2);
        expect(C).toBe(1);
        expect(G).toBe(0);
    });
});

// ─── Curved facets carry their own plane ────────────────────────────

describe('emitCurvedTriangle stores the facet plane, not the face normal', () => {
    it('every ruled-strip triangle`s stored normal IS its own', () => {
        const { mesh, bands } = buildDigonCylinder();
        const polys = tessellateMeshForBsp(mesh, 'A');
        for (const band of bands) {
            const emitted = facePolys(polys, band.id);
            expect(emitted.length).toBeGreaterThan(0);
            for (const p of emitted) {
                const [a, b, c] = p.vertices;
                const own = new Vector3()
                    .subVectors(b, a)
                    .cross(new Vector3().subVectors(c, a))
                    .normalize();
                // Unit length, and identical to the polygon's own
                // geometry — so `(vertices[0], normal)` really is the
                // triangle's supporting plane.
                expect(p.normal.length()).toBeCloseTo(1, 9);
                expect(p.normal.dot(own)).toBeCloseTo(1, 9);
            }
        }
    });

    it('the facet planes sweep the wall — they are NOT one shared ' +
        'tangential plane', () => {
        const { mesh, bands } = buildDigonCylinder();
        const polys = tessellateMeshForBsp(mesh, 'A');
        // The old convention gave every facet of the +Y band the corner
        // loop's Newell normal (±Y, because all four corners sit in the
        // y = 0 plane). An honest cylinder wall has facet normals
        // spanning the full half-circle, and each is radial: n · r̂ ≈ 1.
        for (const band of bands) {
            const normals = facePolys(polys, band.id).map((p) => p.normal);
            const distinct = new Set(normals.map(key));
            expect(distinct.size).toBeGreaterThan(32);
            for (const p of facePolys(polys, band.id)) {
                const centroid = p.vertices[0].clone()
                    .add(p.vertices[1]).add(p.vertices[2]).divideScalar(3);
                const radial = new Vector3(centroid.x, centroid.y, 0).normalize();
                // Outward-facing and radial to within the facet's own
                // chord-induced tilt.
                expect(p.normal.dot(radial)).toBeGreaterThan(0.99);
            }
        }
    });
});

// ─── The Boolean that was impossible ────────────────────────────────

describe('meshDifference on a curved-walled solid', () => {
    it('a cuboid notch out of a digon cylinder returns a watertight solid', () => {
        const { mesh } = buildDigonCylinder();
        // A box biting the wall: (2, 3) is inside the r = 5 circle,
        // (8, 7) outside, so the notch breaks the surface.
        const result = meshDifference(
            mesh, cuboid(new Vector3(2, 3, 3), new Vector3(8, 7, 6)),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);

        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(result.mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
        expect(V - E + F - H).toBe(2);

        // The operand is untouched (the Boolean is non-destructive).
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('a diametral through-cut yields the genus-1 tunnel', () => {
        const { mesh } = buildDigonCylinder();
        // Spans x fully, so the box passes clean through both walls and
        // leaves a tunnel: one shell, genus 1, χ = 2 − 2g = 0.
        const result = meshDifference(
            mesh, cuboid(new Vector3(-9, 1, 3), new Vector3(9, 3, 6)),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);

        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(result.mesh);
        expect(C).toBe(1);
        expect(G).toBe(1);
        expect(V - E + F - H).toBe(0);
    });

    it('a PLAIN cylinder — one full-circle wall, two monogon caps — ' +
        'Booleans, notch and through-cut', () => {
        // The shape the app's Circle + Offset authors, and the reason
        // the two halves of this fix are complementary rather than
        // redundant. An earlier change made the monogon WALL emit (its winding no
        // longer needs a corner-loop Newell normal, which vanishes on a
        // 2-vertex loop); this change makes its monogon CAPS emit (1
        // corner vertex used to trip the `< 3` guard). Either alone still
        // leaves the soup open — together the plainest curved solid in
        // the app becomes Boolean-able.
        const mesh = new HalfEdgeMesh();
        const { face: disk } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0), RADIUS, new Vector3(0, 0, 1),
        );
        const baseOuterTwin = disk.outerLoop!.twin!;
        mesh.extrudeFace(disk, HEIGHT);
        closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        const wall = Array.from(mesh.faces.values())
            .filter((f) => f.surface.kind === 'ruled');
        const caps = Array.from(mesh.faces.values())
            .filter((f) => f.surface.kind === 'planar');
        expect(wall.length).toBe(1);
        expect(caps.length).toBe(2);
        // The wall …
        expect(facePolys(polys, wall[0].id).length).toBeGreaterThan(64);
        // … and the caps (this change's half), each a 1-corner monogon
        // loop that used to emit nothing at all.
        for (const cap of caps) {
            expect(mesh.getFaceVertices(cap, 'outer').length).toBe(1);
            expectInscribedDiskArea(facePolys(polys, cap.id), RADIUS);
        }
        // Outward-oriented and watertight as a soup.
        const exact = Math.PI * RADIUS * RADIUS * HEIGHT;
        expect(soupSignedVolume(polys)).toBeGreaterThan(exact * 0.998);
        expect(soupSignedVolume(polys)).toBeLessThanOrEqual(exact);
        expect(validateMesh(assembleBrep(polys), '+1', { expectClosed: true }))
            .toEqual([]);

        // Notch: single genus-0 shell.
        const notch = meshDifference(
            mesh, cuboid(new Vector3(2, 3, 2), new Vector3(8, 7, 6)),
        );
        expect(notch.ok).toBe(true);
        if (!notch.ok) throw new Error(notch.detail);
        expect(validateMesh(notch.mesh, '+1', { expectClosed: true })).toEqual([]);
        let counts = computeEulerPoincareCounts(notch.mesh);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(0);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(2);

        // Diametral through-cut: the genus-1 tunnel.
        const through = meshDifference(
            mesh, cuboid(new Vector3(-9, 1, 2), new Vector3(9, 3, 6)),
        );
        expect(through.ok).toBe(true);
        if (!through.ok) throw new Error(through.detail);
        expect(validateMesh(through.mesh, '+1', { expectClosed: true })).toEqual([]);
        counts = computeEulerPoincareCounts(through.mesh);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(1);
        expect(counts.V - counts.E + counts.F - counts.H).toBe(0);

        // The operand is untouched.
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('the unholed control and the pre-fix failure mode are both gone', () => {
        // Before this landed BOTH of these returned
        // `numerical-failure` / `open-result` — the soup opened along the
        // arcs regardless of what the second operand was.
        const { mesh } = buildDigonCylinder();
        const inside = meshDifference(
            mesh, cuboid(new Vector3(-1, -1, 2), new Vector3(1, 1, 4)),
        );
        expect(inside.ok).toBe(true);
        if (!inside.ok) throw new Error(inside.detail);
        // A wholly-interior cutter leaves a cavity: two shells.
        expect(computeEulerPoincareCounts(inside.mesh).C).toBe(2);
        expect(validateMesh(inside.mesh, '+1', { expectClosed: true })).toEqual([]);
    });
});

// ─── Tier 3: the trimmed band's hole rim ────────────────────────────

describe('BspEdgeSampler tier 3 — hole-ring column crossings', () => {
    it('the holed operand assembles watertight (it used to open along the rim)', () => {
        const { mesh } = buildDigonCylinderWithWindow();
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        const plain = assembleBrep(polys);
        // Before tier 3 this had 47 half-edges with a null twin: the
        // trimmed band clipped its rim at every `u`-column boundary
        // while the pane across the rim emitted a single chord segment.
        expect(validateMesh(plain, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(plain);
        expect(V - E + F - H).toBe(2);
        expect(C).toBe(1);
        expect(G).toBe(0);
    });

    it('the rim is one point set, shared by the band and the face across it', () => {
        const { mesh, band, pane } = buildDigonCylinderWithWindow();
        const polys = tessellateMeshForBsp(mesh, 'A');

        // The window outline in (θ, z): the two horizontal rim edges at
        // z = 3 / z = 5 spanning θ ∈ [60°, 120°], and the two vertical
        // ones at those angles spanning z ∈ [3, 5]. (A plain "radius ==
        // RADIUS and z in range" predicate is far too loose — the band's
        // own strip samples cover that whole region.)
        const T0 = Math.PI / 3, T1 = (2 * Math.PI) / 3;
        const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;
        const within = (x: number, lo: number, hi: number) =>
            x > lo - 1e-9 && x < hi + 1e-9;
        const onRim = (v: Vector3) => {
            if (Math.abs(Math.hypot(v.x, v.y) - RADIUS) > 1e-9) return false;
            const t = Math.atan2(v.y, v.x);
            const onHorizontal =
                (near(v.z, 3) || near(v.z, 5)) && within(t, T0, T1);
            const onVertical =
                (near(t, T0) || near(t, T1)) && within(v.z, 3, 5);
            return onHorizontal || onVertical;
        };
        const collect = (faceId: string) => {
            const out = new Set<string>();
            for (const p of facePolys(polys, faceId)) {
                for (const v of p.vertices) if (onRim(v)) out.add(key(v));
            }
            return out;
        };
        const bandRim = collect(band.id);
        const paneRim = collect(pane.id);
        // The band's clipping really does subdivide the rim — many more
        // than the window's 4 corners — and the pane matches it exactly.
        expect(bandRim.size).toBeGreaterThan(8);
        expect([...paneRim].sort()).toEqual([...bandRim].sort());
    });

    it('the rim follows the WALL, not the chord — the neighbor is pulled ' +
        'onto the curved surface', () => {
        // The window was authored with `LineCurve` edges, so its top and
        // bottom rims are straight chords between on-cylinder corners.
        // The trimmed band has never rendered them that way: it inverts
        // each rim sample to `(u, v)` and re-evaluates through the rail
        // pair, so its rim lies ON the cylinder — a chord/arc disagreement
        // of `R·(1 − cos(Δθ/2))` ≈ 0.67 here, far outside the weld
        // tolerance. Tier 3 resolves that disagreement in the band's
        // favor: the crossings handed to the neighbor are evaluated off
        // the strip's own rail samples, so the flat pane's boundary is
        // pulled out onto the wall too.
        //
        // That is the honest reading — an opening in a curved wall is
        // bounded by a curve lying on the wall, which is exactly what
        // ADR-026's `SurfaceTrim` encodes; a `LineCurve` there is an
        // authoring artifact. It is also the only reading that closes:
        // emitting the chord on the curved side would put the rim off the
        // band's own parameterization.
        const { mesh, pane } = buildDigonCylinderWithWindow();
        const polys = tessellateMeshForBsp(mesh, 'A');
        const paneVerts = new Map<string, Vector3>();
        for (const p of facePolys(polys, pane.id)) {
            for (const v of p.vertices) paneVerts.set(key(v), v);
        }
        // Every point the pane emits lies on the cylinder of radius
        // RADIUS — none sits back on the chord.
        expect(paneVerts.size).toBeGreaterThan(8);
        for (const v of paneVerts.values()) {
            expect(Math.hypot(v.x, v.y)).toBeCloseTo(RADIUS, 9);
        }
        // And the sagitta really is large enough that this matters: the
        // chord midpoint of the top rim is well inside the wall.
        const chordMid = new Vector3(
            RADIUS * Math.cos(Math.PI / 3) + RADIUS * Math.cos((2 * Math.PI) / 3),
            RADIUS * Math.sin(Math.PI / 3) + RADIUS * Math.sin((2 * Math.PI) / 3),
            0,
        ).multiplyScalar(0.5);
        expect(RADIUS - Math.hypot(chordMid.x, chordMid.y)).toBeGreaterThan(0.6);
    });

    it('the whole holed soup is T-junction-free', () => {
        const { mesh } = buildDigonCylinderWithWindow();
        expectNoTJunctions(tessellateMeshForBsp(mesh, 'A'));
    });

    it('the band\'s own triangulation is untouched — only the neighbor ' +
        'densifies', () => {
        // Tier 3 feeds the crossings to the face ACROSS the rim, never
        // back into the strip's own `earcut` input. Feeding them back
        // both multiplied the band's triangle count ~5× and put ring
        // vertices ON the column lines, where they T-junctioned against
        // the next column's pieces. So: the holed band emits the same
        // count it did before tier 3, and the operand's total grows only
        // by the pane's extra rim points.
        //
        // Lock history: 596 under the clip-based triangulation (earcut
        // the whole strip, then clip every triangle to each column it
        // crosses). An earlier change moved the strip to per-column
        // triangulation — columns clear of the window are the untrimmed
        // strip's two triangles — which is 176. Tier 3 is still
        // neighbor-only, so the band's count does not depend on it.
        const { mesh, band } = buildDigonCylinderWithWindow();
        const polys = tessellateMeshForBsp(mesh, 'A');
        const bandTris = facePolys(polys, band.id).length;
        expect(bandTris).toBe(176);
        expect(polys.length).toBeLessThan(700);
    });

    it('an unholed operand is completely unaffected by tier 3', () => {
        const { mesh } = buildDigonCylinder();
        // Exact count: tier 3 only visits faces carrying inner loops, so
        // this is the same 2×128 strip + 2×126 cap soup as before.
        expect(tessellateMeshForBsp(mesh, 'A').length).toBe(508);
    });

    it('a through-cut on the holed cylinder now returns a clean tunnel', () => {
        const { mesh } = buildDigonCylinderWithWindow();
        const result = meshDifference(
            mesh, cuboid(new Vector3(-9, 1, 0.5), new Vector3(9, 3, 1.5)),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(result.mesh);
        expect(C).toBe(1);
        expect(G).toBe(1);
        expect(V - E + F - H).toBe(0);
        // Non-destructive.
        expect(validateMesh(mesh)).toEqual([]);
    });
});
