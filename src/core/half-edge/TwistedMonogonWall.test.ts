/**
 * A wall raised from a circle, with its top rim turned about the axis.
 *
 * Turning the top cap of a cylinder by `θ` leaves both circles where they
 * were and turns the seam: the wall is the ruled surface joining the
 * bottom circle at angle `φ` to the top circle at `φ + θ`, a hyperboloid
 * of one sheet (a double cone at half a turn). Nothing in the wall's
 * topology says which way round its two self-loop rails pair, and the
 * pairing used to be chosen by ruling length, which is the crossed
 * pairing past a quarter turn. The compose soup, the `(u, v)` inverse,
 * the analytic normal and the area then described a different surface
 * from the one the viewport and the BSP gateway drew.
 *
 * Every measure here is closed-form in the host's own axis, radius and
 * twist, and never reads the kernel's pairing.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';

import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { buildMonogonSolid, perpendicular } from './DevelopedArcTrim.testutil';
import { carryGeometryWithVertices } from './CarryTransform';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { normalAt, tessellateRuledFace } from './RuledSurface';
import { projectPointToRuledUV } from './PointLocation';
import { computeFaceSurfaceArea } from './FaceArea';
import { closedArcRailsSameSense, closedRingsSameSense } from './ClosedRailSense';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';

interface Frame {
    name: string;
    center: Vector3;
    axis: Vector3;
    R: number;
    H: number;
}

const FRAMES: Frame[] = [
    { name: 'at the origin, Z up', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 2, H: 3 },
    {
        name: 'tilted, off-origin',
        center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), R: 2, H: 3,
    },
    {
        name: 'building scale, tilted, off-origin',
        center: new Vector3(250, -130, 12), axis: new Vector3(-0.4, 0.3, 0.86).normalize(), R: 20, H: 40,
    },
];

/** Twists either side of the quarter turn where the length rule fails. */
const TWISTS_DEG = [0, 60, 100, -150, 170];

interface Twisted {
    mesh: HalfEdgeMesh;
    wall: Face;
    frame: Frame;
    theta: number;
}

/** A cylinder whose top cap (its one rim vertex and its circle) is turned by `theta` about the axis. */
function twisted(frame: Frame, theta: number): Twisted {
    const { mesh, wall } = buildMonogonSolid({
        center: frame.center, axis: frame.axis, radius: frame.R, height: frame.H,
    });
    const top = [...mesh.vertices.values()].find(
        (v) => v.position.clone().sub(frame.center).dot(frame.axis) > frame.H / 2,
    )!;
    const pivot = frame.center.clone().addScaledVector(frame.axis, frame.H);
    const turn = new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z)
        .multiply(new Matrix4().makeRotationAxis(frame.axis, theta))
        .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
    top.position.applyMatrix4(turn);
    carryGeometryWithVertices(mesh, new Set([top.id]), turn);
    // What a command leaves: the mesh as it reloads.
    mesh.fromJSON(mesh.toJSON());
    return { mesh, wall: mesh.faces.get(wall.id)!, frame, theta };
}

/** Distance of `p` from the hyperboloid, measured across the axis, with its height fraction. */
function offWall(t: Twisted, p: Vector3): { off: number; v: number } {
    const { center, axis, R, H } = t.frame;
    const d = p.clone().sub(center);
    const h = d.dot(axis);
    const v = h / H;
    const rho = d.addScaledVector(axis, -h).length();
    const want = R * Math.sqrt((1 - v) ** 2 + v ** 2 + 2 * v * (1 - v) * Math.cos(t.theta));
    return { off: Math.abs(rho - want), v };
}

