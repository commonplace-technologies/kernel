/**
 * ADR-007 — geometric classifiers + AABB helpers.
 *
 * Pure functions that test AABBs against each other and whether a point
 * lies inside a closed polyhedral mesh. Kept free of mesh mutation so this file stays
 * small and testable.
 *
 * Active consumers: the scene graph uses `aabbOverlap`
 * for the disjoint-pair early-out; tools and panelization use
 * `faceBoundingBox` and the typed `AABB`.
 *
 * `pointInPolyhedron` (ray-parity) is retained for future point-
 * classification work — the original consumer (orthogonal composer)
 * was retired, but ADR-007 §6 forecasts upgrading this to a
 * tree-accelerated generalized-winding-number test (Jacobson 2013 +
 * Barill 2018) for the next-generation void classifiers.
 *
 * All inputs are in world-space; the kernel is Z-up, unitless.
 */

import { Vector3 } from '../math/linear';
import type { Face, HalfEdge } from './HalfEdgeMesh';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCES } from '../math/KernelTolerances';
import { degenerateLoopAreaFloorSq, type DegenerateAreaCalibration } from './FaceDetection';
import { RESOLUTION_REL, UNIT_ZERO_SQ } from '../math/tolerances/basis';
import { FACE_NORMAL_AREA_REL, ZERO_LENGTH } from '../math/tolerances/halfEdge';
import { hypot3 } from '../math/hypot';

/**
 * Axis-aligned bounding box. `min` and `max` are inclusive world-space
 * corners; callers are responsible for ensuring `min[i] <= max[i]` on
 * each axis.
 * @internal
 */
export interface AABB {
    min: Vector3;
    max: Vector3;
}

/**
 * Default slack of the inclusive boundary tests, as a fraction of the
 * operands' extent (ADR-083 D1/D2: the gap it absorbs is a length).
 * `1e-9 · L`, `L` the larger box diagonal: the absolute `1e-9` it was at
 * unit extent, tight enough to reject true exterior points but loose
 * enough to absorb FP drift in constructed vertices (e.g. round-trips
 * through matrix transforms) at any scale.
 * @internal
 */
export const CLASSIFIER_REL = RESOLUTION_REL;

/** A box's diagonal, its length scale (0 for an empty box). */
function boxDiagonal(b: AABB): number {
    const d = hypot3(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
    return Number.isFinite(d) ? d : 0;
}

/**
 * AABB overlap test. Touching (shared face / edge / corner) counts as
 * overlap within tolerance — this is what the Phase 1 algorithm wants,
 * since a face coplanar with a void's outer face still needs to be
 * considered for trimming.
 *
 * Tolerance is applied symmetrically: two boxes whose gap is <= tolerance
 * on every axis overlap. The default is {@link CLASSIFIER_REL} times the
 * larger box's diagonal.
 * @internal
 */
export function aabbOverlap(
    a: AABB,
    b: AABB,
    tolerance: number = CLASSIFIER_REL * Math.max(boxDiagonal(a), boxDiagonal(b)),
): boolean {
    return (
        a.min.x <= b.max.x + tolerance &&
        a.max.x >= b.min.x - tolerance &&
        a.min.y <= b.max.y + tolerance &&
        a.max.y >= b.min.y - tolerance &&
        a.min.z <= b.max.z + tolerance &&
        a.max.z >= b.min.z - tolerance
    );
}

/**
 * Compute the AABB of a face by walking its outer and inner loops.
 * Returns `null` for a degenerate face with no outer loop.
 *
 * Exported so panelization and other consumers can share per-face
 * boxes.
 * @internal
 */
export function faceBoundingBox(face: Face): AABB | null {
    if (!face.outerLoop) return null;

    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);

    const visit = (start: HalfEdge) => {
        let h: HalfEdge = start;
        do {
            const p = h.vertex.position;
            if (p.x < min.x) min.x = p.x;
            if (p.y < min.y) min.y = p.y;
            if (p.z < min.z) min.z = p.z;
            if (p.x > max.x) max.x = p.x;
            if (p.y > max.y) max.y = p.y;
            if (p.z > max.z) max.z = p.z;
            h = h.next!;
        } while (h !== start);
    };

    visit(face.outerLoop);
    for (const inner of face.innerLoops) visit(inner);

    return { min, max };
}

// ---------------------------------------------------------------------------
// pointInPolyhedron (ray-parity)
// ---------------------------------------------------------------------------

