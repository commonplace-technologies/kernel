/**
 * ADR-107 slice 3 — Sweep along an ellipse.
 *
 * A path edge that is an ellipse is followed along the curve, with its
 * stations placed by LENGTH (an elliptic integral; an ellipse is not
 * uniform-speed in its own parameter). Ground truth never comes from the
 * code under test: a point is on the path when it satisfies the
 * ellipse's implicit equation in its own conjugate frame
 * (`x² + y² = 1` for `p = C + x·U + y·V`); lengths come from a dense
 * polyline; the swept volume is Pappus's, area × path length (the profile
 * is centered on the path and square to it).
 *
 * Three frames: axis-aligned at the origin; tilted, off the origin, with
 * conjugate (sheared, not principal) semi-diameters; building scale,
 * tilted, off the origin.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';

import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import type { EllipseCurve } from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { computeFaceFlux } from './FaceArea';
import { pathArclengthAt, sweepProfileAlongPath, assertPathNotTooTightForProfile } from './Sweep';
import { pointOnEllipse, ellipseTangentAt } from '../math/EllipseMath';

interface Frame {
    name: string;
    C: Vector3;
    U: Vector3;
    V: Vector3;
    /** Profile half-side. */
    r: number;
}

function frame(name: string, C: Vector3, axis: Vector3, u: Vector3, a: number, b: number, shear: number, r: number): Frame {
    const n = axis.clone().normalize();
    const e1 = u.clone().addScaledVector(n, -u.dot(n)).normalize();
    const e2 = new Vector3().crossVectors(n, e1);
    // Conjugate semi-diameters: V leans toward U by `shear`.
    const U = e1.clone().multiplyScalar(a);
    const V = e2.clone().multiplyScalar(b).addScaledVector(e1, shear * a);
    return { name, C, U, V, r };
}

const FRAMES: Frame[] = [
    frame('axis-aligned, at the origin', new Vector3(), new Vector3(0, 0, 1), new Vector3(1, 0, 0), 6, 3, 0, 0.4),
    frame('tilted, off-origin, sheared', new Vector3(13.7, -4.2, 6.9), new Vector3(0.31, -0.52, 0.79), new Vector3(1, 0.2, 0), 5, 3.5, 0.35, 0.3),
    frame('building scale, tilted, off-origin', new Vector3(250, -130, 12), new Vector3(-0.4, 0.3, 0.86), new Vector3(0.3, 1, 0), 120, 70, -0.2, 6),
];

/** `x, y, h` of `p` in the frame's conjugate coordinates. */
function coords(f: Frame, p: Vector3): { x: number; y: number; h: number } {
    const n = new Vector3().crossVectors(f.U, f.V).normalize();
    const w = p.clone().sub(f.C);
    const uu = f.U.lengthSq(), vv = f.V.lengthSq(), uv = f.U.dot(f.V);
    const det = uu * vv - uv * uv;
    const wu = w.dot(f.U), wv = w.dot(f.V);
    return { x: (vv * wu - uv * wv) / det, y: (uu * wv - uv * wu) / det, h: w.dot(n) };
}

/** World distance of `p` from the ellipse (≤ the conjugate residual times the major semi-diameter). */
function offPath(f: Frame, p: Vector3): number {
    const c = coords(f, p);
    return Math.abs(Math.hypot(c.x, c.y) - 1) * Math.max(f.U.length(), f.V.length()) * 2 + Math.abs(c.h);
}

/** An open elliptic arc from `θ0` sweeping `sweep`, as a wire in its own mesh; the half-edge walking it forward. */
function ellipsePath(f: Frame, th0: number, sweep: number): HalfEdge {
    const e: EllipseCurve = { type: 'ellipse', center: f.C.clone(), axisU: f.U.clone(), axisV: f.V.clone(), startAngle: th0, sweepAngle: sweep };
    const mesh = new HalfEdgeMesh();
    const v1 = mesh.addVertex(pointOnEllipse(e, 0));
    const v2 = mesh.addVertex(pointOnEllipse(e, 1));
    const he = mesh.makeArcEdge(v1, v2, e);
    expect(he.curve.type).toBe('ellipse');
    return he.vertex === v2 ? he : he.twin!;
}

/** Length of the arc from `θ0` over `sweep`, by a dense polyline (independent of the quadrature). */
function polylineLength(f: Frame, th0: number, sweep: number, n = 200000): number {
    let L = 0;
    let prev = f.C.clone().addScaledVector(f.U, Math.cos(th0)).addScaledVector(f.V, Math.sin(th0));
    for (let i = 1; i <= n; i++) {
        const th = th0 + (sweep * i) / n;
        const p = f.C.clone().addScaledVector(f.U, Math.cos(th)).addScaledVector(f.V, Math.sin(th));
        L += p.distanceTo(prev);
        prev = p;
    }
    return L;
}

