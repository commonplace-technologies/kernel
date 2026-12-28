/**
 * Validator rule 8g: the outer loop of a face without holes does not
 * cross itself. Moved out of `MeshValidator.ts` (file-size cap).
 *
 * Rule 8e tests every pair of loops of a face, its outer loop against
 * itself included, but only on a face with holes, so a single-loop face
 * went untested. A push that slid a wall's edge past the wall's far side
 * (the verb fuzzer, 2026-11-17: a triangle beside a wall pulled down
 * through the wall's bottom edge) left a figure-eight loop that every
 * other rule passed. Its tab winds against the rest of the wall, and no
 * triangulation of such a loop is a surface: the composer's soup of that
 * solid enclosed 6.84 where its corner fan read 4.03.
 *
 * An arc or ellipse is tested against the straight edges as the conic it
 * is (rule 8e's `conicCrossing`), so a re-fit arc that swings through a
 * straight side of its own face is reported. Two curved edges, of any
 * kind, are tested against each other on the polylines they are drawn
 * with (`curvesCross`), so a face whose two arcs bulge through each other
 * is reported too (#861); a curved edge other than a conic is not tested
 * against a straight one.
 *
 * `planar` faces only by default: a `ruled` face may cross itself, flat
 * or not (a loft whose corners are paired half a turn round is kept and
 * says so). A caller that wants a flat `ruled` face held to the rule too
 * (a box's walls are flat `ruled` quads) passes `flatRuled`. Straight edges: a curved edge's chord can cross what the edge
 * itself never touches, so a curved edge is left out of the test, but the
 * straight edges of a loop that also has curved ones are still tested
 * against each other. Leaving such a loop out whole (as this rule did
 * until 2026-12-08) let a corner dragged across a filleted wall pass
 * while the fillet's arc was in the loop, and fail once a later re-fit
 * turned that arc into a line. Two edges with no shared vertex that cross
 * through the inside of both; edges that only touch at a corner, or lie
 * along each other, are left to the degenerate-face rules (a sliver
 * thinner than the band has every pair of sides along each other).
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { isFlatRuledFace } from './FlatRailPair';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import { tessellateHalfEdge } from './EdgeTessellation';
import { deviationOf } from './RenderDeviation';
import { conicCrossing } from './ConicLoopContainment';
import { getSegmentIntersection } from '../math/MathUtils';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { newellNormal } from './ShortCurvedLoop';
import { hypot3 } from '../math/hypot';
import { collectVertexRing } from './VertexRing';
import { pinchedLoopLobe } from './PinchedLoopLobe';

/** Whether every point of `pts` lies within `band` of their (Newell) plane. */
function inOnePlane(pts: readonly Vector3[], band: number): boolean {
    const n = newellNormal(pts);
    const len = n.length();
    if (!(len > 0) || !Number.isFinite(len)) return false;
    n.divideScalar(len);
    const c = pts[0];
    return pts.every((p) => Math.abs((p.x - c.x) * n.x + (p.y - c.y) * n.y + (p.z - c.z) * n.z) <= band);
}

/** Whether `p` and `q` both lie within `band` of the line through `a` and `b`. */
function alongLine(p: Vector3, q: Vector3, a: Vector3, b: Vector3, band: number): boolean {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
    const len = hypot3(dx, dy, dz);
    if (len === 0) return false;
    const off = (v: Vector3): number => {
        const wx = v.x - a.x, wy = v.y - a.y, wz = v.z - a.z;
        return hypot3(wy * dz - wz * dy, wz * dx - wx * dz, wx * dy - wy * dx) / len;
    };
    return off(p) <= band && off(q) <= band;
}

/** A curved edge as the polyline it is drawn with, or `null` when it cannot be read. */
function densified(mesh: HalfEdgeMesh, e: HalfEdge): Vector3[] | null {
    try {
        const pts = tessellateHalfEdge(e, deviationOf(e), mesh);
        return pts.length >= 2 ? pts : null;
    } catch (err) {
        if (err instanceof SurfaceTrimUnresolved) return null;
        throw err;
    }
}