/**
 * Default tolerance for ray-face crossings in `pointInPolyhedron`.
 * A bit looser than the boundary-test slack (`CLASSIFIER_REL` at unit
 * extent) because ray-plane
 * intersections amplify FP error on near-parallel configurations.
 *
 * Sourced from `TOLERANCES.rayParity` (single source of truth per
 * ADR-041); same numeric value (`1e-7`) preserved across the migration.
 * @internal
 */
export const DEFAULT_RAY_PARITY_TOLERANCE = TOLERANCES.rayParity;

/**
 * Test whether `point` lies inside the closed polyhedral region bounded
 * by `mesh`. Uses a ray-parity count: shoot a ray from the point in an
 * arbitrary direction, count face crossings, odd = inside.
 *
 * Robust for clean closed manifolds (like anything our kernel emits).
 * Degeneracies — ray grazing a face, passing exactly through an edge
 * or vertex — trigger a retry with a jittered ray direction. After
 * exhausting the retry list the function returns `false` (treat as
 * outside) rather than throw, so callers that use this as a spatial
 * guard fail-safe to "don't compose."
 *
 * Phase 2 will replace this with a generalized-winding-number test
 * (Jacobson 2013 + Barill 2018 tree), which is robust across
 * non-watertight and self-intersecting meshes. For Phase 1's use case
 * — kernel-constructed manifold positives — ray-parity suffices.
 * @internal
 */
export function pointInPolyhedron(
    point: Vector3,
    mesh: HalfEdgeMesh,
    tolerance: number = DEFAULT_RAY_PARITY_TOLERANCE,
): boolean {
    if (mesh.faces.size === 0) return false;

    // Ray directions chosen to avoid alignment with axis-aligned faces.
    // If one ray hits a degeneracy, try the next.
    const rays: Vector3[] = [
        new Vector3(0.7348, 0.5213, 0.4327).normalize(),
        new Vector3(-0.3115, 0.8842, 0.3497).normalize(),
        new Vector3(0.1234, -0.6543, 0.7532).normalize(),
        new Vector3(0.5678, 0.2342, -0.7891).normalize(),
        new Vector3(-0.8221, -0.4132, 0.3913).normalize(),
    ];

    for (const dir of rays) {
        const parity = tryRayParity(point, dir, mesh, tolerance);
        if (parity !== null) return parity;
    }
    // All rays hit degeneracies — fail safe.
    return false;
}

function tryRayParity(
    origin: Vector3,
    dir: Vector3,
    mesh: HalfEdgeMesh,
    tolerance: number,
): boolean | null {
    let count = 0;
    for (const face of mesh.faces.values()) {
        const result = rayFaceCrossing(origin, dir, face, tolerance);
        if (result === 'degenerate') return null;
        if (result === 'crosses') count++;
    }
    return count % 2 === 1;
}

function rayFaceCrossing(
    origin: Vector3,
    dir: Vector3,
    face: Face,
    tolerance: number,
): 'crosses' | 'misses' | 'degenerate' {
    if (!face.outerLoop) return 'misses';

    const normal = computeFaceNormal(face);
    if (!normal) return 'misses';

    const dn = dir.dot(normal);
    if (Math.abs(dn) < tolerance) return 'misses'; // Ray parallel to face.

    const p0 = face.outerLoop.vertex.position;
    const t = new Vector3().subVectors(p0, origin).dot(normal) / dn;
    // Hit behind the ray origin: ignore.
    if (t < -tolerance) return 'misses';
    // Hit at / very near the origin means the origin is approximately
    // on this face's plane. If the origin also projects *inside* the
    // face's outer loop, the ray's parity is ill-defined (FP noise
    // decides whether it starts just inside or just outside) — report
    // degeneracy so `tryRayParity` retries with a jittered direction.
    // If it lands outside the face polygon, the coplanarity is
    // incidental and the ray cleanly misses.
    if (t <= tolerance) {
        const outer = collectLoopPositions(face.outerLoop);
        const containment = pointVsPolygon2D(origin, outer, normal, tolerance);
        if (containment === 'inside' || containment === 'on-boundary') {
            return 'degenerate';
        }
        return 'misses';
    }

    const hit = new Vector3().copy(origin).addScaledVector(dir, t);

    // Must be strictly inside outer loop AND strictly outside every
    // inner loop (holes).
    const outer = collectLoopPositions(face.outerLoop);
    const outerResult = pointVsPolygon2D(hit, outer, normal, tolerance);
    if (outerResult === 'on-boundary') return 'degenerate';
    if (outerResult === 'outside') return 'misses';

    for (const innerStart of face.innerLoops) {
        const inner = collectLoopPositions(innerStart);
        const innerResult = pointVsPolygon2D(hit, inner, normal, tolerance);
        if (innerResult === 'on-boundary') return 'degenerate';
        if (innerResult === 'inside') return 'misses'; // Hit fell in a hole.
    }

    return 'crosses';
}

