/**
 * A box whose top is twisted (one top corner lifted, so the top is a
 * non-planar ADR-003 quad) tessellates to a closed, T-junction-free soup
 * in every frame, and a Boolean through it comes back as the solid it is.
 *
 * The flat sides beside the top carry the top's rail samples along their
 * top edges, all on one line. `earcut` used to take three of those for an
 * ear whenever rounding turned them the right way, and the per-triangle
 * winding test then read the sign of that zero-area triangle off rounding:
 * off the axes the soup opened (3 open edges rotated off-origin, 62 at
 * building scale, tilted, off-origin), and every such sliver was a
 * T-junction. The gateway now triangulates a flat face's corners and fans
 * the points of a straight run back in (`CollinearRuns.ts`), and settles a
 * flat face's winding once, by an area-weighted vote.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { FRAMES, place, type Frame } from '../half-edge/GeodesicCircle.testutil';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import { BOOLEAN_TIMEOUT, expectClosedSolid, openEdges, quantKey, runDifference, tJunctions } from './TessellationGateway.hostPatch.testutil';
import type { BspPolygon } from './BspTree';

const LIFTS = [0.5, 1.5, 3];

/** A 4 × 4 × 3 box with its (4, 4, 3) corner lifted by `h`, placed by `f`. */
function twistedBox(f: Frame, h: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 3) });
    for (const v of mesh.vertices.values()) {
        if (v.position.equals(new Vector3(4, 4, 3))) v.position.z = 3 + h;
    }
    for (const v of mesh.vertices.values()) v.position.copy(place(f, v.position));
    return mesh;
}

/** An axis box in local coordinates, placed by `f`. */
function placedCuboid(f: Frame, min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    for (const v of mesh.vertices.values()) v.position.copy(place(f, v.position));
    return mesh;
}

/** Signed volume of a closed soup, about its own center. */
function soupVolume(polys: readonly BspPolygon[]): number {
    const c = new Vector3();
    let n = 0;
    for (const p of polys) for (const v of p.vertices) { c.add(v); n++; }
    c.divideScalar(n);
    let vol = 0;
    const a = new Vector3();
    const b = new Vector3();
    const d = new Vector3();
    for (const p of polys) {
        a.subVectors(p.vertices[0], c);
        b.subVectors(p.vertices[1], c);
        d.subVectors(p.vertices[2], c);
        vol += a.dot(b.cross(d)) / 6;
    }
    return vol;
}

/** Twice the smallest triangle area over the longest edge squared. */
function worstSliver(polys: readonly BspPolygon[]): number {
    let worst = Infinity;
    for (const p of polys) {
        const [a, b, c] = p.vertices;
        const cross = new Vector3().subVectors(b, a).cross(new Vector3().subVectors(c, a)).length();
        const l = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
        worst = Math.min(worst, cross / (l * l));
    }
    return worst;
}

// The top is `z = 3 + h·x·y/16`; the box under it holds `48 + 4h`. The
// strip's triangles leave the twisted top by at most `h·Δu/4` (one row per
// column, 63 columns), so a volume is good to the top's area times that.
const volumeBound = (h: number, k: number) => 16 * (h / (4 * 63)) * k ** 3;

for (const f of FRAMES) {
    describe(`a box with a twisted top (${f.name})`, () => {
        for (const h of LIFTS) {
            it(`lift ${h}: the soup is closed, T-junction-free and holds the box's volume`, () => {
                const mesh = twistedBox(f, h);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
                const polys = tessellateMeshForBsp(mesh, 'A');
                const scale = 4.5 * f.k;
                expect(openEdges(polys, quantKey(scale))).toBe(0);
                expect(tJunctions(polys, 1e-9 * scale)).toBe(0);
                // No triangle of no area: the thinnest is a fan triangle
                // from a side's far corner to two neighboring samples.
                expect(worstSliver(polys)).toBeGreaterThan(1e-3);
                expect(Math.abs(soupVolume(polys) - (48 + 4 * h) * f.k ** 3)).toBeLessThan(volumeBound(h, f.k));
                expectClosedSolid(assembleBrep(polys), 0);
            });
        }

        for (const h of LIFTS) {
            it(`lift ${h}: a notch cut off the lifted corner leaves the closed-form solid`, () => {
                const r = runDifference(twistedBox(f, h), placedCuboid(f, new Vector3(3, 3, 2), new Vector3(5, 5, 7.5)));
                expect(r.ok).toBe(true);
                if (!r.ok) return;
                expectClosedSolid(r.mesh, 0);
                // Removed: ∫∫ over [3, 4]² of (z_top − 2) = 1 + h·3.5²/16.
                const expected = (47 + 4 * h - (h * 3.5 * 3.5) / 16) * f.k ** 3;
                expect(Math.abs(computeSignedVolume(r.mesh) - expected)).toBeLessThan(volumeBound(h, f.k));
            }, BOOLEAN_TIMEOUT);

            it(`lift ${h}: a shaft through the twisted top leaves a closed solid of genus 1`, () => {
                const r = runDifference(twistedBox(f, h), placedCuboid(f, new Vector3(1.5, 1.5, -1), new Vector3(2.5, 2.5, 7.5)));
                expect(r.ok).toBe(true);
                if (!r.ok) return;
                expectClosedSolid(r.mesh, 1);
                // Removed: ∫∫ over [1.5, 2.5]² of z_top = 3 + h·2²/16.
                const expected = (48 + 4 * h - 3 - h / 4) * f.k ** 3;
                expect(Math.abs(computeSignedVolume(r.mesh) - expected)).toBeLessThan(volumeBound(h, f.k));
            }, BOOLEAN_TIMEOUT);
        }
    });
}
