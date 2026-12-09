/**
 * Point in solid decided by exact
 * signs where the faces are flat and straight-edged.
 *
 * A 1 mm box at a northing of 3e7 m, and a tilted triangular prism far
 * out, classified from points well inside and well outside along rays
 * aimed at their edges. Doubles there are 3.7e-9 apart, wider than the
 * classification's band (1e-7 of the part, 1.7e-10), so the floating
 * crossing a ray computed near an edge was read inside both faces at it,
 * or neither: 63 of 400 such points came out on the wrong side, and 44
 * were refused, before the crossings were decided by `orient3d`.
 *
 * The truth is exact: the box's by comparing doubles, the crossing test's
 * against a BigInt oracle of the same parity.
 */
import { describe, it, expect } from 'vitest';
import { Euler, Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from './CuboidBuilder';
import { classifyPointInSolid } from './ExactSolidClassify';
import { lineInsideLoops } from './ExactPolygonCrossing';
import { big, rng, sgn } from '../math/ExactOracle.testutil';

/** `orient3d` in the kernel's convention, by BigInt: sign of `(d − a) · ((b − a) × (c − a))`. */
function oracleOrient3d(a: Vector3, b: Vector3, c: Vector3, d: Vector3): -1 | 0 | 1 {
    const [ax, ay, az] = [big(a.x), big(a.y), big(a.z)];
    const bx = big(b.x) - ax, by = big(b.y) - ay, bz = big(b.z) - az;
    const cx = big(c.x) - ax, cy = big(c.y) - ay, cz = big(c.z) - az;
    const dx = big(d.x) - ax, dy = big(d.y) - ay, dz = big(d.z) - az;
    return sgn(dx * (by * cz - bz * cy) + dy * (bz * cx - bx * cz) + dz * (bx * cy - by * cx));
}

/** The crossing parity {@link lineInsideLoops} computes, by BigInt. */
function oracleInside(o: Vector3, q: Vector3, r: Vector3, loop: readonly Vector3[]): boolean | null {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
        const a = loop[j], b = loop[i];
        const sa = oracleOrient3d(o, q, r, a) > 0, sb = oracleOrient3d(o, q, r, b) > 0;
        if (sa === sb) continue;
        const t = oracleOrient3d(o, q, a, b);
        if (t === 0) return null;
        if ((t > 0) === sb) inside = !inside;
    }
    return inside;
}

const X = 3e7;
const S = 1e-3;

describe('point in solid far from the origin, rays aimed at edges', () => {
    it('a 1 mm box at a northing of 3e7: every point on its true side, none refused', () => {
        const lo = new Vector3(X, X, 0), hi = new Vector3(X + S, X + S, S);
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: lo, max: hi });
        const r = rng(7);
        const wrong: string[] = [];
        for (let k = 0; k < 400; k++) {
            const p = new Vector3(X + S * (0.05 + 0.9 * r()), X + S * (0.05 + 0.9 * r()), S * (0.05 + 0.9 * r()));
            if (k % 2) p.z += 2 * S;
            const inside = [0, 1, 2].every((i) => big(p.getComponent(i)) > big(lo.getComponent(i)) && big(p.getComponent(i)) < big(hi.getComponent(i)));
            // Aimed at a point of the vertical edge x = hi, y = hi.
            const d = new Vector3(hi.x, hi.y, S * r()).sub(p).normalize();
            const c = classifyPointInSolid(mesh, p, { directions: [d] });
            const got = c.kind === 'classified' ? c.side : `refused ${c.reason}`;
            if (got !== (inside ? 'in' : 'out')) wrong.push(`${k}: ${got}`);
        }
        expect(wrong).toEqual([]);
    });

    it('a tilted triangular prism far out: every point on its true side', () => {
        const m = new Matrix4().makeTranslation(X, -X / 3, 1e6).multiply(new Matrix4().makeRotationFromEuler(new Euler(0.61, -0.37, 1.13)));
        const tri: [number, number][] = [[0, 0], [S, 0], [0.3 * S, 0.8 * S]];
        const corners = tri.map(([x, y]) => new Vector3(x, y, 0).applyMatrix4(m));
        const mesh = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, corners, S);
        const inv = m.clone().invert();
        const r = rng(11);
        const verts = [...mesh.vertices.values()].map((v) => v.position);
        const wrong: string[] = [];
        let refused = 0;
        for (let k = 0; k < 300; k++) {
            // Barycentric well inside the footprint, height well inside or above.
            let a = 0.1 + 0.8 * r(), b = 0.1 + 0.8 * r();
            if (a + b > 0.9) { a = 0.9 - a; b = 0.9 - b; }
            a = Math.max(a, 0.05); b = Math.max(b, 0.05);
            const local = new Vector3(
                tri[0][0] + a * (tri[1][0] - tri[0][0]) + b * (tri[2][0] - tri[0][0]),
                tri[0][1] + a * (tri[1][1] - tri[0][1]) + b * (tri[2][1] - tri[0][1]),
                S * (k % 2 ? 1.5 + r() : 0.1 + 0.8 * r()),
            );
            const p = local.clone().applyMatrix4(m);
            const truth = local.z < S ? 'in' : 'out';
            // The local height read back must agree, far from the faces.
            expect(Math.abs(p.clone().applyMatrix4(inv).z - local.z)).toBeLessThan(0.05 * S);
            const corner = verts[k % verts.length], other = verts[(k + 1) % verts.length];
            const aim = corner.clone().lerp(other, 0.5);
            const c = classifyPointInSolid(mesh, p, { directions: [aim.sub(p).normalize()] });
            if (c.kind === 'refused') refused++;
            else if (c.side !== truth) wrong.push(`${k}: ${c.side}`);
        }
        expect(wrong).toEqual([]);
        expect(refused).toBe(0);
    });

    it('the crossing parity agrees with a BigInt oracle within ulps of an edge', () => {
        const r = rng(3);
        let decided = 0;
        for (let k = 0; k < 2000; k++) {
            const base = new Vector3(X * r(), -X * r(), X * r());
            const loop = [0, 1, 2, 3].map((i) => base.clone().add(new Vector3(
                S * Math.cos((i * Math.PI) / 2 + r() * 0.3), S * Math.sin((i * Math.PI) / 2 + r() * 0.3), S * 0.2 * r(),
            )));
            // A line through (near) a point of an edge, the edge's ulps away.
            const e = loop[k % 4].clone().lerp(loop[(k + 1) % 4], r());
            const o = e.clone().add(new Vector3(0, 0, -2 * S));
            const q = e.clone().add(new Vector3(r() * 1e-9, r() * 1e-9, 2 * S));
            const off = o.clone().addScaledVector(new Vector3(1, 2, 3).normalize(), S);
            const want = oracleInside(o, q, off, loop);
            expect(lineInsideLoops(o, q, off, [loop]), `case ${k}`).toBe(want);
            if (want !== null) decided++;
        }
        expect(decided).toBeGreaterThan(1500);
    });
});
