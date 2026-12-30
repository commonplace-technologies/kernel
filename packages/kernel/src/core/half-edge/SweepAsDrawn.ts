/**
 * A profile swept where it is drawn (`SweepOptions.placed: 'as-drawn'`,
 * `sweep`'s `position: 'keep'`): the first station's frame is the
 * profile's own basis, so the start cap is the profile unmoved and every
 * station carries it as the path carries that frame. Exact or refused,
 * never faceted.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { Vector3 } from '../math/linear';
import { say, sentences } from '../messages/say';
import { planExactSweep, planPathStations, profileBasisOf, sweepExact, type SweepPlacement } from './SweepExact';
import type { FrameMode } from './Sweep';
import { planTranslationSweep } from './SweepTranslation';
import { SweepRefusal } from './SweepRefusal';

/**
 * The placement that leaves the profile where it is drawn: the first
 * station's own frame (right, up, at the path's start), read from the
 * stations a placed sweep along `path` takes. `null` when the exact sweep
 * does not carry the path.
 * @internal
 */
export function placementAsDrawn(path: readonly HalfEdge[]): SweepPlacement | null {
    const stations = planPathStations(path, 'rotation-minimizing', { exactCurves: true });
    if (!stations) return null;
    const e = stations.start.elements;
    const v = new Vector3(e[4], e[5], e[6]);
    return { basis: { centroid: new Vector3(e[12], e[13], e[14]), u: new Vector3(e[0], e[1], e[2]), v }, up: v.clone() };
}

/**
 * Sweep `profileFace` along `path` from where it is drawn. With
 * `frameMode: 'translation'` it is carried without turning, moved at each
 * station by the path's run from its start; else by the least turn.
 * @internal
 */
export function sweepAsDrawn(
    mesh: HalfEdgeMesh,
    profileFace: Face,
    path: readonly HalfEdge[],
    frameMode: FrameMode,
): { finalCap: Face | null; startCap: Face | null; sideFaces: Face[] } {
    if (frameMode === 'translation') {
        const own = profileBasisOf(mesh, profileFace);
        const start = path[0].twin?.vertex.position;
        const plan = own && start ? planTranslationSweep(mesh, profileFace, path, { ...own, centroid: start.clone() }) : null;
        if (!plan) throw new SweepRefusal('translation-path', sentences(say('translation-path')));
        return sweepExact(mesh, profileFace, plan);
    }
    const placed = placementAsDrawn(path);
    const plan = placed ? planExactSweep(mesh, profileFace, path, 'rotation-minimizing', { polygonOnPolyline: true, placed }) : null;
    if (!plan) throw new SweepRefusal('path-curve-kind', sentences(say('path-curve-kind#profile-kept')));
    return sweepExact(mesh, profileFace, plan);
}
