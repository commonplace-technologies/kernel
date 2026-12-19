/**
 * A flat face whose outline crosses itself by less than rule 8g's band.
 *
 * Rule 8g reads two edges of a loop as crossing only past its band
 * (`LOOP_BOX_PAD_REL` of the loop's extent), and only where the two lie in
 * one plane to the angular tolerance, so a loop that crosses itself by a
 * micron, its corners a fraction of a micron off its plane, passes it. It
 * is still no face: its triangulation fills the lobe past the crossing. An
 * Offset slide makes one where it stops a micron short of a notch's far
 * wall: the notch's corners stand that micron outside the side beside it
 * (fuzz hunt bucket d288001ffe, seed-57 rerun).
 */
import { Vector3 } from '../math/linear';
import { hypot2 } from '../math/hypot';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { APPROXIMATION_REL, RESOLUTION_REL } from '../math/tolerances/basis';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { distanceToEdgeCurve } from '../half-edge/SplitPiece';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { collectVertexRing } from '../half-edge/VertexRing';
import { facesAround } from './RuledStanding';
import { say, sentences } from '../messages/say';

type P2 = readonly [number, number];

/** Whether `h` is a straight edge. */
const straight = (h: HalfEdge): boolean => !h.curve || h.curve.type === 'line';

/** Signed distance of `p` from the line `a → b` (left positive), or 0 for a point-like `a → b`. */
function side(p: P2, a: P2, b: P2): number {
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len = hypot2(dx, dy);
    return len > 0 ? (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / len : 0;
}

/** Whether `a0 → a1` and `b0 → b1` cross, each one's ends more than `pad` either side of the other's line. */
function crossBeyond(a0: P2, a1: P2, b0: P2, b1: P2, pad: number): boolean {
    const s0 = side(b0, a0, a1), s1 = side(b1, a0, a1);
    if (!((s0 > pad && s1 < -pad) || (s0 < -pad && s1 > pad))) return false;
    const t0 = side(a0, b0, b1), t1 = side(a1, b0, b1);
    return (t0 > pad && t1 < -pad) || (t0 < -pad && t1 > pad);
}

/**
 * Points a curved edge is read at: its chords' crossings with a straight
 * edge are read as the curve's.
 */
const CURVE_SAMPLES = 33;

/**
 * Whether the outer loop of flat `face`, without holes, read in its
 * plane, has two edges not sharing a corner that cross, each one's ends
 * more than resolution of the loop's extent either side of the other. A
 * curved edge is read against straight edges only, by the chords between
 * points on it (two curved edges are left to rule 8g). A flat face beside
 * a curved wall the wall's offset slides has such a crossing: a corner
 * slid a fraction of a micron past the line it slides on, the arc from
 * it crossing that line (fuzz hunt bucket d288001ffe, run 73).
 * @internal
 */
function loopCrossesFinely(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0) return false;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length < 3 || loop.some((h) => !h.twin)) return false;
    const n = flatFaceNormal(mesh, face);
    if (!n) return false;
    const u = n.clone().cross(Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
    const v = n.clone().cross(u);
    const at = (p: Vector3): P2 => [p.dot(u), p.dot(v)];
    const ends = loop.map((h) => [h.twin!.vertex, h.vertex] as const);
    const points = loop.map((h, i) => straight(h)
        ? [at(ends[i][0].position), at(ends[i][1].position)]
        : sampleHalfEdgeUniform(h, CURVE_SAMPLES, mesh).map(at));
    const pad = RESOLUTION_REL * scaleFor(ends.map(([a]) => a.position));
    for (let i = 0; i < loop.length; i++) {
        for (let j = i + 1; j < loop.length; j++) {
            if (!straight(loop[i]) && !straight(loop[j])) continue;
            const [a0, a1] = ends[i], [b0, b1] = ends[j];
            if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;
            const [line, curve] = straight(loop[i]) ? [points[i], points[j]] : [points[j], points[i]];
            for (let k = 0; k + 1 < curve.length; k++) {
                if (crossBeyond(line[0], line[1], curve[k], curve[k + 1], pad)) return true;
            }
        }
    }
    return false;
}

/**
 * The faces around `corners` whose outlines cross themselves finely
 * ({@link loopCrossesFinely}).
 * @internal
 */
export function finelyCrossingAround(mesh: HalfEdgeMesh, corners: readonly Vertex[]): Set<string> {
    const out = new Set<string>();
    for (const f of facesAround(corners)) if (loopCrossesFinely(mesh, f)) out.add(f.id);
    return out;
}

