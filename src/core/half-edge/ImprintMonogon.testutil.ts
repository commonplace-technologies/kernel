/**
 * Shared fixtures for the ADR-026 4c-0 `imprintMonogon` tests.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import type { ArcCurve } from './EdgeCurve';
import type { BspPolygon } from '../bsp/BspTree';
// Registers the face builders `HalfEdgeMesh`'s facade calls (`CurvedSurfaceBuildersCore.ts`).
import './CurvedSurfaceBuilders';

/**
 * V, E, F, H and χ = V − E + F − H.
 * @internal
 */
export function eulerCounts(mesh: HalfEdgeMesh): { V: number; E: number; F: number; H: number; chi: number } {
    const V = mesh.vertices.size;
    const E = mesh.halfEdges.size / 2;
    const F = mesh.faces.size;
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return { V, E, F, H, chi: V - E + F - H };
}

/**
 * A 4 × 4 × 2 cuboid, top at z = 0.
 * @internal
 */
export function cuboid(): { mesh: HalfEdgeMesh; top: Face } {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-2, -2, -2), max: new Vector3(2, 2, 0) });
    const top = [...mesh.faces.values()].find((f) =>
        mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 0),
    );
    if (!top) throw new Error('no top face');
    return { mesh, top };
}

/**
 * A full-circle arc in the plane with normal `n` (sweep sign selectable).
 * @internal
 */
export function circle(center: Vector3, radius: number, n: Vector3, sweep = 2 * Math.PI): ArcCurve {
    const normal = n.clone().normalize();
    const up = Math.abs(normal.z) > 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
    const refAxis = new Vector3().crossVectors(up, normal).normalize();
    return { type: 'arc', center: center.clone(), normal, radius, refAxis, startAngle: 0, sweepAngle: sweep };
}

/**
 * The arc's t = 0 point.
 * @internal
 */
export function startOf(arc: ArcCurve): Vector3 {
    return arc.center.clone().addScaledVector(arc.refAxis, arc.radius);
}

/**
 * Directed-edge balance of a soup keyed by rounded positions. 0 ⇒ watertight.
 * @internal
 */
export function openDirectedEdges(tris: readonly [Vector3, Vector3, Vector3][]): number {
    const key = (p: Vector3) => `${p.x.toFixed(7)},${p.y.toFixed(7)},${p.z.toFixed(7)}`;
    const count = new Map<string, number>();
    for (const t of tris) {
        for (let i = 0; i < 3; i++) {
            const a = key(t[i]), b = key(t[(i + 1) % 3]);
            if (a === b) continue;
            count.set(`${a}|${b}`, (count.get(`${a}|${b}`) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [k, n] of count) {
        const [a, b] = k.split('|');
        open += Math.abs(n - (count.get(`${b}|${a}`) ?? 0));
    }
    return open / 2;
}

/**
 * A BSP polygon list as a triangle soup (the gateway emits triangles).
 * @internal
 */
export function soupFromBsp(polys: readonly BspPolygon[]): [Vector3, Vector3, Vector3][] {
    return polys.map((p) => [p.vertices[0], p.vertices[1], p.vertices[2]]);
}

/**
 * The signed volume a closed soup encloses.
 * @internal
 */
export function signedVolume(tris: readonly [Vector3, Vector3, Vector3][]): number {
    let v = 0;
    for (const [a, b, c] of tris) v += a.dot(new Vector3().crossVectors(b, c)) / 6;
    return v;
}