/**
 * Where a straight edge crosses a conic one, read off the conic: its chords
 * find the candidates, `conicCrossing` says whether the conic itself is
 * crossed. `null` when it is not, or when the conic reading does not apply.
 * A chord corner lying on the other edge (within `pad`) is a candidate too:
 * chords meet only strictly inside both, so a line through a corner of the
 * conic's polyline was missed (hunt bucket a039bd23a4: a box's top moved
 * down through a groove's crest crossed each quarter circle at one).
 */
function conicMeetsLine(eA: HalfEdge, pa: readonly Vector3[], eB: HalfEdge, pb: readonly Vector3[], pad: number): Vector3 | null {
    let near = false;
    for (let x = 0; x + 1 < pa.length && !near; x++) {
        for (let y = 0; y + 1 < pb.length && !near; y++) {
            near = getSegmentIntersection(pa[x], pa[x + 1], pb[y], pb[y + 1]) !== null
                || (x > 0 && nearSegment(pa[x], pb[y], pb[y + 1], pad))
                || (y > 0 && nearSegment(pb[y], pa[x], pa[x + 1], pad));
        }
    }
    if (!near) return null;
    return conicCrossing(eA, pa, eB, pb) ?? null;
}

/**
 * Where two curved edges cross, read on the polylines they are drawn
 * with: a point where a chord of `pa` crosses a chord of `pb` more than
 * `pad` from every corner of either edge, with `pa` running more than
 * `depth` (both edges' chord sag and `pad`) from `pb` on each side of it
 * before it crosses again, reaches a corner it shares with `pb`, or ends.
 * Chords cut inside a curve by its sag, so two curves that only touch (a
 * cylinder's rim tangent to the rim of a hole in its cap, at a corner or
 * not) have chords that cross in a thin sliver beside the touch; at a
 * crossing (the lens of (#861): two arcs bulging toward each other until
 * each passes through the other) `pa` swings well past `pb` on both sides.
 */
function curvesCross(pa: readonly Vector3[], pb: readonly Vector3[], corners: readonly Vector3[], pad: number, depth: number): Vector3 | null {
    // Every chord crossing, as (chord of `pa`, fraction along it, point), in order along `pa`.
    const hits: { x: number; t: number; at: Vector3 }[] = [];
    for (let x = 0; x + 1 < pa.length; x++) {
        const len = pa[x].distanceTo(pa[x + 1]);
        for (let y = 0; y + 1 < pb.length; y++) {
            const at = getSegmentIntersection(pa[x], pa[x + 1], pb[y], pb[y + 1]);
            if (at) hits.push({ x, t: len > 0 ? pa[x].distanceTo(at) / len : 0, at });
        }
    }
    if (hits.length === 0) return null;
    hits.sort((p, q) => p.x - q.x || p.t - q.t);
    const off = (p: Vector3): number => {
        let d = Infinity;
        for (let y = 0; y + 1 < pb.length; y++) d = Math.min(d, distanceToSegment(p, pb[y], pb[y + 1]));
        return d;
    };
    // How far `pa` runs from `pb` at its points after chord `from` up to the end of chord `to`.
    const swing = (from: number, to: number): number => {
        let d = 0;
        for (let k = from + 1; k <= to; k++) d = Math.max(d, off(pa[k]));
        return d;
    };
    for (let k = 0; k < hits.length; k++) {
        const { x, at } = hits[k];
        if (corners.some((c) => c.distanceTo(at) <= pad)) continue;
        const before = swing(k > 0 ? hits[k - 1].x : -1, x);
        const after = swing(x, k + 1 < hits.length ? hits[k + 1].x : pa.length - 1);
        if (before > depth && after > depth) return at;
    }
    return null;
}