/**
 * Whether the outer loop of flat `face` touches itself: a corner of the
 * loop lies, to resolution of the loop's extent, on one of its edges that
 * does not end there. Rule 8g reads a crossing only away from the loop's
 * corners, so a loop whose arc passes through a corner of its own is no
 * crossing to it; it is still no face, two lobes pinched at a point, and
 * its triangulation fills across the pinch. An Offset slide makes one
 * where it carries a corner exactly onto the arc beside it (fuzz hunt
 * bucket d288001ffe, run 66: a three-quarter cylinder's two sides
 * pushed in until their meeting corner lies on the rim).
 * @internal
 */
function loopTouchesItself(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0 || face.surface.kind !== 'planar') return false;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length < 3 || loop.some((h) => !h.twin)) return false;
    const corners = loop.map((h) => h.vertex);
    const pad = RESOLUTION_REL * scaleFor(corners.map((v) => v.position));
    for (const h of loop) {
        for (const v of corners) {
            if (v === h.vertex || v === h.twin!.vertex) continue;
            if (distanceToEdgeCurve(mesh, h, v.position) <= pad) return true;
        }
    }
    return false;
}

/**
 * The faces around `corners` whose outlines touch themselves
 * ({@link loopTouchesItself}).
 * @internal
 */
export function selfTouchingAround(mesh: HalfEdgeMesh, corners: readonly Vertex[]): Set<string> {
    const out = new Set<string>();
    for (const f of facesAround(corners)) if (loopTouchesItself(mesh, f)) out.add(f.id);
    return out;
}

/**
 * The faces around `corners` whose outlines cross or touch themselves
 * finely ({@link finelyCrossingAround}, {@link selfTouchingAround}).
 * @internal
 */
export function finelyTangledAround(mesh: HalfEdgeMesh, corners: readonly Vertex[]): Set<string> {
    return new Set([...finelyCrossingAround(mesh, corners), ...selfTouchingAround(mesh, corners)]);
}

/**
 * The refusal a curved wall's offset (`TrimmedRailOffset.ts`) gives when
 * a flat face beside the wall would be left crossing or touching itself:
 * its outline would change. It has the offset's own name and reason, so
 * the caller takes the Boolean sweep instead, as for the offset's own.
 * @internal
 */
export function outlineWouldChange(): Error {
    const err = new Error(sentences(say('boundary-would-change')));
    err.name = 'TrimmedRailOffsetRejection';
    return Object.assign(err, { reason: 'boundary-would-change' });
}

/**
 * Whether `v` is a corner of two straight edges only, between the same
 * two faces, that run back along each other: the shorter one's far end
 * lies within approximation of `scale` of the longer one's line, inside
 * it. The two faces' boundary runs out to `v` and back, a sliver of no
 * width a feature could have, and the corner is no corner of either.
 */
function foldedCorner(mesh: HalfEdgeMesh, v: Vertex, scale: number): boolean {
    let ring: HalfEdge[];
    try {
        ring = collectVertexRing(v, mesh.loopWalkBound(), 'FineLoopCrossing');
    } catch {
        return false;
    }
    if (ring.length !== 2) return false;
    const [a, b] = ring;
    if (!a.twin || !b.twin || !straight(a) || !straight(b) || !a.face || !b.face) return false;
    if (a.face !== b.twin.face || a.twin.face !== b.face) return false;
    const da = a.vertex.position.clone().sub(v.position), db = b.vertex.position.clone().sub(v.position);
    const [long, far] = da.lengthSq() >= db.lengthSq() ? [da, db] : [db, da];
    const t = far.dot(long) / long.lengthSq();
    if (!(t > 0 && t < 1)) return false;
    return far.clone().addScaledVector(long, -t).length() <= APPROXIMATION_REL * scale;
}

/**
 * Join the two edges at each corner of the faces around `corners` that
 * is a folded corner ({@link foldedCorner}) into one. A curved wall's
 * offset makes one where a flat face's corner slides down the line its
 * two flat neighbors meet on, past a corner a micron-long edge holds
 * just above it (fuzz hunt bucket d288001ffe, run 73): the sliver is a
 * fraction of a micron wide, and its outline crosses the arc from the
 * slid corner. Returns how many corners it joined.
 * @internal
 */
export function joinFoldedCorners(mesh: HalfEdgeMesh, corners: readonly Vertex[]): number {
    let joined = 0;
    for (const f of facesAround(corners)) {
        if (!mesh.faces.has(f.id)) continue;
        const loop = mesh.getFaceVertices(f, 'outer');
        const scale = scaleFor(loop.map((v) => v.position));
        for (const v of loop) {
            if (mesh.vertices.has(v.id) && foldedCorner(mesh, v, scale) && mesh.killVertex(v)) joined++;
        }
    }
    return joined;
}
