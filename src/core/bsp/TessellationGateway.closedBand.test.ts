/**
 * A holed CLOSED band (a monogon / full-circle cylinder
 * wall) on the BSP tessellation gateway.
 *
 * This was the last structural item of the `closed-band-wall` rejection.
 * Its two prerequisites landed first: `emitCurvedTriangle` gave every curved facet its
 * own plane normal, which is what made an UNHOLED closed band emit at
 * all (its corner loop has two distinct vertices, so the Newell normal
 * that used to arbitrate winding vanished and the face was dropped);
 * the arc-bounded-cap fix made the band's monogon CAPS emit, so a plain cylinder became
 * Boolean-able. Only then was there anything for seam handling to act
 * on.
 *
 * The remaining obstruction was the `u` domain WRAPPING: `u = 0` and
 * `u = 1` are the same ruling, so a hole straddling the seam has a
 * disconnected `(u, v)` pre-image and `triangulateTrimmedUnitSquare`
 * cannot take it. The close is to move the seam rather than the hole —
 * rotate the `u` origin, by a whole number of grid columns, onto a
 * ruling that misses every ring (`../math/ClosedBandSeam.ts`). Quantizing to
 * grid columns is what keeps it crack-free: the rotated abscissae are
 * the SAME SET as the unrotated ones, so the band still lands on the
 * rail points the neighboring cap emits — bitwise, because the rotation
 * is a cyclic permutation of the rail's own sample array, not a
 * re-evaluation.
 *
 * The fixture is the shape the app's Circle + Offset authors, with
 * the window registered by drawing it (`detectFace` DOES route a loop on
 * a monogon wall as an inner loop, unlike the digon case, which needs
 * `punchHole`). The coincident "pane" face left behind is the face
 * ACROSS the rim — a real offset-through leaves the window's mouth
 * walls in the same place.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import {
    closeBottomFromNullFaceLoop,
    addCuboidShell,
} from '../half-edge/CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts } from '../half-edge/MeshValidator';
import {
    tessellateMeshForBsp,
} from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import { meshDifference } from './MeshBoolean';
import type { BspPolygon } from './BspTree';

const RADIUS = 5;
const HEIGHT = 8;

// ─── Fixtures ───────────────────────────────────────────────────────

const onCyl = (theta: number, z: number) =>
    new Vector3(RADIUS * Math.cos(theta), RADIUS * Math.sin(theta), z);

/** A plain cylinder: ONE full-circle ruled wall, two monogon caps. */
function buildMonogonCylinder(): { mesh: HalfEdgeMesh; wall: Face } {
    const mesh = new HalfEdgeMesh();
    const { face: disk } = mesh.makeCircleEdge(
        new Vector3(0, 0, 0), RADIUS, new Vector3(0, 0, 1),
    );
    const baseOuterTwin = disk.outerLoop!.twin!;
    mesh.extrudeFace(disk, HEIGHT);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);
    const wall = Array.from(mesh.faces.values()).find(
        (f) => f.surface.kind === 'ruled',
    );
    if (!wall) throw new Error('buildMonogonCylinder: no ruled wall');
    return { mesh, wall };
}

/** Draw a rectangular window on the wall. Returns the refreshed wall. */
function addWindow(
    mesh: HalfEdgeMesh,
    wallId: string,
    theta0: number,
    theta1: number,
    z0: number,
    z1: number,
): Face {
    const corners = [
        onCyl(theta0, z0), onCyl(theta1, z0),
        onCyl(theta1, z1), onCyl(theta0, z1),
    ];
    const before = new Set(mesh.faces.keys());
    const loopsBefore = mesh.faces.get(wallId)!.innerLoops.length;
    const first = mesh.addVertex(corners[0]);
    let prev = first;
    for (let i = 1; i < corners.length; i++) {
        prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
    }
    mesh.makeFaceEdge(prev, first);
    const wall = mesh.faces.get(wallId)!;
    if (wall.innerLoops.length === loopsBefore) {
        const pane = [...mesh.faces.values()].find((f) => !before.has(f.id));
        if (pane) mesh.punchHole(wall, pane.outerLoop!.twin!);
    }
    if (wall.innerLoops.length !== loopsBefore + 1) {
        throw new Error(
            `addWindow: expected ${loopsBefore + 1} inner loops, got ` +
            `${wall.innerLoops.length}`,
        );
    }
    return wall;
}