/** The distance from `p` to the segment from `a` to `b`. */
function distanceToSegment(p: Vector3, a: Vector3, b: Vector3): number {
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const apx = p.x - a.x, apy = p.y - a.y, apz = p.z - a.z;
    const len2 = abx * abx + aby * aby + abz * abz;
    const t = len2 > 0 ? Math.min(1, Math.max(0, (apx * abx + apy * aby + apz * abz) / len2)) : 0;
    return hypot3(apx - t * abx, apy - t * aby, apz - t * abz);
}

/** The least distance between the segments `a`–`b` and `c`–`d`. */
function segmentsDistance(a: Vector3, b: Vector3, c: Vector3, d: Vector3): number {
    const ends = Math.min(distanceToSegment(a, c, d), distanceToSegment(b, c, d), distanceToSegment(c, a, b), distanceToSegment(d, a, b));
    const u = b.clone().sub(a), v = d.clone().sub(c), n = u.clone().cross(v), w = c.clone().sub(a), nn = n.lengthSq();
    if (nn === 0) return ends;
    // Where the two lines come closest, if that is inside both segments.
    const s = w.clone().cross(v).dot(n) / nn, t = w.clone().cross(u).dot(n) / nn;
    return s >= 0 && s <= 1 && t >= 0 && t <= 1 ? Math.min(ends, Math.abs(w.dot(n)) / Math.sqrt(nn)) : ends;
}

/**
 * Whether two edges, one of them curved, stay apart although their chords
 * meet: the polylines they are drawn with come nowhere closer than what each
 * may stand off its curve. `false` where one cannot be read.
 * @internal
 */
export function curvesStandApart(mesh: HalfEdgeMesh, eA: HalfEdge, eB: HalfEdge): boolean {
    const [pa, pb] = [densified(mesh, eA), densified(mesh, eB)];
    if (!pa || !pb) return false;
    const gap = deviationOf(eA) + deviationOf(eB) + LOOP_BOX_PAD_REL * scaleFor([...pa, ...pb]);
    return pa.every((p, i) => i === 0 || pb.every((q, j) => j === 0 || segmentsDistance(pa[i - 1], p, pb[j - 1], q) > gap));
}

/** Whether `p` lies within `pad` of the segment from `a` to `b`. */
function nearSegment(p: Vector3, a: Vector3, b: Vector3, pad: number): boolean {
    return distanceToSegment(p, a, b) <= pad;
}

/**
 * Where the closed loop `loop` (a face's outer loop, or a loop about to
 * become one) crosses itself, as rule 8g reads it: the first pair of edges
 * found, and the point. `null` when it does not, or when the loop is not
 * read (under four edges, an edge without a twin). With `ruled`, the loop
 * is a `ruled` face's: read only when every edge is straight and its
 * corners lie in one plane. `band`: the band to read it with, in place of
 * the loop's own (`LOOP_BOX_PAD_REL` of its extent): an edit that will
 * shrink the loop asks what the smaller loop's band will read.
 * @internal
 */