/** A square profile of half-side `r`, in its own mesh. */
function squareProfile(r: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(-r, -r, 0));
    const v1 = mesh.makeEdgeVertex(v0, new Vector3(r, -r, 0)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, new Vector3(r, r, 0)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, new Vector3(-r, r, 0)).vertex;
    const face = mesh.makeFaceEdge(v3, v0).face!;
    return { mesh, face };
}

describe('ADR-107 slice 3 — Sweep follows an ellipse, stations by length', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            const scale = f.C.length() + 2 * Math.max(f.U.length(), f.V.length());
            const th0 = 0.4, sweep = 2.3;

            it('pathArclengthAt: the point is on the ellipse, at the length fraction asked, with the curve\'s tangent', () => {
                const he = ellipsePath(f, th0, sweep);
                const total = polylineLength(f, th0, sweep);
                for (const t of [0, 0.1, 0.25, 0.5, 0.73, 0.9, 1]) {
                    const { point, tangent } = pathArclengthAt([he], t);
                    expect(offPath(f, point)).toBeLessThan(1e-9 * scale);
                    // The length from the start to the point's own angle.
                    const c = coords(f, point);
                    let th = Math.atan2(c.y, c.x);
                    while (th < th0 - 1e-9) th += 2 * Math.PI;
                    expect(Math.abs(polylineLength(f, th0, th - th0) - t * total)).toBeLessThan(1e-6 * total);
                    // The tangent is the curve's (a central difference, so to its step).
                    const e: EllipseCurve = { type: 'ellipse', center: f.C, axisU: f.U, axisV: f.V, startAngle: 0, sweepAngle: 1 };
                    const want = ellipseTangentAt(e, th);
                    expect(tangent.dot(want)).toBeGreaterThan(1 - 1e-6);
                }
            });

            it('walked the other way, the first station is the other end', () => {
                const he = ellipsePath(f, th0, sweep).twin!;
                const total = polylineLength(f, th0, sweep);
                const start = pathArclengthAt([he], 0).point;
                expect(start.distanceTo(he.twin!.vertex.position)).toBeLessThan(1e-9 * scale);
                const quarter = pathArclengthAt([he], 0.25).point;
                const c = coords(f, quarter);
                let th = Math.atan2(c.y, c.x);
                while (th < th0 - 1e-9) th += 2 * Math.PI;
                // A quarter of the way back from the far end.
                expect(Math.abs(polylineLength(f, th, th0 + sweep - th) - 0.25 * total)).toBeLessThan(1e-6 * total);
            });

            it('sweeps a square along the ellipse: a clean closed solid of volume area × length (Pappus)', () => {
                const he = ellipsePath(f, th0, sweep);
                const { mesh, face } = squareProfile(f.r);
                const segments = 96;
                const res = sweepProfileAlongPath(mesh, face, [he], { segments, frameMode: 'rotation-minimizing' });
                expect(res.sideFaces.length).toBe(4 * segments);
                const errors = validateMesh(mesh, undefined, { expectClosed: true });
                expect(errors).toEqual([]);
                let vol = 0;
                const o = f.C.clone();
                for (const x of mesh.faces.values()) vol += computeFaceFlux(mesh, x, o) / 3;
                const want = (2 * f.r) ** 2 * polylineLength(f, th0, sweep);
                // The faceted tube against the smooth one: a few parts in 10⁴ at 96 stations.
                expect(Math.abs(Math.abs(vol) - want)).toBeLessThan(1e-3 * want);
            });

            it('refuses a profile reaching past the ellipse\'s tightest turn (b²/a), before building anything', () => {
                // Principal semi-axes from the conjugate pair: a² + b² = |U|² + |V|², a·b = |U × V|.
                const sum = f.U.lengthSq() + f.V.lengthSq();
                const prod = new Vector3().crossVectors(f.U, f.V).length();
                const a = Math.sqrt((sum + Math.sqrt(sum * sum - 4 * prod * prod)) / 2);
                const b = prod / a;
                const rho = (b * b) / a;
                // The whole ellipse but a sliver, so both ends of the major axis are in it.
                const he = ellipsePath(f, 0.05, 2 * Math.PI - 0.1);
                // The square's reach (half its diagonal) just past ρ: refused, mesh untouched.
                const wide = squareProfile((1.05 * rho) / Math.SQRT2);
                const before = JSON.stringify(wide.mesh.toJSON());
                expect(() => sweepProfileAlongPath(wide.mesh, wide.face, [he], 8)).toThrow(/path too tight/i);
                expect(JSON.stringify(wide.mesh.toJSON())).toBe(before);
                // Just inside ρ: not refused for its curvature.
                expect(() => assertPathNotTooTightForProfile([he], 0.95 * rho)).not.toThrow();
            });
        });
    }
});
