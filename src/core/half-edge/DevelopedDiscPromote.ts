/**
 * ADR-026 Phase 4c, slice 4c-10 — `PromoteRegion` of a developed-circle
 * disc: the Option-A chord prism.
 *
 * A `developed-arc` trim is a circle in its HOST's developed parameter
 * domain; the host does not travel into a standalone Context, so (as for
 * the Phase 5 rectangular windows) the promoted solid's honest geometry is
 * a CHORD prism. The Phase 5 downgrade (`surface-trim` → one `LineCurve`)
 * turns a self-loop into a point, so here the ring is expanded instead
 * into `K` line segments through its own samples:
 *
 *  - **`K`** is the ring's render sample count
 *    (`developedArcSampleCount` under the ring's own render deviation,
 *    the `κ̂`-driven count of ADR-026 §4c.3 with the 4c-2 erratum), minus
 *    the closing duplicate. The prism's base ring is therefore the SAME
 *    point set the viewport draws the decal's rim with, and every chord
 *    sags at most the render budget off the true ring.
 *  - The prism is `addPolygonPrismShell` of that ring along its Newell
 *    normal — the same builder, and the same signed-distance contract, as
 *    every other promoted polygon.
 *  - **The caps are FOLDED.** Unlike a rectangular window's four corners,
 *    a developed circle's ring on a curved wall is not planar (it follows
 *    the wall: ~r²/2R off its mean plane on a cylinder). A `K`-gon cap
 *    tagged `planar` would be a face that is not the plane it claims —
 *    the pane-sag lie that 4c-3's `host-patch` exists to avoid — and
 *    `isFaceOuterLoopPlanar` would refuse it to every later Offset. So each
 *    cap is split into `K − 2` genuinely planar triangles by `K − 3` SOFT
 *    diagonals (ADR-003's auto-fold vocabulary). The diagonals zig-zag
 *    from the ring's minimum-`u` sample, so each one pairs samples
 *    mirrored across the center's `v`-line — near-rulings of the wall — and
 *    the folded base is a faceted copy of the developable disc (its area
 *    tends to `πr²` with the chord budget), not a saddle spanned across it.
 *
 * Scope: a loop that IS one full-circle developed-arc self-loop (the only
 * shape v1 authors — sub-arcs need 4c-X), or one full geodesic circle on a
 * wall that does not unroll (ADR-108 D7: the same prism through its own
 * render samples). A ring whose projection onto its
 * Newell plane is not strictly convex (a disc wrapping far round a thin
 * cylinder) has no straight prism that is not self-intersecting, and is
 * refused with the document untouched.
 *
 * Off the first-paint path: reached only through `DevelopedArcCore`'s
 * registry (`DevelopedArcImpl.promoteDisc`), like the rest of this chunk.
 *
 * @see ADR-026 §4c.8
 * @see plan 026 slice 4c-10
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import type { EdgeCurve, IntrinsicCircleTrim } from './EdgeCurve';
import { isGeodesicCircleTrim, isIntrinsicCircleTrim } from './EdgeCurve';
import earcut from 'earcut';
import type { ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { railHostOf } from './RailHostView';
import { DevelopedTrimRejection } from './DevelopedArcCore';
import { addPolygonPrismShell } from './CuboidBuilder';
import {
    RAIL_ACCESS,
    developSurfaceTrimHost,
    developedArcSampleCount,
    developedArcTrimPointsAt,
    developedArcUV,
} from './DevelopedArcHost';
import { geodesicCircleSampleCount, geodesicCircleUVAt } from './GeodesicCircleTrim';
import { renderDeviationFor, surfaceTrimSize } from './RenderDeviation';

/**
 * The chord ring a developed-arc disc promotes to: `K` points in the
 * descriptor's canonical `t` order (the disc's own loop walk), and the
 * index of the minimum-`u` sample the cap fold starts from.
 * @internal
 */
export interface DevelopedChordRing {
    points: Vector3[];
    foldStart: number;
}

/**
 * The `K`-chord ring of a full-circle developed-arc trim under the render
 * chord budget. See the module header for why `K` is the render count.
 *
 * @throws {DevelopedTrimRejection} `promote-region-unsupported` when the
 *         host has no v1 development or a sample has no pre-image.
 * @internal
 */
