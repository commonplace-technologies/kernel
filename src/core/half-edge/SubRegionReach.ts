/**
 * How far a window drawn on a wall (an inscribed sub-region) can be
 * recessed before the recess stops being one: the nearest far wall over
 * the whole window, and, on a curved wall, the distance at which the
 * wall's normals under the window meet (its focal distance).
 *
 * A recess moves each corner of the window along the wall's normal there
 * (ADR-026 Phase 2 a-curved). It is a valid solid only while every point
 * of its floor is still inside the material and on the near side of the
 * focal distance. Past the far wall anywhere under the window, or past
 * the focal distance, the window is cut straight in instead, by a
 * Boolean, which makes the right shape whether the cut ends in the
 * material, comes out of the far wall under part of the window, or under
 * all of it.
 *
 * Both measures are read over the window, not at one point: the far wall
 * from the window's centroid and every point of its outline (each along
 * the straight cut's direction and, on a curved wall, along the wall's
 * own normal there), the focal distance at every outline point. The wall
 * the window is drawn on is counted: on a one-face wall (a cylinder made
 * from one ruled face) its far side is that same face.
 *
 * Shared by the Offset verb's plan (`OffsetPlan.planOffset`) and the
 * experimental `subRegionOffset`, so both decide the same way.
 * @internal
 */
import { Ray, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { isEffectivelyPlanar, normalAt, raycastFace } from './RuledSurface';
import { railHostOf } from './RailHostView';
import { onSurfaceUV } from './OnSurfaceUV';
import { railPairOfFace } from './RailPairOfFace';
import { projectToRailPair, railPairNormal, railPairPoint } from '../math/RailPairEval';
import { walkWallCandidates, wallCandidates } from './WallRayBroadPhase';
import { insetBoundary } from './OutlineInset';
import { densifyLoop, isAdmissibleLoopLength, isShortLoop } from './ShortCurvedLoop';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf, deviationOfSurface } from './RenderDeviation';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { ANGULAR_RESOLUTION_SQ, RESOLUTION_REL } from '../math/tolerances/basis';
import { RAY_ORIGIN_NUDGE_REL, WINDOW_RAY_NUDGE_REL } from '../math/tolerances/halfEdge';

/** At most this many outline points are cast from (corners always kept). */
const MAX_OUTLINE_SAMPLES = 64;

/** Half-step in `u` of the focal distance's central difference. */
const FOCAL_STEP_U = 1 / 4096;

/**
 * What {@link subRegionReach} measured.
 * @internal
 */
export interface SubRegionReach {
    /**
     * The nearest far wall over the window, inward: the least distance
     * from any point of it to where the material behind it ends.
     * `+Infinity` when nothing is behind it (an open sheet).
     */
    depth: number;
    /**
     * How far IN a recess can follow the wall's normals before they meet
     * (the least focal distance under the window on the convex side).
     * `+Infinity` on a flat wall, or where the wall curves the other way.
     */
    focalIn: number;
    /** How far OUT a raise can follow them (a concave wall, a bore's). */
    focalOut: number;
    /** The straight cut's direction (unit, into the material), or `null`. */
    inward: Vector3 | null;
    /** The window's outline the samples were read from (its densified boundary). */
    outline: Vector3[];
}

/** The window's outline: its densified boundary, in its loop's order. */
function windowOutline(mesh: HalfEdgeMesh, pane: Face): Vector3[] {
    const edges = mesh.getFaceHalfEdges(pane, 'outer');
    if (isShortLoop(edges) && isAdmissibleLoopLength(edges)) return densifyLoop(edges);
    const out: Vector3[] = [];
    for (const h of edges) {
        if (h.curve && h.curve.type !== 'line') {
            const s = tessellateHalfEdge(h, deviationOf(h), mesh);
            for (let i = 0; i + 1 < s.length; i++) out.push(s[i].clone());
        } else {
            out.push(h.vertex.position.clone());
        }
    }
    return out;
}

function newell(points: readonly Vector3[]): Vector3 {
    const n = new Vector3();
    for (let i = 0; i < points.length; i++) {
        const a = points[i];
        const b = points[(i + 1) % points.length];
        n.x += (a.y - b.y) * (a.z + b.z);
        n.y += (a.z - b.z) * (a.x + b.x);
        n.z += (a.x - b.x) * (a.y + b.y);
    }
    return n;
}

/**
 * Measure how far the window `pane`, drawn on `hostFace`, can be recessed
 * or raised. Reads the mesh; changes nothing.
 * @internal
 */