/**
 * Compute the face's geometric normal via Newell's method over the
 * full outer loop. Newell's formula is immune to collinear runs in the
 * loop — it sums contributions from every edge, so a few collinear
 * starting vertices (e.g. after edge splits) don't produce a zero
 * cross product. Returns `null` only when the polygon is truly
 * degenerate (all vertices collinear or coincident).
 */
function computeFaceNormal(face: Face): Vector3 | null {
    const start = face.outerLoop;
    if (!start) return null;

    const n = new Vector3();
    const corners: Vector3[] = [];
    let h: HalfEdge = start;
    let steps = 0;
    do {
        const a = h.vertex.position;
        const b = h.next ? h.next.vertex.position : null;
        if (!b) return null;
        corners.push(a);
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
        if (!h.next) return null;
        h = h.next;
        if (++steps > 4096) return null;
    } while (h !== start);

    // ADR-083 D2: |Newell|² is a length⁴, so "degenerate" is Family 5's
    // floor on the loop's own extent (|N| < 1e-12 at unit extent, as before).
    if (n.lengthSq() < degenerateLoopAreaFloorSq(corners, FACE_NORMAL_AREA_CALIBRATION)) return null;
    return n.normalize();
}

/** {@link computeFaceNormal}'s degeneracy calibration: `(1e-12 · L²)²`, |N| < 1e-12 at unit extent. */
const FACE_NORMAL_AREA_CALIBRATION: DegenerateAreaCalibration = { rel: FACE_NORMAL_AREA_REL };

function collectLoopPositions(start: HalfEdge): Vector3[] {
    const out: Vector3[] = [];
    let h: HalfEdge = start;
    let guard = 0;
    do {
        out.push(h.vertex.position);
        if (!h.next) break;
        h = h.next;
        if (++guard > 4096) break;
    } while (h !== start);
    return out;
}

/**
 * 2D point-in-polygon test lifted to a 3D polygon's own plane. Returns
 * `'on-boundary'` when the point is within `tolerance` of any edge, so
 * the caller can retry with a different ray direction.
 */
function pointVsPolygon2D(
    point: Vector3,
    poly: Vector3[],
    normal: Vector3,
    tolerance: number,
): 'inside' | 'outside' | 'on-boundary' {
    if (poly.length < 3) return 'outside';
    const origin = poly[0];
    const rawU = new Vector3().subVectors(poly[1], origin);
    const uLen = rawU.length();
    // ADR-083: zero sentinel — guards the division below, not a size test.
    if (uLen < ZERO_LENGTH) return 'outside';
    const u = rawU.multiplyScalar(1 / uLen);
    const v = new Vector3().crossVectors(normal, u).normalize();

    const project = (p: Vector3): [number, number] => {
        const d = new Vector3().subVectors(p, origin);
        return [d.dot(u), d.dot(v)];
    };
    const [px, py] = project(point);

    // On-boundary check: min distance from point to any polygon edge.
    // Using 2D distance-to-segment.
    const xs: number[] = [];
    const ys: number[] = [];
    for (const q of poly) {
        const [x, y] = project(q);
        xs.push(x);
        ys.push(y);
    }
    const n = poly.length;
    for (let i = 0; i < n; i++) {
        const j = (i + 1) % n;
        const d = distanceToSegment2D(px, py, xs[i], ys[i], xs[j], ys[j]);
        if (d < tolerance) return 'on-boundary';
    }

    // Standard ray-crossing point-in-polygon.
    let inside = false;
    for (let i = 0, j = n - 1; i < n; j = i++) {
        if (
            (ys[i] > py) !== (ys[j] > py) &&
            px < ((xs[j] - xs[i]) * (py - ys[i])) / (ys[j] - ys[i]) + xs[i]
        ) {
            inside = !inside;
        }
    }
    return inside ? 'inside' : 'outside';
}

function distanceToSegment2D(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number,
): number {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    // ADR-083: zero sentinel — both branches agree as the segment shrinks.
    if (lenSq < UNIT_ZERO_SQ) {
        const ex = px - ax;
        const ey = py - ay;
        return Math.sqrt(ex * ex + ey * ey);
    }
    let t = ((px - ax) * dx + (py - ay) * dy) / lenSq;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
    const cx = ax + t * dx;
    const cy = ay + t * dy;
    const ex = px - cx;
    const ey = py - cy;
    return Math.sqrt(ex * ex + ey * ey);
}
