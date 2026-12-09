/**
 * ADR-091 band 4 — making a Revolve's record (`RevolutionRecord.ts`): only
 * the Revolve tool and the tests make one, so this half is off first
 * paint; the record itself, its save and its reconcile are eager.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { distanceToAxis, tolerance, turn } from './RevolutionRecord';
// A Revolve's record is reconciled after every later command: its reconcile
// loads with the Revolve.
import './RevolutionReconcile';

let nextId = 1;

function freshId(mesh: HalfEdgeMesh): string {
    let id: string;
    do id = `rev-${nextId++}`; while (mesh.records.revolutions.has(id));
    return id;
}

/** The vertex within `tol` of a point, from a hash grid of cell `tol`. */
function vertexFinder(mesh: HalfEdgeMesh, tol: number): (p: Vector3) => Vertex | null {
    const key = (x: number, y: number, z: number) => `${x},${y},${z}`;
    const grid = new Map<string, Vertex[]>();
    for (const v of mesh.vertices.values()) {
        const k = key(Math.floor(v.position.x / tol), Math.floor(v.position.y / tol), Math.floor(v.position.z / tol));
        const cell = grid.get(k);
        if (cell) cell.push(v); else grid.set(k, [v]);
    }
    return (p) => {
        const cx = Math.floor(p.x / tol), cy = Math.floor(p.y / tol), cz = Math.floor(p.z / tol);
        let best: Vertex | null = null;
        let bestD = tol;
        for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
            for (const v of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
                const d = v.position.distanceTo(p);
                if (d <= bestD) { best = v; bestD = d; }
            }
        }
        return best;
    };
}

/**
 * Record the revolution a Revolve just made, inside its command so the
 * record is in the command's after-state. `profile` is the profile's
 * vertex positions before the revolve, in ring order; `angles` the turn
 * of each ring the revolve made. Each ring vertex is found where the
 * turn puts it; `null` (and nothing recorded) when one is not there, so
 * a revolve this module does not understand stays ordinary geometry.
 * @internal
 */
export function recordRevolution(
    mesh: HalfEdgeMesh,
    profile: readonly Vector3[],
    axis: { origin: Vector3; direction: Vector3 },
    angles: readonly number[],
): string | null {
    if (profile.length < 2 || angles.length < 2 || angles[0] !== 0) return null;
    if (!(axis.direction.lengthSq() > 0)) return null;
    const a = { origin: axis.origin.clone(), direction: axis.direction.clone().normalize() };
    const tol = tolerance(profile);
    // Found by a grid of the mesh's vertices, not the spatial index: the
    // revolve placed its rings by moving vertices the index may not
    // have caught up with yet.
    const find = vertexFinder(mesh, Math.max(tol, TOLERANCES.derivedLookupFloor));
    const rings: string[][] = [];
    for (const angle of angles) {
        const m = turn(a, angle);
        const ring: string[] = [];
        for (const p of profile) {
            const v = find(p.clone().applyMatrix4(m));
            if (!v) return null;
            ring.push(v.id);
        }
        rings.push(ring);
    }
    // A vertex may repeat across rings only where it is on the axis.
    const seen = new Map<string, number>();
    for (const ring of rings) for (const id of ring) seen.set(id, (seen.get(id) ?? 0) + 1);
    for (const [id, n] of seen) {
        if (n > 1 && distanceToAxis(a, mesh.vertices.get(id)!.position) > Math.max(tol, TOLERANCES.derivedLookupFloor)) return null;
    }
    const id = freshId(mesh);
    mesh.records.revolutions.set(id, { axis: a, angles: [...angles], rings });
    return id;
}

/**
 * The turn of each ring a Revolve of `segments` steps through
 * `sweepRadians` makes, as `revolveProfileFaceted` and
 * `revolveOpenProfile` build it: `segments + 1` rings for a partial
 * sweep, `segments` for a full turn (its last ring is the first).
 * @internal
 */
export function revolutionAngles(segments: number, sweepRadians: number): number[] {
    const full = Math.abs(sweepRadians - 2 * Math.PI) < TOLERANCES.retagFullCircleSweep;
    const n = full ? segments : segments + 1;
    return Array.from({ length: n }, (_, k) => (k * sweepRadians) / segments);
}

/**
 * {@link recordRevolution} for a Revolve, trying the turn both ways
 * round (the record does not depend on which way the kernel turned).
 * @internal
 */
export function recordRevolve(
    mesh: HalfEdgeMesh,
    profile: readonly Vector3[],
    axis: { origin: Vector3; direction: Vector3 },
    segments: number,
    sweepRadians: number,
): string | null {
    const angles = revolutionAngles(segments, sweepRadians);
    return recordRevolution(mesh, profile, axis, angles)
        ?? recordRevolution(mesh, profile, axis, angles.map((a) => -a));
}