export function loopSelfCrossing(
    mesh: HalfEdgeMesh, loop: readonly HalfEdge[], ruled = false, band?: number,
): { first: HalfEdge; second: HalfEdge; at: Vector3 } | null {
    if (loop.length < 3 || loop.some((e) => !e.twin)) return null;
    const straight = loop.map((e) => !e.curve || e.curve.type === 'line');
    // A straight triangle cannot cross itself; one with an arc can (the arc swings through a side).
    if (loop.length < 4 && straight.every(Boolean)) return null;
    const ends = loop.map((e) => [e.twin!.vertex.position, e.vertex.position] as const);
    const pad = band ?? LOOP_BOX_PAD_REL * scaleFor(ends.map(([a]) => a));
    if (ruled && (!straight.every(Boolean) || !inOnePlane(ends.map(([a]) => a), pad))) return null;
    const lo = ends.map(([a, b]) => [Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.min(a.z, b.z) - pad]);
    const hi = ends.map(([a, b]) => [Math.max(a.x, b.x) + pad, Math.max(a.y, b.y) + pad, Math.max(a.z, b.z) + pad]);
    const apart = (i: number, j: number): boolean =>
        lo[i][0] > hi[j][0] || lo[j][0] > hi[i][0] ||
        lo[i][1] > hi[j][1] || lo[j][1] > hi[i][1] ||
        lo[i][2] > hi[j][2] || lo[j][2] > hi[i][2];
    const conic = loop.map((e, i) => !straight[i] && (e.curve.type === 'arc' || e.curve.type === 'ellipse'));
    // A curved edge's dense polyline and its box (its chord's box need not hold it). A curved edge
    // of a kind other than a conic is read only against other curved edges (`curvesCross`).
    const dense = loop.map((e, i) => (straight[i] ? null : densified(mesh, e)));
    const curvedOnly = loop.map((_, i) => !straight[i] && !conic[i]);
    for (let i = 0; i < loop.length; i++) {
        const d = dense[i];
        if (!d) continue;
        for (const q of d) {
            lo[i][0] = Math.min(lo[i][0], q.x - pad); lo[i][1] = Math.min(lo[i][1], q.y - pad); lo[i][2] = Math.min(lo[i][2], q.z - pad);
            hi[i][0] = Math.max(hi[i][0], q.x + pad); hi[i][1] = Math.max(hi[i][1], q.y + pad); hi[i][2] = Math.max(hi[i][2], q.z + pad);
        }
    }
    for (let i = 0; i < loop.length; i++) {
        if (!straight[i] && !dense[i]) continue;
        const a0 = loop[i].twin!.vertex, a1 = loop[i].vertex;
        for (let j = i + 1; j < loop.length; j++) {
            if (!straight[j] && !dense[j]) continue;
            if ((curvedOnly[i] && straight[j]) || (curvedOnly[j] && straight[i])) continue;
            const b0 = loop[j].twin!.vertex, b1 = loop[j].vertex;
            if (!straight[i] && !straight[j]) {
                const at = apart(i, j) ? null : curvesCross(dense[i]!, dense[j]!, [a0, a1, b0, b1].map((v) => v.position), pad,
                    pad + deviationOf(loop[i]) + deviationOf(loop[j]));
                if (at) return { first: loop[i], second: loop[j], at };
                continue;
            }
            const shared = a0 === b0 || a0 === b1 ? a0 : a1 === b0 || a1 === b1 ? a1 : null;
            // Two edges from one corner meet there; a straight edge and a conic from one corner meet the
            // conic again where the straight edge cuts its circle a second time (a corner slid round an
            // arc past the far side of its face): the straight edge is read from `pad` past the corner.
            if (shared && (straight[i] === straight[j] || (a0 === b0 || a0 === b1) === (a1 === b0 || a1 === b1))) continue;
            if (apart(i, j)) continue;
            const line = (v0: typeof a0, v1: typeof a0): Vector3[] => [v0, v1].map((v, k) => {
                if (v !== shared) return v.position;
                const other = (k === 0 ? v1 : v0).position;
                const len = v.position.distanceTo(other);
                return len > 2 * pad ? v.position.clone().lerp(other, pad / len) : v.position;
            });
            const at = straight[i] && straight[j]
                ? getSegmentIntersection(a0.position, a1.position, b0.position, b1.position)
                : conicMeetsLine(loop[i], dense[i] ?? line(a0, a1), loop[j], dense[j] ?? line(b0, b1), pad);
            if (!at) continue;
            // Through the inside of both edges: a corner on a corner, or a
            // sliver thinner than the band, is a degenerate face (rule 34).
            if ([a0, a1, b0, b1].some((v) => v.position.distanceTo(at) <= pad)) continue;
            // Edges lying along each other (a spike folded back on
            // itself, a sliver thinner than the band): a near-parallel
            // pair can still yield a point, so test it directly.
            if (straight[i] && straight[j] && (alongLine(b0.position, b1.position, a0.position, a1.position, pad)
                || alongLine(a0.position, a1.position, b0.position, b1.position, pad))) continue;
            return { first: loop[i], second: loop[j], at };
        }
    }
    return null;
}