export function developedChordRing(
    trim: IntrinsicCircleTrim,
    host: Face,
    maxDeviation: number = renderDeviationFor(surfaceTrimSize(trim)),
): DevelopedChordRing {
    if (isGeodesicCircleTrim(trim)) return geodesicChordRing(trim, host, maxDeviation);
    const hd = developSurfaceTrimHost(host);
    if (!hd.ok) {
        throw new DevelopedTrimRejection(
            'promote-region-unsupported',
            'The curved face this circle was drawn on can no longer be unrolled, so the region cannot be promoted.',
        );
    }
    const n = developedArcSampleCount(hd.development, trim.uvCurve, maxDeviation);
    const ts: number[] = [];
    // n samples close the circle (t = 0 and t = 1 coincide): K = n − 1.
    for (let i = 0; i < n - 1; i++) ts.push(i / (n - 1));
    const points = developedArcTrimPointsAt(trim, host, ts);
    let foldStart = 0;
    let uMin = Infinity;
    for (let i = 0; i < ts.length; i++) {
        // `u` UNWRAPPED about the center, so a seam-straddling ring compares.
        const uv = developedArcUV(hd.development, trim.uvCurve, ts[i]);
        if (uv && uv.u < uMin) {
            uMin = uv.u;
            foldStart = i;
        }
    }
    return { points, foldStart };
}

/**
 * ADR-108 D7 — {@link developedChordRing} for a geodesic circle (a circle
 * on a wall that does not unroll): `K` = its render sample count less the
 * closing one, the points its rim is drawn with, the fold from its
 * minimum-`u` sample.
 */
function geodesicChordRing(
    trim: IntrinsicCircleTrim & { uvCurve: { type: 'geodesic-circle' } },
    host: Face,
    maxDeviation: number,
): DevelopedChordRing {
    let n: number;
    try {
        n = geodesicCircleSampleCount(trim, host, RAIL_ACCESS, maxDeviation);
    } catch {
        throw new DevelopedTrimRejection(
            'promote-region-unsupported',
            'The curved face this circle was drawn on has changed, so the region cannot be promoted.',
        );
    }
    const ts: number[] = [];
    for (let i = 0; i < n - 1; i++) ts.push(i / (n - 1));
    const points = developedArcTrimPointsAt(trim, host, ts);
    const uvs = geodesicCircleUVAt(trim, host, RAIL_ACCESS, ts);
    let foldStart = 0;
    for (let i = 1; i < uvs.length; i++) if (uvs[i][0] < uvs[foldStart][0]) foldStart = i;
    return { points, foldStart };
}

