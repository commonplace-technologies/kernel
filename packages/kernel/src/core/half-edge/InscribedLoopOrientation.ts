/**
 * Which way does a closed loop drawn inside a face run, relative to that
 * face? (ADR-006 H2 hole routing.)
 *
 * When `detectFace` routes a newly closed loop as a hole of the face it
 * was drawn on, the loop becomes two things at once: a new face (the
 * pane) on one side, and an inner loop of the host on the other. ADR-006
 * requires the host's inner loop to wind OPPOSITE its outer loop, so the
 * pane must wind LIKE the host. Which side is which used to follow the
 * direction the loop happened to be drawn in, so half of all panes came
 * out inside-out: on a flat face (and on a digon band) as the validator's
 * "innerLoops[0] winding is same-direction as outer" error, and on a
 * monogon cylinder wall silently, because a monogon's corner normal is
 * zero and the validator cannot compare against it.
 *
 * {@link inscribedLoopRunsWithHost} answers the question on the host's
 * own terms:
 *
 *  - **Planar host** (any descriptor, including an ADR-003 flat `ruled`
 *    quad and a monogon / digon disc): the Newell normal of the host's
 *    DENSIFIED outer boundary against the loop's. Curved boundary edges
 *    are densified on both sides because a corner polygon can wind the
 *    wrong way (a pac-man's three corners run opposite its body) or not
 *    at all (a monogon has one corner).
 *  - **Curved rail host** (`ruled` / `developable-bezier` whose boundary
 *    is not planar): the loop's orientation in the host's `(u, v)`
 *    (`RailLoopOrientation`, in the lazy developed-arc chunk; the Line
 *    tool starts that load when a gesture first lands on a rail host).
 *  - Anything that cannot be judged — a degenerate host, a trim that will
 *    not evaluate, a corner that will not invert, or a curved host before
 *    the chunk has loaded: `null`, and the caller keeps the historical
 *    draw-direction answer.
 *
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { hasRails } from './FaceSurface';
import { railHostOf } from './RailHostView';
import { densifyLoop, newellNormal } from './ShortCurvedLoop';
import { developedArcImplOrNull } from './DevelopedArcCore';
import { TOLERANCES } from '../math/KernelTolerances';

/**
 * `true` when `loop` (a closed half-edge cycle lying on `host`) winds like
 * `host`'s outer loop, `false` when it winds against it, `null` when that
 * cannot be judged.
 * @internal
 */
export function inscribedLoopRunsWithHost(
    mesh: HalfEdgeMesh,
    host: Face,
    loop: readonly HalfEdge[],
): boolean | null {
    if (host.surface.kind === 'trimmed-rail') {
        // ADR-026 §G slice 3 — read on the face's rail view; the face
        // itself winds `(u, v)`-CCW (rule 21), like a rail host.
        const view = railHostOf(host);
        return view ? developedArcImplOrNull()?.railLoopRunsWithHost(mesh, view, loop) ?? null : null;
    }
    if (hasRails(host.surface) && !mesh.isFaceOuterLoopPlanar(host, TOLERANCES.facePlanarity)) {
        return developedArcImplOrNull()?.railLoopRunsWithHost(mesh, host, loop) ?? null;
    }
    try {
        // Only the SIGN of the dot is read, so neither normal needs
        // normalizing: a degenerate host or loop gives 0, which is `null`.
        const dot = newellNormal(densifyLoop(loop)).dot(newellNormal(densifyLoop(mesh.getFaceHalfEdges(host, 'outer'))));
        return dot === 0 ? null : dot > 0;
    } catch {
        return null; // `SurfaceTrimUnresolved` — no honest ring to read.
    }
}