export function subRegionReach(mesh: HalfEdgeMesh, hostFace: Face, pane: Face): SubRegionReach {
    const outline = windowOutline(mesh, pane);
    const none: SubRegionReach = { depth: Infinity, focalIn: Infinity, focalOut: Infinity, inward: null, outline };
    if (outline.length < 3) return none;
    const foot = scaleFor(outline) || 1;
    const centroid = outline.reduce((s, p) => s.add(p), new Vector3()).divideScalar(outline.length);

    const railFace = railHostOf(hostFace) ?? hostFace;
    const curved = hostFace.surface.kind === 'trimmed-rail' || !isEffectivelyPlanar(mesh, hostFace);
    // Each outline point's outward normal on the wall (curved walls only).
    const normals: (Vector3 | null)[] = outline.map((p) => {
        if (!curved) return null;
        const uv = onSurfaceUV(mesh, railFace, p);
        if (!uv) return null;
        const n = normalAt(mesh, railFace, uv.u, uv.v);
        return n.lengthSq() < ANGULAR_RESOLUTION_SQ ? null : n;
    });
    // The straight cut's direction: the outline's outward Newell normal
    // (outward for the counter-clockwise-from-outside loop of a window),
    // turned toward the wall's own normals where it has them.
    const outward = newell(outline);
    if (outward.lengthSq() === 0) return none;
    outward.normalize();
    const mean = normals.reduce<Vector3>((s, n) => (n ? s.add(n) : s), new Vector3());
    if (mean.lengthSq() > 0 && mean.dot(outward) < 0) outward.negate();
    const inward = outward.clone().negate();

    // ── The far wall ───────────────────────────────────────────────
    const walls = wallCandidates(mesh, pane);
    const nudge = Math.max(WINDOW_RAY_NUDGE_REL * foot, centroid.length() * RESOLUTION_REL);
    // A cast from the wall the window lies on can meet that wall's own
    // facets a chord's sag in front of it (before the exact pick loads):
    // such a hit is stepped past, and the cast goes on to the far side.
    const nearHost = 2 * deviationOfSurface(hostFace) + nudge;
    const stride = Math.max(1, Math.ceil(outline.length / MAX_OUTLINE_SAMPLES));
    const inset = insetBoundary(outline, RAY_ORIGIN_NUDGE_REL * foot);
    const casts: { origin: Vector3; dir: Vector3 }[] = [{ origin: centroid, dir: inward }];
    for (let i = 0; i < outline.length; i += stride) {
        casts.push({ origin: inset[i], dir: inward });
        const n = normals[i];
        if (n) casts.push({ origin: inset[i], dir: n.clone().negate() });
    }
    const ray = new Ray();
    const hit = new Vector3();
    let depth = Infinity;
    for (const { origin, dir } of casts) {
        ray.origin.copy(origin).addScaledVector(dir, nudge);
        ray.direction.copy(dir);
        walkWallCandidates(walls, ray, null, ({ face, verts }, enter) => {
            if (enter + nudge > depth) return false;
            let from = 0;
            for (let k = 0; k < 4; k++) {
                const r = new Ray(ray.origin.clone().addScaledVector(dir, from), dir);
                if (!raycastFace(face, verts, r, hit)) return true;
                const t = from + hit.distanceTo(r.origin);
                if (face !== hostFace || t > nearHost) {
                    depth = Math.min(depth, t + nudge);
                    return true;
                }
                from = t + nearHost;
            }
            return true;
        });
    }

    // ── The focal distance ─────────────────────────────────────────
    let focalIn = Infinity;
    let focalOut = Infinity;
    const pair = curved ? railPairOfFace(railFace)?.rails ?? null : null;
    if (pair) {
        for (let i = 0; i < outline.length; i += stride) {
            const q = projectToRailPair(pair, outline[i]);
            const u0 = Math.max(0, q.u - FOCAL_STEP_U);
            const u1 = Math.min(1, q.u + FOCAL_STEP_U);
            const ds = railPairPoint(pair, u1, q.v).sub(railPairPoint(pair, u0, q.v));
            const n0 = railPairNormal(pair, u0, q.v);
            const n1 = railPairNormal(pair, u1, q.v);
            const len2 = ds.lengthSq();
            if (!(len2 > 0) || n0.lengthSq() === 0 || n1.lengthSq() === 0) continue;
            // Curvature across the rulings with the front normal; a
            // developable wall does not curve along them.
            let k = n1.sub(n0).dot(ds) / len2;
            // Read against the wall's outward side.
            const front = railPairNormal(pair, q.u, q.v);
            const out = normals[i] ?? outward;
            if (front.dot(out) < 0) k = -k;
            if (k > 0) focalIn = Math.min(focalIn, 1 / k);
            else if (k < 0) focalOut = Math.min(focalOut, -1 / k);
        }
    }
    return { depth, focalIn, focalOut, inward, outline };
}

/**
 * How far the wall a window was drawn on stands above the window's
 * outline, along `outward`: the height of the highest point of
 * `hostFace`'s surface over the outline, above the outline's lowest
 * point. A straight cutter swept from the outline must start above it,
 * or the cap of wall it misses (the bulge of a cylinder between two
 * corners of a window) is left behind as a loose sliver. Read after the
 * window is healed out of the wall, so the wall is whole over it. `0`
 * on a flat wall, or where the wall bends away (a bore's).
 * @internal
 */
export function wallAboveOutline(mesh: HalfEdgeMesh, hostFace: Face, outline: readonly Vector3[], outward: Vector3): number {
    if (outline.length < 3) return 0;
    const n = outward.clone().normalize();
    let base = Infinity;
    let top = -Infinity;
    for (const q of outline) {
        const h = q.dot(n);
        base = Math.min(base, h);
        top = Math.max(top, h);
    }
    if (hostFace.surface.kind !== 'trimmed-rail' && isEffectivelyPlanar(mesh, hostFace)) return top - base;
    const centroid = outline.reduce((s, p) => s.add(p), new Vector3()).divideScalar(outline.length);
    const foot = scaleFor(outline) || 1;
    const below = RAY_ORIGIN_NUDGE_REL * foot;
    const stride = Math.max(1, Math.ceil(outline.length / MAX_OUTLINE_SAMPLES));
    const points: Vector3[] = [centroid];
    for (let i = 0; i < outline.length; i += stride) {
        for (const f of [1 / 3, 2 / 3]) points.push(centroid.clone().lerp(outline[i], f));
        points.push(centroid.clone().lerp(outline[i], 0.5).lerp(outline[(i + stride) % outline.length], 0.5));
    }
    const verts = mesh.getFaceVertices(hostFace, 'outer');
    const hit = new Vector3();
    const ray = new Ray();
    for (const p of points) {
        // From the base plane, under the wall, up through it.
        ray.origin.copy(p).addScaledVector(n, base - p.dot(n) - below);
        ray.direction.copy(n);
        if (raycastFace(hostFace, verts, ray, hit)) top = Math.max(top, hit.dot(n));
    }
    return top - base;
}