/**
 * One error per face whose single loop crosses itself, naming
 * the first pair of edges found ({@link loopSelfCrossing}).
 * @param options.flatRuled - Also test `ruled` faces with straight edges
 *   whose corners lie in one plane (default `false`, as rule 8g reads).
 * @internal
 */
export function selfCrossingOuterLoops(mesh: HalfEdgeMesh, options: { flatRuled?: boolean } = {}): string[] {
    const errors: string[] = [];
    for (const [faceId, face] of mesh.faces) {
        if (face.innerLoops.length > 0) continue; // rule 8e
        const kind = face.surface.kind;
        // A curved face's straight edges are rulings and seams, not its outline in a plane.
        if (kind !== 'planar' && !(kind === 'ruled' && options.flatRuled)) continue;
        const outer = mesh.getFaceHalfEdges(face, 'outer');
        const crossing = loopSelfCrossing(mesh, outer, kind === 'ruled');
        const lobe = crossing || kind !== 'planar' ? null : pinchedLoopLobe(mesh, outer, LOOP_BOX_PAD_REL * scaleFor(outer.map((e) => e.vertex.position)));
        if (lobe) errors.push(`Face ${faceId}: outer loop runs out past its outline to (${lobe.x.toFixed(3)}, ${lobe.y.toFixed(3)}, ${lobe.z.toFixed(3)}) and back`);
        if (!crossing) continue;
        const { first, second, at } = crossing;
        errors.push(
            `Face ${faceId}: outer edge ${first.id} crosses outer edge ${second.id} ` +
            `at (${at.x.toFixed(3)}, ${at.y.toFixed(3)}, ${at.z.toFixed(3)})`,
        );
    }
    return errors;
}

/**
 * Where the single loop of `face` crosses itself, read as a flat face's
 * outline (rule 8g's planar reading, conics included) when `face` is
 * `planar` or a `ruled` face whose rails lie in one plane
 * (`isFlatRuledFace`: a revolve's cap is one). `null` for a holed face
 * (rule 8e), a curved one, or a loop that does not cross itself.
 *
 * Rule 8g reads a `ruled` face only when all its edges are straight, so a
 * flat cap whose straight seam swings through its own arc rail passes it;
 * an edit that moves such a cap's corners asks this (#385: a push slid a
 * revolve wall's corner round the outer arc, and the cap's seam cut
 * through the hole's rim).
 * @internal
 */
function flatFaceSelfCrossing(mesh: HalfEdgeMesh, face: Face): { first: HalfEdge; second: HalfEdge; at: Vector3 } | null {
    if (face.innerLoops.length > 0) return null;
    const kind = face.surface.kind;
    if (kind !== 'planar' && !(kind === 'ruled' && isFlatRuledFace(mesh, face))) return null;
    return loopSelfCrossing(mesh, mesh.getFaceHalfEdges(face, 'outer'));
}

/**
 * The first face with a corner at one of `corners` whose loop crosses
 * itself as a flat face's ({@link flatFaceSelfCrossing}), or `null`.
 * @internal
 */
export function flatFaceCrossingAround(mesh: HalfEdgeMesh, corners: readonly Vertex[]): Face | null {
    const bound = mesh.loopWalkBound();
    const seen = new Set<Face>();
    for (const v of corners) {
        for (const h of collectVertexRing(v, bound, 'flatFaceCrossingAround')) {
            for (const f of [h.face, h.twin?.face]) {
                if (!f || seen.has(f)) continue;
                seen.add(f);
                if (flatFaceSelfCrossing(mesh, f)) return f;
            }
        }
    }
    return null;
}