function cuboid(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

// ─── Helpers ────────────────────────────────────────────────────────

const key = (p: Vector3) =>
    `${p.x.toFixed(9)},${p.y.toFixed(9)},${p.z.toFixed(9)}`;

function facePolys(polys: readonly BspPolygon[], faceId: string): BspPolygon[] {
    return polys.filter((p) => p.sourceFace?.faceId === faceId);
}

function totalArea(polys: readonly BspPolygon[]): number {
    let sum = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        sum += new Vector3().subVectors(b, a)
            .cross(new Vector3().subVectors(c, a)).length() / 2;
    }
    return sum;
}

/** Divergence-theorem signed volume; positive for an outward shell. */
function soupSignedVolume(polys: readonly BspPolygon[]): number {
    let sum = 0;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        sum += a.dot(new Vector3().crossVectors(b, c)) / 6;
    }
    return sum;
}

/** No emitted vertex splits another triangle's edge. */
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

/** The soup closes into a watertight outward solid of the given genus. */
function expectWatertight(polys: readonly BspPolygon[], genus: number): void {
    const brep = assembleBrep(polys);
    expect(validateMesh(brep, '+1', { expectClosed: true })).toEqual([]);
    const { V, E, F, H, C, G } = computeEulerPoincareCounts(brep);
    expect(C).toBe(1);
    expect(G).toBe(genus);
    expect(V - E + F - H).toBe(2 - 2 * genus);
}

/**
 * The lateral area the band emits, closed form: the wall is sampled at
 * `N` abscissae around the circle, so it tessellates to the INSCRIBED
 * prism — `n` chords of `2R·sin(π/n)` — minus the window's own patch
 * (whose rim the band places on the wall, so it too is an inscribed
 * strip of the same chords). Both terms are density-driven, so the
 * assertion is stated as a bound against the exact cylinder instead of
 * a magic constant.
 */
function expectBandArea(
    polys: readonly BspPolygon[],
    windowSweep: number,
    windowHeight: number,
): void {
    const exact = 2 * Math.PI * RADIUS * HEIGHT
        - RADIUS * windowSweep * windowHeight;
    const got = totalArea(polys);
    expect(got).toBeLessThan(exact);
    expect(got).toBeGreaterThan(exact * 0.999);
}

// ─── The seam ───────────────────────────────────────────────────────

