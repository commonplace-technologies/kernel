/**
 * Cut an edge at a point where the face beside it is a ruled wall with
 * that edge as a rail, and carry the cut down the wall's ruling there to
 * its other rail, so both pieces are ruled quads again (the hinge on a face of a solid with a hole or a curved
 * edge).
 *
 * `splitEdge` alone leaves the wall with five edges, which no longer reads
 * as a ruled quad: it is re-described as a `trimmed-rail` face, and a
 * cylinder wall cut that way does not tessellate as the cylinder it was.
 * The wall of a pocket or a through-hole round a circle, or the round side
 * of a bulged prism, is such a wall. The ruling through the cut is the
 * straight line `S(u, ·)` of `S(u, v) = (1 − v)·A(u) + v·B(ũ)`
 * (`resolveRailBFlip`), so the wall is the same point set in two pieces.
 *
 * The cut runs on through every ruled wall stacked beyond (a pocket in a
 * pocket) and ends on a flat face, or on nothing. Any other face it would
 * reach is refused, with nothing changed.
 * @internal
 */
import type { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { LINE_CURVE } from './EdgeCurve';
import { makeQuadRuledSurface } from './FaceSurface';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { resolveRailBFlip } from './RuledSurface';
import { flatFaceNormal } from './FaceRegion';
import { relativeCoincidenceTolerance, scaleFor, magnitudeFor } from '../math/ScaleRelativeTolerance';

/**
 * One wall the cut crosses: down its ruling from its rail to `to` on its
 * other rail, `other`.
 * @internal
 */
export interface RulingStep {
    wall: Face;
    other: HalfEdge;
    to: Vector3;
}

/**
 * The parameter in [0, 1] of the point of `h` (in its own direction)
 * nearest `p`, and its distance.
 * @internal
 */
export function nearestParamOnHalfEdge(h: HalfEdge, p: Vector3): { t: number; distance: number } {
    const n = 64;
    const params = Array.from({ length: n + 1 }, (_, i) => i / n);
    const pts = sampleHalfEdgeAtParameters(h, params);
    let best = 0;
    for (let i = 1; i <= n; i++) if (pts[i].distanceToSquared(p) < pts[best].distanceToSquared(p)) best = i;
    let lo = Math.max(0, (best - 1) / n);
    let hi = Math.min(1, (best + 1) / n);
    const at = (t: number) => sampleHalfEdgeAtParameters(h, [t])[0].distanceToSquared(p);
    for (let k = 0; k < 60; k++) {
        const m1 = lo + (hi - lo) / 3;
        const m2 = hi - (hi - lo) / 3;
        if (at(m1) <= at(m2)) hi = m2;
        else lo = m1;
    }
    const t = (lo + hi) / 2;
    return { t, distance: Math.sqrt(at(t)) };
}

/** The other rail of a ruled `wall` with `rail` as one of its rails, and the flip. */
function railsOf(wall: Face, rail: HalfEdge): { other: HalfEdge; flip: boolean } | null {
    const s = wall.surface;
    if (s.kind !== 'ruled') return null;
    if (s.railA !== rail && s.railB !== rail) return null;
    return { other: s.railA === rail ? s.railB : s.railA, flip: resolveRailBFlip(s.railA, s.railB) };
}

/**
 * Is `f` a face a plain split leaves as it was: none, or flat (a `ruled`
 * descriptor on a flat quad, read along its curves)?
 */
function takesPlainSplit(mesh: HalfEdgeMesh, f: Face | null): boolean {
    if (!f || f.surface.kind === 'planar') return true;
    if (f.surface.kind !== 'ruled') return false;
    const n = flatFaceNormal(mesh, f);
    if (!n) return false;
    const pts = mesh.getFaceHalfEdges(f).flatMap((h) => sampleHalfEdgeAtParameters(h, [0, 0.25, 0.5, 0.75]));
    const tol = relativeCoincidenceTolerance(scaleFor(pts), magnitudeFor(pts));
    return pts.every((q) => Math.abs(q.clone().sub(pts[0]).dot(n)) <= tol);
}

/**
 * Plan the cut of `h`'s edge at `p` (on its interior) through the faces on
 * `h.twin`'s side: the ruled walls it runs down, in order. `null` when it
 * would reach a face that is neither a ruled wall with that edge as a rail
 * nor flat.
 * @internal
 */
export function planRulingCut(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3): RulingStep[] | null {
    const steps: RulingStep[] = [];
    const seen = new Set<Face>();
    let edge = h;
    let at = p.clone();
    for (;;) {
        const rail = edge.twin;
        if (!rail) return null;
        const wall = rail.face;
        if (takesPlainSplit(mesh, wall)) return steps;
        if (seen.has(wall!)) return null;
        seen.add(wall!);
        const rails = railsOf(wall!, rail);
        if (!rails) return null;
        const t = nearestParamOnHalfEdge(rail, at).t;
        const to = sampleHalfEdgeAtParameters(rails.other, [rails.flip ? 1 - t : t])[0];
        steps.push({ wall: wall!, other: rails.other, to });
        edge = rails.other;
        at = to;
    }
}

/**
 * Cut `h`'s edge at `p` and every ruled wall the plan crosses down its
 * ruling (see {@link planRulingCut}, which must not be `null`). Returns
 * the vertex at `p`. Call inside a command that rolls back.
 * @internal
 */
export function cutAlongRuling(mesh: HalfEdgeMesh, h: HalfEdge, p: Vector3, steps: readonly RulingStep[]): Vertex {
    // Deepest first: a closed band's far rim reads which way round it runs
    // from its near rim while that is still one whole circle (the pocket
    // floor under an imprinted hole, `selfLoopArcForward`); cut first, the
    // near rim could no longer tell it, and the floor turned over.
    const bottoms: Vertex[] = [];
    for (let i = steps.length - 1; i >= 0; i--) bottoms[i] = mesh.splitEdge(steps[i].other, steps[i].to.clone());
    const first = mesh.splitEdge(h, p.clone());
    let top = first;
    steps.forEach((step, i) => {
        const chord = mesh.splitFaceAlongCurve(step.wall, top, bottoms[i], LINE_CURVE);
        for (const part of [chord.face, chord.twin?.face]) {
            if (!part) continue;
            part.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(part, 'outer'));
            part.isSimpleCache = null;
            mesh.reindexFace(part);
        }
        top = bottoms[i];
    });
    return first;
}