/** The point of the wall on the ruling from the bottom circle at `phi`, a fraction `v` up it. */
function wallPoint(t: Twisted, phi: number, v: number): { point: Vector3; ruling: Vector3 } {
    const { center, axis, R, H } = t.frame;
    const e1 = perpendicular(axis);
    const e2 = axis.clone().cross(e1);
    const at = (angle: number, h: number): Vector3 => center.clone()
        .addScaledVector(e1, R * Math.cos(angle))
        .addScaledVector(e2, R * Math.sin(angle))
        .addScaledVector(axis, h);
    // The twist runs with the turn about `axis`; either hand of `phi`
    // sweeps the same surface, so try the one the rotation matrix used.
    const a = at(phi, 0);
    const turn = new Matrix4().makeRotationAxis(axis, t.theta);
    const b = a.clone().sub(center).applyMatrix4(turn).add(center).addScaledVector(axis, H);
    return { point: a.clone().lerp(b, v), ruling: b.clone().sub(a).normalize() };
}

/** The wall's area by quadrature of the hyperboloid's own first fundamental form. */
function closedFormWallArea(t: Twisted): number {
    const { R, H } = t.frame;
    const steps = 4000;
    let sum = 0;
    for (let i = 0; i < steps; i++) {
        const v = (i + 0.5) / steps;
        // S(φ, v) at φ = 0, in the wall's own frame.
        const su = new Vector3(-v * Math.sin(t.theta), (1 - v) + v * Math.cos(t.theta), 0).multiplyScalar(R);
        const sv = new Vector3(R * (Math.cos(t.theta) - 1), R * Math.sin(t.theta), H);
        sum += su.cross(sv).length();
    }
    return (2 * Math.PI * sum) / steps;
}

describe('ClosedRailSense', () => {
    it('two circles about one axis run the same way; reversing one sweep or one normal reverses that', () => {
        const { mesh, wall } = buildMonogonSolid({ radius: 2, height: 3 });
        const surface = wall.surface as unknown as { railA: { curve: never }; railB: { curve: never } };
        const a = structuredClone(surface.railA.curve) as { type: 'arc'; normal: Vector3; sweepAngle: number };
        const b = structuredClone(surface.railB.curve) as typeof a;
        for (const arc of [a, b]) arc.normal = new Vector3().copy(arc.normal);
        expect(closedArcRailsSameSense(a as never, b as never)).toBe(true);
        b.sweepAngle = -b.sweepAngle;
        expect(closedArcRailsSameSense(a as never, b as never)).toBe(false);
        b.normal.negate();
        expect(closedArcRailsSameSense(a as never, b as never)).toBe(true);
        expect(mesh.faces.size).toBe(3);
    });

    it('rails in perpendicular planes, and rails that are not arcs, are not read', () => {
        const { wall } = buildMonogonSolid({ radius: 2, height: 3 });
        const surface = wall.surface as unknown as { railA: { curve: never }; railB: { curve: never } };
        const a = structuredClone(surface.railA.curve) as { type: 'arc'; normal: Vector3; sweepAngle: number };
        const b = structuredClone(surface.railB.curve) as typeof a;
        a.normal = new Vector3(0, 0, 1);
        b.normal = new Vector3(1, 0, 0);
        expect(closedArcRailsSameSense(a as never, b as never)).toBeNull();
        expect(closedArcRailsSameSense(a as never, { type: 'line' } as never)).toBeNull();
    });

    it('sampled rings: the same way round at any twist, opposite when one is reversed', () => {
        const ring = (z: number, start: number, n = 32): Vector3[] => Array.from(
            { length: n + 1 },
            (_, i) => new Vector3(Math.cos(start + (2 * Math.PI * i) / n), Math.sin(start + (2 * Math.PI * i) / n), z),
        );
        for (const twist of [0, 1, 2, 3, -2.6]) {
            expect(closedRingsSameSense(ring(0, 0), ring(3, twist))).toBe(true);
            expect(closedRingsSameSense(ring(0, 0), ring(3, twist).reverse())).toBe(false);
        }
        expect(closedRingsSameSense(ring(0, 0), [new Vector3(), new Vector3(), new Vector3()])).toBeNull();
    });
});