function newellNormal(points: readonly Vector3[]): Vector3 {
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

/** Strict convexity of the ring projected onto the plane normal to `n`. */
function projectsStrictlyConvex(points: readonly Vector3[], n: Vector3): boolean {
    const k = points.length;
    const e1 = new Vector3();
    const e2 = new Vector3();
    const cross = new Vector3();
    for (let i = 0; i < k; i++) {
        e1.subVectors(points[(i + 1) % k], points[i]);
        e2.subVectors(points[(i + 2) % k], points[(i + 1) % k]);
        if (cross.crossVectors(e1, e2).dot(n) <= 0) return false;
    }
    return true;
}

/**
 * Fold one `K`-gon cap into `K − 2` triangles with `K − 3` soft diagonals,
 * zig-zagging from `start` (see the module header).
 */
function foldCap(mesh: HalfEdgeMesh, cap: Face, start: Vertex): void {
    const loop = mesh.getFaceVertices(cap, 'outer');
    const k = loop.length;
    const s = loop.indexOf(start);
    if (s < 0) throw new Error('DevelopedDiscPromote: fold start is not on the cap');
    const at = (i: number) => loop[(((s + i) % k) + k) % k];
    // strip = [c0, c1, c−1, c2, c−2, …]; consecutive pairs are the
    // triangle-strip rungs, except the first and last, which are ring edges.
    const strip: Vertex[] = [at(0)];
    for (let lo = 1, hi = k - 1; lo <= hi; lo++, hi--) {
        strip.push(at(lo));
        if (lo !== hi) strip.push(at(hi));
    }
    for (let j = 1; j < strip.length - 2; j++) {
        const he = mesh.makeFaceEdge(strip[j], strip[j + 1]);
        he.isSoft = true;
        if (he.twin) he.twin.isSoft = true;
    }
}

/** The vertex of `face` nearest `p`. */
function nearestOn(mesh: HalfEdgeMesh, face: Face, p: Vector3): Vertex {
    let best: Vertex | null = null;
    let bestD = Infinity;
    for (const v of mesh.getFaceVertices(face, 'outer')) {
        const d = v.position.distanceToSquared(p);
        if (d < bestD) {
            bestD = d;
            best = v;
        }
    }
    if (!best) throw new Error('DevelopedDiscPromote: empty cap');
    return best;
}

/**
 * Build the Option-A chord prism of a developed-arc disc into `mesh`
 * (fresh): base = the `K`-chord ring, extruded `distance` along its
 * Newell normal (sign as {@link addPolygonPrismShell}), both caps folded.
 * Validator-clean, χ = 2, no `surface-trim` survives.
 *
 * @throws {DevelopedTrimRejection} `promote-region-unsupported` when the
 *         ring does not project strictly convex, or the host no longer
 *         develops. `mesh` is untouched when this throws.
 * @internal
 */
export function buildDevelopedDiscChordPrism(
    mesh: HalfEdgeMesh,
    trim: IntrinsicCircleTrim,
    host: Face,
    distance: number,
): void {
    const { points, foldStart } = developedChordRing(trim, host);
    const nRaw = newellNormal(points);
    if (!(nRaw.lengthSq() > 0) || !projectsSimple(points, nRaw)) throw wrapsTooFar();
    // (A ring that projects simple but not convex has its caps cut by
    // their own triangulation, `chordPrism`.)
    if (!projectsStrictlyConvex(points, nRaw)) {
        chordPrism(mesh, points, nRaw, distance);
        return;
    }
    const faces = addPolygonPrismShell(mesh, points, distance);
    const k = points.length;
    const caps = faces.filter((f) => mesh.getFaceVertices(f, 'outer').length === k);
    if (caps.length !== 2) throw new Error(`DevelopedDiscPromote: expected 2 caps, got ${caps.length}`);
    // The base carries the ring points exactly; the top is the ring
    // moved `distance` along the unit Newell normal (for either sign —
    // see `addPolygonPrismShell`'s reversal).
    const baseStart = points[foldStart];
    const topStart = baseStart.clone().addScaledVector(nRaw.clone().normalize(), distance);
    const [c0, c1] = caps;
    const c0HasBase = nearestOn(mesh, c0, baseStart).position.distanceToSquared(baseStart)
        <= nearestOn(mesh, c1, baseStart).position.distanceToSquared(baseStart);
    const base = c0HasBase ? c0 : c1;
    const top = c0HasBase ? c1 : c0;
    foldCap(mesh, base, nearestOn(mesh, base, baseStart));
    foldCap(mesh, top, nearestOn(mesh, top, topStart));
}

function wrapsTooFar(): DevelopedTrimRejection {
    return new DevelopedTrimRejection(
        'promote-region-unsupported',
        'This region wraps too far around the curved face to promote as a straight-sided region.',
    );
}

/** `(x, y)` of `points` in the plane normal to `n`. */
function projected(points: readonly Vector3[], n: Vector3): Array<[number, number]> {
    const z = n.clone().normalize();
    const x = new Vector3(1, 0, 0);
    if (Math.abs(z.x) > 0.9) x.set(0, 1, 0);
    x.sub(z.clone().multiplyScalar(x.dot(z))).normalize();
    const y = new Vector3().crossVectors(z, x);
    return points.map((p) => [p.dot(x), p.dot(y)]);
}

/** Does the ring project, onto the plane normal to `n`, to a simple polygon? */
function projectsSimple(points: readonly Vector3[], n: Vector3): boolean {
    const q = projected(points, n);
    const k = q.length;
    const orient = (a: [number, number], b: [number, number], c: [number, number]) =>
        (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    for (let i = 0; i < k; i++) {
        const a = q[i], b = q[(i + 1) % k];
        for (let j = i + 2; j < k; j++) {
            if (i === 0 && j === k - 1) continue;
            const c = q[j], d = q[(j + 1) % k];
            const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
            if (o1 * o2 <= 0 && o3 * o4 <= 0) return false;
        }
    }
    return true;
}

/**
 * The chord prism of a ring that projects simple onto the plane normal to
 * `n` (`addPolygonPrismShell` along `n`), each cap cut into planar
 * triangles along the soft diagonals of its projection's triangulation.
 */
function chordPrism(mesh: HalfEdgeMesh, points: readonly Vector3[], n: Vector3, distance: number): void {
    const faces = addPolygonPrismShell(mesh, points.map((p) => p.clone()), distance);
    const k = points.length;
    for (const cap of faces.filter((f) => mesh.getFaceVertices(f, 'outer').length === k)) {
        const loop = mesh.getFaceVertices(cap, 'outer');
        const q = projected(loop.map((v) => v.position), n);
        const tris = earcut(q.flat());
        const done = new Set<string>();
        for (let t = 0; t < tris.length; t += 3) {
            for (const [a, b] of [[tris[t], tris[t + 1]], [tris[t + 1], tris[t + 2]], [tris[t + 2], tris[t]]]) {
                const lo = Math.min(a, b), hi = Math.max(a, b);
                // (A ring edge, or a diagonal already cut.)
                if (hi - lo === 1 || (lo === 0 && hi === k - 1) || done.has(`${lo}|${hi}`)) continue;
                done.add(`${lo}|${hi}`);
                const he = mesh.makeFaceEdge(loop[lo], loop[hi]);
                he.isSoft = true;
                if (he.twin) he.twin.isSoft = true;
            }
        }
    }
}

/**
 * Plan 026 4c-X — the chord prism of a region bounded by pieces of
 * circles drawn on a curved wall (a lens, a crescent, a circle cut by a
 * window or a rim): each piece of a circle is replaced by chords through
 * the points its rim is drawn with (as {@link developedChordRing} does for
 * a whole circle), every other edge by its chord, and the ring extruded
 * `distance` along its Newell normal, the caps cut into planar triangles
 * (soft diagonals).
 *
 * `loop` is the region's boundary in order, each edge's curve and the
 * point it starts at; `source` is the mesh the circles are exact in (their
 * rail hosts are read there). An edge of another curve (a wall's rim) is
 * replaced by chords through its points within the render deviation.
 *
 * @throws {DevelopedTrimRejection} `promote-region-unsupported` when a
 *         host is gone or no longer develops, an edge cannot be read,
 *         or the ring does
 *         not project to a simple polygon. `mesh` is untouched when this
 *         throws.
 * @internal
 */
export function buildIntrinsicLoopChordPrism(
    mesh: HalfEdgeMesh,
    loop: ReadonlyArray<{ curve: EdgeCurve; start: Vector3 }>,
    source: HalfEdgeMesh,
    distance: number,
): void {
    const points: Vector3[] = [];
    for (let i = 0; i < loop.length; i++) {
        const { curve, start } = loop[i];
        const end = loop[(i + 1) % loop.length].start;
        if (curve.type === 'line') { points.push(start.clone()); continue; }
        let pts: Vector3[] | null;
        if (isIntrinsicCircleTrim(curve)) {
            const host = railHostOf(source.faces.get(curve.hostFaceId));
            if (!host) throw new DevelopedTrimRejection('promote-region-unsupported', 'The curved face this circle was drawn on is no longer in the model.');
            const k = pieceSampleCount(curve, host);
            const ts: number[] = [];
            for (let j = 0; j < k; j++) ts.push(j / (k - 1));
            pts = developedArcTrimPointsAt(curve, host, ts);
        } else {
            pts = curveSamples({ curve, start, end }, source);
        }
        if (!pts) throw new DevelopedTrimRejection('promote-region-unsupported', 'An edge of this region could not be read, so the region cannot be promoted.');
        // (An edge may walk its curve from either end.)
        if (pts[pts.length - 1].distanceToSquared(start) < pts[0].distanceToSquared(start)) pts.reverse();
        points.push(start.clone(), ...pts.slice(1, -1));
    }
    const n = newellNormal(points);
    if (points.length < 3 || !(n.lengthSq() > 0) || !projectsSimple(points, n)) throw wrapsTooFar();
    chordPrism(mesh, points, n, distance);
}

/**
 * A curve's points, doubled until no chord sags off the curve by more
 * than the render deviation of the curve's size (at most 1024 chords).
 */
function curveSamples(ic: ImprintCurve, source: HalfEdgeMesh): Vector3[] | null {
    // (Its own parameter, which may run either way along the edge.)
    const at = imprintCurvePoint(ic, source);
    if (!at) return null;
    for (let n = 8; ; n *= 2) {
        const pts: Vector3[] = [];
        const mid: Vector3[] = [];
        for (let i = 0; i <= n; i++) pts.push(at(i / n));
        for (let i = 0; i < n; i++) mid.push(at((i + 0.5) / n));
        let size = 0;
        for (const p of pts) size = Math.max(size, p.distanceTo(pts[0]));
        let sag = 0;
        for (let i = 0; i < n; i++) sag = Math.max(sag, mid[i].distanceTo(pts[i].clone().lerp(pts[i + 1], 0.5)));
        if (sag <= renderDeviationFor(size) || n >= 1024) return pts;
    }
}

/** A piece of a circle's render sample count (both ends included). */
function pieceSampleCount(trim: IntrinsicCircleTrim, host: Face): number {
    const dev = renderDeviationFor(surfaceTrimSize(trim));
    try {
        if (isGeodesicCircleTrim(trim)) return Math.max(2, geodesicCircleSampleCount(trim, host, RAIL_ACCESS, dev));
        const hd = developSurfaceTrimHost(host);
        if (hd.ok) return Math.max(2, developedArcSampleCount(hd.development, trim.uvCurve, dev));
    } catch { /* refused below */ }
    throw new DevelopedTrimRejection('promote-region-unsupported', 'The curved face this circle was drawn on has changed, so the region cannot be promoted.');
}
