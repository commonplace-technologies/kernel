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
import { RESOLUTION_REL } from '../math/tolerances/basis';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import type { Face, HalfEdgeMesh, Vertex } from '../half-edge/HalfEdgeMesh';
import { distanceToEdgeCurve } from '../half-edge/SplitPiece';
import { facesAround } from './RuledStanding';

type P2 = readonly [number, number];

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
 * Whether the outer loop of flat `face`, all straight and without holes,
 * read in its plane, has two edges not sharing a corner that cross, each
 * one's ends more than resolution of the loop's extent either side of
 * the other.
 * @internal
 */
export function straightLoopCrossesFinely(mesh: HalfEdgeMesh, face: Face): boolean {
    if (face.innerLoops.length > 0) return false;
    const loop = mesh.getFaceHalfEdges(face, 'outer');
    if (loop.length < 4 || loop.some((h) => !h.twin || (h.curve && h.curve.type !== 'line'))) return false;
    const n = flatFaceNormal(mesh, face);
    if (!n) return false;
    const u = n.clone().cross(Math.abs(n.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0)).normalize();
    const v = n.clone().cross(u);
    const at = (p: Vector3): P2 => [p.dot(u), p.dot(v)];
    const ends = loop.map((h) => [h.twin!.vertex, h.vertex] as const);
    const flat = ends.map(([a, b]) => [at(a.position), at(b.position)] as const);
    const pad = RESOLUTION_REL * scaleFor(ends.map(([a]) => a.position));
    for (let i = 0; i < loop.length; i++) {
        for (let j = i + 1; j < loop.length; j++) {
            const [a0, a1] = ends[i], [b0, b1] = ends[j];
            if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;
            if (crossBeyond(flat[i][0], flat[i][1], flat[j][0], flat[j][1], pad)) return true;
        }
    }
    return false;
}

/**
 * The faces around `corners` whose outlines cross themselves finely
 * ({@link straightLoopCrossesFinely}).
 * @internal
 */
export function finelyCrossingAround(mesh: HalfEdgeMesh, corners: readonly Vertex[]): Set<string> {
    const out = new Set<string>();
    for (const f of facesAround(corners)) if (straightLoopCrossesFinely(mesh, f)) out.add(f.id);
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
export function loopTouchesItself(mesh: HalfEdgeMesh, face: Face): boolean {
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