describe('a cylinder whose top rim is turned about the axis', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            const scale = Math.max(frame.R, frame.H) + frame.center.length();
            for (const deg of TWISTS_DEG) {
                const make = (): Twisted => twisted(frame, (deg * Math.PI) / 180);

                it(`${deg}°: is a valid closed solid of the closed-form volume`, () => {
                    const t = make();
                    expect(validateMesh(t.mesh, '+1', { expectClosed: true })).toEqual([]);
                    const want = (Math.PI * frame.R ** 2 * frame.H * (2 + Math.cos(t.theta))) / 3;
                    const got = computeSignedVolume(t.mesh);
                    // The soup's chords cut the circles: under, by under 1%.
                    expect(got).toBeLessThanOrEqual(want * (1 + 1e-6));
                    expect(got).toBeGreaterThan(want * 0.99);
                });

                it(`${deg}°: the compose soup, the viewport strip and the BSP soup all lie on the hyperboloid`, () => {
                    const t = make();
                    const tol = 2e-6 * scale;
                    const soup = halfEdgeToMeshGL(t.mesh, 0);
                    let interior = 0;
                    for (let i = 0; i < soup.vertProperties.length; i += 3) {
                        const p = new Vector3(soup.vertProperties[i], soup.vertProperties[i + 1], soup.vertProperties[i + 2]);
                        const { off, v } = offWall(t, p);
                        if (v < 0.01 || v > 0.99) continue;
                        interior++;
                        expect(off).toBeLessThan(tol);
                    }
                    // Untwisted, the wall's columns are flat and it takes
                    // one row: its soup points are all on the rims.
                    if (deg === 0) expect(interior).toBe(0);
                    else expect(interior).toBeGreaterThan(100);

                    const strip = tessellateRuledFace(t.wall)!;
                    for (let i = 0; i < strip.positions.length; i += 3) {
                        const p = new Vector3(strip.positions[i], strip.positions[i + 1], strip.positions[i + 2]);
                        expect(offWall(t, p).off).toBeLessThan(1e-9 * scale);
                    }

                    // The BSP strip is cut into columns, and into rows where
                    // the twist needs them (2026-10-15). An edge across a cell
                    // is a ruling or a cell's diagonal, a ruling of the wall
                    // twisted one column further, whose middle stands about
                    // half a column's width (under 5% of `R`) off this one at
                    // most. The crossed pairing is off by most of `R` in the
                    // middle of the wall, whatever the rows.
                    let crossings = 0;
                    for (const poly of tessellateMeshForBsp(t.mesh, 'solid')) {
                        if (poly.sourceFace?.faceId !== t.wall.id) continue;
                        const vs = poly.vertices;
                        for (let k = 0; k < vs.length; k++) {
                            const mid = vs[k].clone().add(vs[(k + 1) % vs.length]).multiplyScalar(0.5);
                            const { off, v } = offWall(t, mid);
                            if (Math.abs(v - 0.5) > 0.25) continue;
                            crossings++;
                            expect(off).toBeLessThan(0.1 * frame.R);
                        }
                    }
                    expect(crossings).toBeGreaterThan(20);
                });

                it(`${deg}°: the (u, v) inverse, the normal and the area read the same surface`, () => {
                    const t = make();
                    for (const [phi, v] of [[1.1, 0.4], [4.0, 0.75], [5.9, 0.15]] as const) {
                        const { point, ruling } = wallPoint(t, phi, v);
                        expect(offWall(t, point).off).toBeLessThan(1e-9 * scale);
                        const uv = projectPointToRuledUV(point, t.wall)!;
                        expect(Math.sqrt(uv.distSq)).toBeLessThan(1e-6 * scale);
                        expect(uv.v).toBeCloseTo(v, 5);
                        // The normal is square to the ruling through the point.
                        const n = normalAt(t.mesh, t.wall, uv.u, uv.v);
                        expect(Math.abs(n.dot(ruling))).toBeLessThan(1e-6);
                    }
                    // The area's quadrature loses a little near the double
                    // cone (0.8% at 170°); the crossed pairing is 27% out.
                    const want = closedFormWallArea(t);
                    expect(Math.abs(computeFaceSurfaceArea(t.mesh, t.wall) - want)).toBeLessThan(1e-2 * want);
                });
            }
        });
    }
});