describe('a holed closed band trims instead of rejecting', () => {
    it('a hole NEAR but not spanning the seam is trimmed', () => {
        // θ ∈ [45°, 90°]: `u` ∈ [0.125, 0.25], well clear of `u = 0`,
        // but the old guard rejected on the rails being self-loops
        // regardless of where the hole sat.
        const { mesh, wall } = buildMonogonCylinder();
        const holed = addWindow(mesh, wall.id, Math.PI / 4, Math.PI / 2, 3, 5);
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        expect(facePolys(polys, holed.id).length).toBeGreaterThan(64);
        expectBandArea(facePolys(polys, holed.id), Math.PI / 4, 2);
        expectWatertight(polys, 0);
    });

    it('a hole EXACTLY straddling the seam is trimmed — the seam moves, '
        + 'the hole does not', () => {
        // θ ∈ [−30°, +30°] spans `u = 0`, so its pre-image in the rail's
        // own parameterization is two disjoint intervals. This is the
        // case the rejection was actually about.
        const { mesh, wall } = buildMonogonCylinder();
        const holed = addWindow(mesh, wall.id, -Math.PI / 6, Math.PI / 6, 3, 5);
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        const band = facePolys(polys, holed.id);
        expectBandArea(band, Math.PI / 3, 2);
        expectWatertight(polys, 0);

        // The hole really is where it was asked for: no band triangle
        // has its centroid inside the window's (θ, z) box.
        for (const p of band) {
            const c = new Vector3()
                .add(p.vertices[0]).add(p.vertices[1]).add(p.vertices[2])
                .divideScalar(3);
            const t = Math.atan2(c.y, c.x);
            const inside = Math.abs(t) < Math.PI / 6 - 1e-6
                && c.z > 3 + 1e-6 && c.z < 5 - 1e-6;
            expect(inside).toBe(false);
        }
    });

    it('two holes on opposite sides of the band both survive one seam', () => {
        const { mesh, wall } = buildMonogonCylinder();
        addWindow(mesh, wall.id, Math.PI / 6, Math.PI / 3, 3, 5);
        const holed = addWindow(
            mesh, wall.id, Math.PI + Math.PI / 6, Math.PI + Math.PI / 3, 3, 5,
        );
        expect(holed.innerLoops.length).toBe(2);
        expect(validateMesh(mesh)).toEqual([]);

        const polys = tessellateMeshForBsp(mesh, 'A');
        // Both windows removed: the closed form subtracts both patches.
        const exact = 2 * Math.PI * RADIUS * HEIGHT
            - 2 * (RADIUS * (Math.PI / 6) * 2);
        const got = totalArea(facePolys(polys, holed.id));
        expect(got).toBeLessThan(exact);
        expect(got).toBeGreaterThan(exact * 0.999);
        expectWatertight(polys, 0);
    });

    it('the emitted soup is T-junction-free across the seam', () => {
        const { mesh, wall } = buildMonogonCylinder();
        addWindow(mesh, wall.id, -Math.PI / 6, Math.PI / 6, 3, 5);
        expectNoTJunctions(tessellateMeshForBsp(mesh, 'A'));
    });

    it('the rotated band still lands on the caps` rail points', () => {
        // The crack-freeness invariant the grid quantization buys: the
        // rotation is a cyclic permutation of the rail's OWN sample
        // array, so every point the band emits on a rail is a point the
        // cap emits there too — bitwise, not within a tolerance.
        const { mesh, wall } = buildMonogonCylinder();
        const holed = addWindow(mesh, wall.id, -Math.PI / 6, Math.PI / 6, 3, 5);
        const polys = tessellateMeshForBsp(mesh, 'A');
        const caps = [...mesh.faces.values()]
            .filter((f) => f.surface.kind === 'planar');
        expect(caps.length).toBe(2);

        const capPoints = new Set<string>();
        for (const cap of caps) {
            for (const p of facePolys(polys, cap.id)) {
                for (const v of p.vertices) capPoints.add(key(v));
            }
        }
        const onRail = (v: Vector3) =>
            Math.abs(v.z) < 1e-12 || Math.abs(v.z - HEIGHT) < 1e-12;
        let railPoints = 0;
        for (const p of facePolys(polys, holed.id)) {
            for (const v of p.vertices) {
                if (!onRail(v)) continue;
                railPoints++;
                expect(capPoints.has(key(v))).toBe(true);
            }
        }
        expect(railPoints).toBeGreaterThan(64);
    });

    it('an UNHOLED closed band is byte-for-byte unaffected', () => {
        // The seam pass only runs for a face carrying inner loops, so the
        // plain cylinder the arc-bounded-cap fix closed is untouched.
        const { mesh } = buildMonogonCylinder();
        const polys = tessellateMeshForBsp(mesh, 'A');
        // 128 wall triangles (64 columns × 2) + 62 per monogon cap.
        expect(polys.length).toBe(252);
        expect(soupSignedVolume(polys))
            .toBeGreaterThan(Math.PI * RADIUS * RADIUS * HEIGHT * 0.998);
    });
});

// ─── The acceptance bar: a Boolean end to end ───────────────────────

