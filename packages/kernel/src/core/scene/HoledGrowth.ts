/**
 * A flat face with a hole in it pulled out where the hole's walls lean: the
 * hole goes on up through what is grown in the planes of its walls, opening
 * out or closing in, as the outline's walls go on in theirs (decision
 * 2026-12-23). A beveled opening in a frame (ABC-0007 00075056) opens until
 * it runs over the frame's edge there, and the face goes on with what is
 * left of it; where nothing is, the push ends, the distance its one stop
 * (decision 2026-12-24, as a face that narrows to a line).
 *
 * What is grown is the frustums the outline sweeps less the frustums each
 * hole sweeps, composed as solids, so no event between the outline and a
 * hole has to be found first. Solids of flat faces only.
 * @internal
 */
import { hasCurvedFace, standingLoops } from '../half-edge/ExactCarve';
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { fuseGrownPrism } from '../half-edge/GrownFaceOverlap';
import { composeAssemblySyncIfReady } from '../half-edge/LiveComposer';
import type { PlaneMovePlan } from '../half-edge/PlaneResolve';
import { offsetSaid } from '../half-edge/OffsetSaid';
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import { APPROXIMATION_REL } from '../math/tolerances/basis';
import { besidePlane, cornerRate, type Plane } from './BesidePlane';
import { frustumCarveKeepsGoneFacesGone, frustumSolid, shaftThrough, slideFrustum, type SlideFrustum } from './OffsetPastEvent';
import type { Outline } from './SlottedOutline';
import { refuseSaid, type OffsetNoticeEnv } from './OffsetStepEnv';

/** The hole `loop` of a flat face (outward normal `normal`) as the outline of a face filling it, its walls facing out of the hole; `null` where one is not flat. */
function holeOutline(mesh: HalfEdgeMesh, loop: readonly HalfEdge[], normal: Vector3): Outline<Plane & { readonly face: string }> | null {
    const edges = [...loop].reverse();
    const sides = edges.map((h) => {
        const plane = h.curve.type === 'line' && h.twin?.face ? besidePlane(mesh, h.twin.face) : null;
        return plane && { n: plane.n.clone().negate(), d: -plane.d, face: h.twin!.face!.id };
    });
    if (edges.length < 3 || !sides.every((s) => s !== null)) return null;
    const rates = sides.map((s, i) => cornerRate(s, sides[(i + 1) % sides.length], normal));
    // Edge `i` ends at corner `i`: turned round, that is where the loop's own edge starts.
    return rates.every((r) => r !== null) ? { corners: edges.map((h) => h.twin!.vertex.position.clone()), rates, sides } : null;
}

/** What `outline`, the frustums of the face's outline, grows to `travel`, less its holes: the solid, and how far out it reaches. */
function grown(mesh: HalfEdgeMesh, holes: readonly (readonly HalfEdge[])[], outline: SlideFrustum, travel: number): { solid: HalfEdgeMesh; reach: number } | null {
    const block = frustumSolid(outline, outline.toLine ? outline.reach : travel);
    if (!block) return null;
    const shafts: { mesh: HalfEdgeMesh }[] = [];
    for (const loop of holes) {
        const hole = holeOutline(mesh, loop, outline.normal);
        const shaft = hole && shaftThrough(hole, outline.normal, travel, outline.tol);
        if (!shaft) return null;
        shafts.push({ mesh: shaft });
    }
    const solid = composeAssemblySyncIfReady([block], shafts)?.mesh;
    if (!solid) return null;
    const from = outline.corners[0];
    return { solid, reach: Math.max(0, ...[...solid.vertices.values()].map((v) => v.position.clone().sub(from).dot(outline.normal))) };
}

/** Whether a flat face of `solid` lies `travel` out from the face `outline` starts on, facing as it does. */
function endsInFace(solid: HalfEdgeMesh, { corners, normal, tol }: SlideFrustum, travel: number): boolean {
    return [...solid.faces.values()].some((f) => (flatFaceNormal(solid, f)?.normalize().dot(normal) ?? 0) >= TOLERANCES.coplanarNormalDot
        && Math.abs(solid.getFaceVertices(f, 'outer')[0].position.clone().sub(corners[0]).dot(normal) - travel) <= tol);
}

/**
 * Pull flat `face` out by `distance` (its slide `plan`), its holes going on
 * up in the planes of their walls: whether it was grown, or refused where
 * nothing of the face is left on the way; `null`, the mesh untouched, where
 * it is not built (a curved wall, something standing in the face).
 * @internal
 */
export function growWithHoles(mesh: HalfEdgeMesh, face: Face, plan: PlaneMovePlan | null, distance: number, env: OffsetNoticeEnv): boolean | null {
    if (!plan || distance <= 0 || hasCurvedFace(mesh) || standingLoops(mesh, face).length > 0) return null;
    const holes = face.innerLoops.map((_, i) => mesh.getFaceHalfEdges(face, i));
    const to = (travel: number) => {
        const outline = slideFrustum(mesh, face, plan, travel) ?? slideFrustum(mesh, face, plan, travel, true);
        const made = outline && grown(mesh, holes, outline, travel);
        return made && { ...made, outline };
    };
    let made = to(distance);
    const near = APPROXIMATION_REL * distance;
    if (!made || (made.reach >= distance - near && !endsInFace(made.solid, made.outline, distance))) {
        // Just where the last of the face goes: built from further on, the walls meet in their own line.
        made = to(distance * 1.25);
        if (!made || made.reach > distance + near) return null;
    }
    if (made.reach < distance - near) {
        refuseSaid(env, 'too-far', offsetSaid('offset/past-line', { limit: made.reach }, env.formatDistance), [made.reach]);
        return false;
    }
    const { solid, outline } = made, before = mesh.toJSON();
    if (fuseGrownPrism(mesh, face.id, distance, () => solid, true) && frustumCarveKeepsGoneFacesGone(outline, mesh)) return true;
    mesh.fromJSON(before);
    return null;
}
