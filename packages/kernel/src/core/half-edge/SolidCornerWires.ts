/**
 * SolidCornerWires — placing wires at a corner of a solid: which face sector each wire lies in.
 *
 * Plan 122 H7: moved out of `HalfEdgeMesh.ts` unchanged, as free functions
 * over the mesh. The class keeps a delegating method for each one that
 * was public, for one release.
 */
import { Vector3 } from '../math/linear';
import { TOLERANCES } from '../math/KernelTolerances';
import type { HalfEdgeMesh, Vertex, HalfEdge } from './HalfEdgeMesh';
import { ccwAngleAbout, isFanCoplanar, labeledFaceFrontNormal, outgoingEdgeDirection, wireLiesInFacePlane } from './FanGeometry';
import { bendsIntoWedge } from './WedgeSide';

/**
 * For the closed-fan sort: the wires of a closed fan whose face-bound
 * darts span no plane (a corner of a solid), each placed in the face
 * sector whose plane it lies in, strictly inside the sector's wedge —
 * as `{ at: sector index, key: angle in that face's plane }`, with each
 * sector's plane normal and first dart (`sectors`, for the caller's
 * exact order within a sector). `null`
 * when the darts span a plane (the tangent-plane sort is exact there),
 * when a face is not planar, or when any wire lies in no face's wedge
 * or in more than one: the caller then sorts as before.
 *
 * At such a corner the tangent-plane sort orders the wires about a
 * plane they do not lie in. A wire drawn on the top of a box from a
 * corner of a hole through it landed in a tunnel wall's sector, and
 * the slit pass threaded it, and everything drawn from it later, into
 * that vertical wall (validator-clean; erasing it later stranded the
 * half-edges, rule 22).
 *
 * @internal
 */
export function placeWiresAtSolidCorner(
    mesh: HalfEdgeMesh,
    v: Vertex,
    ordered: readonly HalfEdge[],
    wireOnly: readonly HalfEdge[],
): { placed: { at: number; key: number }[]; sectors: { normal: Vector3; a: Vector3 }[] } | null {
    const sectors = faceSectorsOfFan(mesh, v, ordered, false);
    if (!sectors) return null;
    const placed: { at: number; key: number }[] = [];
    for (const w of wireOnly) {
        const p = wireFaceSector(mesh, v, w, sectors, ordered);
        if (!p) return null;
        placed.push(p);
    }
    return { placed, sectors };
}

/**
 * The face sectors of a fan whose face-bound darts do not all lie in
 * one plane (where the tangent-plane sort is not exact): for sector
 * `i`, after `ordered[i]`, the plane of `ordered[i].face` and the wedge
 * from `ordered[i]` counter-clockwise to `ordered[i + 1]` in it. A fan
 * whose darts lie on one line (a vertex in the middle of a solid's
 * edge) is taken only with `onOneLine`. `null` when the darts span
 * exactly one plane and every face lies in it, or when a sector has no
 * face or a face that is not flat.
 *
 * @internal
 */
export function faceSectorsOfFan(
    mesh: HalfEdgeMesh,
    v: Vertex,
    ordered: readonly HalfEdge[],
    onOneLine: boolean,
): { normal: Vector3; band: number; a: Vector3; span: number }[] | null {
    const dir = (e: HalfEdge) => outgoingEdgeDirection(mesh, v, e).normalize();
    let span: Vector3 | null = null;
    for (let i = 0; i < ordered.length && !span; i++) {
        for (let j = i + 1; j < ordered.length && !span; j++) {
            const c = new Vector3().crossVectors(dir(ordered[i]), dir(ordered[j]));
            if (c.lengthSq() > TOLERANCES.tangentParallelism) span = c.normalize();
        }
    }
    // Darts in one plane with a face out of it (a face square to the plane the others share at an edge of the solid): its wedge is in its own plane, not the darts'.
    const across = (n: Vector3) => ordered.some((e) => { const p = e.face ? labeledFaceFrontNormal(mesh, e.face, v.position) : null; return p !== null && new Vector3().crossVectors(p.normal, n).lengthSq() > TOLERANCES.tangentParallelism; });
    if (span ? isFanCoplanar(mesh, v, [...ordered], span) && !across(span) : !onOneLine) return null;
    const N = ordered.length;
    const sectors: { normal: Vector3; band: number; a: Vector3; span: number }[] = [];
    for (let i = 0; i < N; i++) {
        const face = ordered[i].face;
        if (!face) return null;
        const plane = labeledFaceFrontNormal(mesh, face, v.position);
        const a = dir(ordered[i]);
        // On a solid's edge, a face that is not flat holds no wire by its plane: a band below zero.
        if (!plane && span === null) { sectors.push({ normal: perpendicularTo(a), band: -1, a, span: 0 }); continue; }
        if (!plane) return null;
        sectors.push({ ...plane, a, span: ccwAngleAbout(a, dir(ordered[(i + 1) % N]), plane.normal) });
    }
    return sectors;
}

/**
 * The one sector of {@link faceSectorsOfFan} whose face's plane wire
 * `w` lies in, strictly inside its wedge (`{ at, key }`, `key` the
 * angle in that plane), or `null` when it lies in none or in more
 * than one.
 *
 * @internal
 */
export function wireFaceSector(
    mesh: HalfEdgeMesh,
    v: Vertex,
    w: HalfEdge,
    sectors: readonly { normal: Vector3; band: number; a: Vector3; span: number }[],
    darts?: readonly HalfEdge[],
): { at: number; key: number; tied: boolean } | null {
    const IN_PLANE = TOLERANCES.sinThetaDegeneracy;
    const t = outgoingEdgeDirection(mesh, v, w).normalize();
    let at = -1;
    let key = 0;
    let wasTied = false;
    for (let i = 0; i < sectors.length; i++) {
        const sec = sectors[i];
        if (!wireLiesInFacePlane(mesh, v, w, t, sec)) continue;
        const ang = ccwAngleAbout(sec.a, t, sec.normal);
        const strict = ang > IN_PLANE && ang < sec.span - IN_PLANE;
        // Leaving along a side of the wedge (`darts` given): inside where it bends into the wedge.
        const TIE = TOLERANCES.tangentParallelism;
        const first = ang <= TIE || ang >= 2 * Math.PI - TIE;
        const side = first ? darts?.[i] : Math.abs(ang - sec.span) <= TIE ? darts?.[(i + 1) % darts.length] : undefined;
        const tied = !strict && side !== undefined && bendsIntoWedge(w, side, sec.normal, first);
        if (!strict && !tied) continue;
        if (at >= 0) return null;
        at = i;
        // A tie with the wedge's first side read just past it, with its last side just short of it: by
        // the side it is tied with, not by which side of the span the angle fell (a wire tied with the
        // last side of a straight wedge, read a rounding past it, was put before one tied with the first).
        key = strict ? ang : first ? (ang > Math.PI ? ang - 2 * Math.PI : ang) : ang;
        wasTied = !strict;
    }
    return at < 0 ? null : { at, key, tied: wasTied };
}

/** A unit vector square to `a`. */
function perpendicularTo(a: Vector3): Vector3 {
    const c = new Vector3().crossVectors(a, Math.abs(a.x) < 0.9 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0));
    return c.normalize();
}