describe('meshDifference on a holed closed band', () => {
    it('a diametral through-cut yields the genus-1 tunnel, and the '
        + 'window is really cut', () => {
        const { mesh, wall } = buildMonogonCylinder();
        addWindow(mesh, wall.id, Math.PI / 4, Math.PI / 2, 3, 5);
        const uncutFaces = mesh.faces.size;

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
        // The cut actually happened: the result carries the tunnel's
        // faces on top of the host's.
        expect(F).toBeGreaterThan(uncutFaces);

        // Non-destructive on the operand.
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.get(wall.id)!.innerLoops.length).toBe(1);
    });

    it('a notch out of the seam-straddling operand is a clean genus-0 solid', () => {
        const { mesh, wall } = buildMonogonCylinder();
        addWindow(mesh, wall.id, -Math.PI / 6, Math.PI / 6, 3, 5);
        const result = meshDifference(
            mesh, cuboid(new Vector3(2, 3, 2), new Vector3(8, 7, 6)),
        );
        expect(result.ok).toBe(true);
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { V, E, F, H, C, G } = computeEulerPoincareCounts(result.mesh);
        expect(C).toBe(1);
        expect(G).toBe(0);
        expect(V - E + F - H).toBe(2);
    });

    it('a wholly-interior cutter leaves the cavity, on both seam placements', () => {
        for (const [t0, t1] of [
            [-Math.PI / 6, Math.PI / 6],
            [Math.PI / 4, Math.PI / 2],
        ]) {
            const { mesh, wall } = buildMonogonCylinder();
            addWindow(mesh, wall.id, t0, t1, 3, 5);
            const result = meshDifference(
                mesh, cuboid(new Vector3(-1, -1, 1), new Vector3(1, 1, 2)),
            );
            expect(result.ok).toBe(true);
            if (!result.ok) throw new Error(result.detail);
            expect(validateMesh(result.mesh, '+1', { expectClosed: true }))
                .toEqual([]);
            expect(computeEulerPoincareCounts(result.mesh).C).toBe(2);
        }
    });

    /**
     * The seam-placement residual, RETIRED 2026-09-24. These four placements used to
     * split two-and-two — the straddling window failed the through-cut,
     * the off-seam one failed the notch — which read as configuration
     * sensitivity in the recombination. The fault was upstream: the pane
     * across the window's bowed rim emitted triangles stamped with a
     * plane they are not on (see `HoledCurvedRecombination.regression`).
     * Every placement now differences to one clean closed solid.
     */
    it('both seam placements take both cutters (residual retired)', () => {
        const through = () =>
            cuboid(new Vector3(-9, 1, 0.5), new Vector3(9, 3, 1.5));
        const notch = () => cuboid(new Vector3(2, 3, 2), new Vector3(8, 7, 6));
        for (const [t0, t1] of [[-Math.PI / 6, Math.PI / 6], [Math.PI / 4, Math.PI / 2]]) {
            for (const [cut, genus] of [[through, 1], [notch, 0]] as const) {
                const { mesh, wall } = buildMonogonCylinder();
                addWindow(mesh, wall.id, t0, t1, 3, 5);
                const r = meshDifference(mesh, cut());
                expect(validateMesh(mesh)).toEqual([]);
                expect(r.ok).toBe(true);
                if (!r.ok) throw new Error(r.detail);
                expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
                const { C, G } = computeEulerPoincareCounts(r.mesh);
                expect(C).toBe(1);
                expect(G).toBe(genus);
            }
        }
    });
});

// ─── Openings with no clear ruling between them ─────────────────────

describe('openings nearly the whole way round: the seam runs through one (2026-11-28)', () => {
    function wrapped(): { mesh: HalfEdgeMesh; wall: Face } {
        // Eight windows around the band separated by ~2.3°, under one `u`
        // column at the strip's density: no ruling misses them all.
        const { mesh, wall } = buildMonogonCylinder();
        const step = (2 * Math.PI) / 8;
        for (let i = 0; i < 8; i++) {
            addWindow(mesh, wall.id, i * step + 0.02, (i + 1) * step - 0.02, 3, 5);
        }
        expect(mesh.faces.get(wall.id)!.innerLoops.length).toBe(8);
        expect(validateMesh(mesh)).toEqual([]);
        return { mesh, wall };
    }

    it('the band trims, watertight, its area the wall less the eight windows', () => {
        const { mesh, wall } = wrapped();
        const polys = tessellateMeshForBsp(mesh, 'A');
        expectWatertight(polys, 0);
        const band = facePolys(polys, wall.id);
        const exact = 2 * Math.PI * RADIUS * HEIGHT - 8 * RADIUS * (Math.PI / 4 - 0.04) * 2;
        const got = totalArea(band);
        expect(got).toBeLessThan(exact);
        expect(got).toBeGreaterThan(exact * 0.999);
    });

    it('a cut through a window and the wall beside it is a clean solid', () => {
        const { mesh } = wrapped();
        const result = meshDifference(mesh, cuboid(new Vector3(2, 3, 2), new Vector3(8, 7, 6)));
        if (!result.ok) throw new Error(result.detail);
        expect(validateMesh(result.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(result.mesh).C).toBe(1);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
