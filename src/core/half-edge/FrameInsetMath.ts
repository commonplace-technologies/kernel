/**
 * ADR-078 PR2 — the frame inset's pure plane math: the inward-inset
 * polygon of a planar face, its validity predicate, and the largest safe
 * inset. `offsetFace` (CurvedSurfaceBuilders.ts) builds the frame from
 * these; the Offset tool reads them to preview and to word its refusal.
 * Moved out of CurvedSurfaceBuilders.ts for the file-size ratchet.
 */
import { Vector3 } from '../math/linear';

import { LINE_PARALLEL_DENOM } from '../math/tolerances/halfEdge';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { ZERO_AREA_REL } from './DegeneracyRules';
import { newellNormal } from './ShortCurvedLoop';

/**
 * Intersect two 3D lines in the same plane.
 * Returns the intersection point or null if parallel.
 */
function intersectLinesInPlane(
    o1: Vector3, d1: Vector3,
    o2: Vector3, d2: Vector3,
    planeNormal: Vector3
): Vector3 | null {
    const n1 = new Vector3().crossVectors(d1, planeNormal);
    const denom = d2.dot(n1);
    if (Math.abs(denom) < LINE_PARALLEL_DENOM) return null;
    const diff = new Vector3().subVectors(o1, o2);
    const t = diff.dot(n1) / denom;
    return o2.clone().addScaledVector(d2, t);
}

/**
 * ADR-078 PR2 — compute the inward-inset polygon for a planar face.
 * Shifts each edge line inward by `distance` along cross(normal, edgeDir)
 * and intersects adjacent shifted lines; falls back to a perpendicular
 * shift when adjacent lines are parallel. Extracted from `offsetFace` so
 * the self-intersection guard can re-run it during the binary search for
 * the largest safe inset (`maxSafeFrameInset`).
 */
/**
 *  exported for tests.
 *
 * @internal
 */
export function computeFrameInsetPositions(
    positions: Vector3[],
    faceNormal: Vector3,
    distance: number,
): Vector3[] {
    const n = positions.length;
    const insetLines: { origin: Vector3; direction: Vector3 }[] = [];
    for (let i = 0; i < n; i++) {
        const p0 = positions[i];
        const p1 = positions[(i + 1) % n];
        const edgeDir = new Vector3().subVectors(p1, p0).normalize();
        const inwardNormal = new Vector3().crossVectors(faceNormal, edgeDir).normalize();
        insetLines.push({
            origin: p0.clone().addScaledVector(inwardNormal, distance),
            direction: edgeDir,
        });
    }
    const out: Vector3[] = [];
    for (let i = 0; i < n; i++) {
        const lineA = insetLines[(i - 1 + n) % n];
        const lineB = insetLines[i];
        const pos = intersectLinesInPlane(
            lineA.origin, lineA.direction, lineB.origin, lineB.direction, faceNormal,
        );
        if (!pos) {
            out.push(positions[i].clone().addScaledVector(
                new Vector3().crossVectors(faceNormal, lineB.direction).normalize(),
                distance,
            ));
        } else {
            out.push(pos);
        }
    }
    return out;
}

interface P2 { x: number; y: number; }

/** Proper 2D segment intersection (open segments; endpoint-touch ignored). */
function segmentsIntersect2D(a: P2, b: P2, c: P2, d: P2): boolean {
    const o = (p: P2, q: P2, r: P2) =>
        Math.sign((q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x));
    const o1 = o(a, b, c), o2 = o(a, b, d), o3 = o(c, d, a), o4 = o(c, d, b);
    return o1 !== o2 && o3 !== o4;
}

/**
 * ADR-078 PR2 — true iff any pair of NON-adjacent edges of the planar
 * polygon `positions` (normal `faceNormal`) cross. Projects to an
 * orthonormal in-plane basis and runs O(n²) segment-segment
 * intersection. Catches the global self-overlap that the per-edge flip
 * test misses on non-convex polygons (the bowtie inner cap).
 */
/**
 *  exported for tests.
 *
 * @internal
 */
export function frameInsetSelfIntersects(positions: Vector3[], faceNormal: Vector3): boolean {
    const n = positions.length;
    if (n < 4) return false;
    const u = (Math.abs(faceNormal.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0));
    u.addScaledVector(faceNormal, -u.dot(faceNormal)).normalize();
    const v = new Vector3().crossVectors(faceNormal, u).normalize();
    const p2: P2[] = positions.map((p) => ({ x: p.dot(u), y: p.dot(v) }));
    for (let i = 0; i < n; i++) {
        const a1 = p2[i], a2 = p2[(i + 1) % n];
        for (let j = i + 1; j < n; j++) {
            // Skip the two adjacencies (shared endpoint) and the wrap.
            if ((j + 1) % n === i || (i + 1) % n === j) continue;
            if (segmentsIntersect2D(a1, a2, p2[j], p2[(j + 1) % n])) return true;
        }
    }
    return false;
}

/**
 * ADR-078 PR2 — binary-search the largest |inset| (same sign as
 * `requested`) that does not self-intersect, for an honest user message.
 * Returns ~0 if even a tiny inset self-intersects (degenerate face).
 */
/** @internal exported for tests. */
export function maxSafeFrameInset(
    positions: Vector3[],
    faceNormal: Vector3,
    requested: number,
): number {
    const sign = Math.sign(requested) || 1;
    let lo = 0;
    let hi = Math.abs(requested);
    for (let k = 0; k < 30; k++) {
        const mid = (lo + hi) / 2;
        const pos = computeFrameInsetPositions(positions, faceNormal, sign * mid);
        if (frameInsetIsInvalid(positions, pos, faceNormal)) hi = mid; else lo = mid;
    }
    return lo;
}

/**
 * ADR-078 PR2 — the combined frame-inset validity predicate: true iff
 * the inset polygon is degenerate via EITHER a per-edge flip (an inset
 * edge reversed vs the original — convex over-inset, which inverts the
 * polygon while keeping it simple) OR a global non-adjacent edge
 * crossing (`frameInsetSelfIntersects` — the non-convex bowtie). Both
 * are needed; the two failure modes are disjoint. An inset that
 * collapses the face to a segment or a point (a rectangle inset by half
 * its width) reverses no edge and crosses none, so it is also invalid
 * when the inset polygon has no area by the validator's own measure
 * (`checkZeroAreaFaces`: `ZERO_AREA_REL` of its extent squared).
 *
 * @internal exported for tests.
 */
export function frameInsetIsInvalid(
    orig: Vector3[],
    inset: Vector3[],
    faceNormal: Vector3,
): boolean {
    const n = orig.length;
    for (let i = 0; i < n; i++) {
        const od = new Vector3().subVectors(orig[(i + 1) % n], orig[i]);
        const fd = new Vector3().subVectors(inset[(i + 1) % n], inset[i]);
        if (od.dot(fd) < 0) return true;
    }
    const extent = scaleFor(inset);
    if (newellNormal(inset).length() <= ZERO_AREA_REL * extent * extent) return true;
    return frameInsetSelfIntersects(inset, faceNormal);
}
