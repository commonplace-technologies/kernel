/**
 * Booleans on parts far from the origin: a site
 * modeled in projected coordinates puts a mullion at a northing of
 * 4.5e6 m, where one double is 1e-9 from the next.
 *
 * - The validator measured a shell's signed volume about the world
 *   origin. Its terms there are of size |p|³ and cancel to the volume, so
 *   a 1 cm box at 1e5 measured negative and every Boolean on it was
 *   refused as inside out (`computeSignedVolume`, rule 10).
 * - The BSP band followed the part's size only. A millimeter part at
 *   3e7 has a band of 1.7e-9 and its coordinates are 3.7e-9 apart; the
 *   points a plane cut computed fell off their own planes and the result
 *   came out open. The band is now never under 64 ulps of the largest
 *   coordinate (ADR-133 D6).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { edgeCurveToJSON } from '../half-edge/EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { meshDifference, meshUnion } from './MeshBoolean';
import { booleanChord, withBooleanScale } from './BooleanScale';
import { BOOLEAN_BAND_COORDINATE_REL } from '../math/tolerances/halfEdge';

/** A site origin in projected meters (a UTM easting and northing). */
const site = (northing: number) => new Vector3(0.7 * northing, northing, 0.01 * northing);

function cube(o: Vector3, s: number, min: [number, number, number] = [0, 0, 0], max: [number, number, number] = [1, 1, 1]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min).multiplyScalar(s).add(o), max: new Vector3(...max).multiplyScalar(s).add(o) });
    return m;
}

/** A slab whose four sides are arcs bulging out, `s` across, over the cube's middle. */
function lens(o: Vector3, s: number): HalfEdgeMesh {
    const P = (x: number, y: number) => new Vector3(0.5 + 0.3 * x, 0.5 + 0.3 * y, 0.4).multiplyScalar(s).add(o);
    const arc = (a: Vector3, mid: Vector3, b: Vector3) => edgeCurveToJSON(arcFromThreePoints(a, mid, b)!);
    const [a, b, c, d] = [P(1, -1), P(1, 1), P(-1, 1), P(-1, -1)];
    const m = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(m, [a, b, c, d], [arc(a, P(1.6, 0), b), arc(b, P(0, 1.2), c), arc(c, P(-1.6, 0), d), arc(d, P(0, -1.2), a)], 0.9 * s);
    return m;
}

/** A 17-sided prism on a tilted base, `s` across, through the cube. */
function tiltedPrism(o: Vector3, s: number): HalfEdgeMesh {
    const n = new Vector3(0.3, 0.2, 1).normalize();
    const u = new Vector3(1, 0, -0.3).normalize();
    const w = n.clone().cross(u);
    const c = new Vector3(0.5, 0.45, 0.6).multiplyScalar(s).add(o);
    const pts = Array.from({ length: 17 }, (_, k) => {
        const t = (2 * Math.PI * k) / 17;
        return c.clone().addScaledVector(u, 0.31 * s * Math.cos(t)).addScaledVector(w, 0.31 * s * Math.sin(t));
    });
    const m = new HalfEdgeMesh();
    addPolygonPrismShell(m, pts, 0.9 * s);
    return m;
}

/** `m`'s signed volume measured with its vertices moved back by `o` (flat faces only). */
function volumeAbout(m: HalfEdgeMesh, o: Vector3): number {
    const c = new HalfEdgeMesh();
    c.fromJSON(m.toJSON());
    for (const v of c.vertices.values()) v.position.sub(o);
    return computeSignedVolume(c);
}

describe('Booleans far from the origin', () => {
    it('a 1 cm box at a northing of 1e5 measures its own volume', () => {
        const o = site(1e5);
        expect(computeSignedVolume(cube(o, 0.01)) / 1e-6).toBeCloseTo(1, 6);
        expect(validateMesh(cube(o, 0.01), '+1', { expectClosed: true })).toEqual([]);
    });

    it.each([
        [1e5, 0.01], [1e6, 0.1], [4.5e6, 0.1], [1e7, 0.01], [3e7, 1],
    ])('boxes at a northing of %s, %s across, subtract and unite', (northing, s) => {
        const o = site(northing);
        const a = cube(o, s);
        const b = cube(o, s, [0.3, 0.3, 0.5], [1.3, 1.31, 1.7]);
        const d = meshDifference(a, b);
        const u = meshUnion(a, b);
        expect(d.ok && u.ok).toBe(true);
        if (!d.ok || !u.ok) return;
        expect(validateMesh(d.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(validateMesh(u.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(volumeAbout(d.mesh, o) / s ** 3).toBeCloseTo(0.755, 4);
        expect(volumeAbout(u.mesh, o) / s ** 3).toBeCloseTo(1.967, 4);
    });

    it.each([[3e7, 1e-3], [1e8, 1e-3], [1e8, 3e-4]])('a tilted prism and an arc-sided slab cut a part at %s, %s across', (northing, s) => {
        const o = site(northing);
        for (const cutter of [tiltedPrism(o, s), lens(o, s)]) {
            for (const r of [meshDifference(cube(o, s), cutter), meshUnion(cube(o, s), cutter)]) {
                expect(r.ok, r.ok ? '' : r.detail).toBe(true);
                if (r.ok) expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
            }
        }
    });

    it('the band is never under the coordinates’ resolution, and is unchanged near the origin', () => {
        const near = cube(new Vector3(), 1e-3);
        expect(withBooleanScale([near], booleanChord)).toBeCloseTo(1e-6 * Math.sqrt(3) * 1e-3, 18);
        const far = cube(site(3e7), 1e-3);
        expect(withBooleanScale([far], booleanChord)).toBe(BOOLEAN_BAND_COORDINATE_REL * (3e7 + 1e-3));
    });
});
