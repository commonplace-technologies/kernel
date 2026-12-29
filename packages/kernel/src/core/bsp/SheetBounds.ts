/**
 * The checks a Boolean's result is held to where A is an open sheet
 * (`PrepareExactOptions.openA`). Neither the sheet nor the result encloses
 * a volume, but both end at the same open edge, so the result less the
 * sheet is a closed surface: its vector area is zero, and what it encloses
 * is what the Boolean added or took away.
 *
 * The kernel only.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { computeFaceMoments } from '../half-edge/FaceArea';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { M_AREA, M_Q, M_VEC } from '../half-edge/SurfaceMoments';
import { BOOLEAN_VOLUME_BOUND_REL, VECTOR_AREA_CLOSURE_REL } from '../math/tolerances/halfEdge';
import type { BooleanOp } from './Recombine';

/** Area, vector area and flux (three times a volume) of all of `mesh`'s faces, about `o`. */
function sums(mesh: HalfEdgeMesh, o: Vector3): { area: number; vec: Vector3; flux: number } {
    const vec = new Vector3();
    let area = 0, flux = 0;
    for (const f of mesh.faces.values()) {
        const m = computeFaceMoments(mesh, f, o);
        area += m[M_AREA];
        flux += m[M_Q];
        vec.x += m[M_VEC]; vec.y += m[M_VEC + 1]; vec.z += m[M_VEC + 2];
    }
    return { area, vec, flux };
}

/**
 * Why `result` cannot be `op` of the open sheet `a` and a solid of volume
 * `vb`, or `null`: a face turned over, or more added (a union) or taken
 * away (a difference) than the solid holds, or the other way about.
 * @internal
 */
export function sheetResultProblem(op: BooleanOp, a: HalfEdgeMesh, result: HalfEdgeMesh, vb: number): { reason: 'turned-over' | 'volume-bounds'; message: string } | null {
    const o = new Vector3();
    for (const v of a.vertices.values()) o.addScaledVector(v.position, 1 / a.vertices.size);
    const was = sums(a, o), is = sums(result, o);
    const open = is.vec.distanceTo(was.vec);
    if (open > VECTOR_AREA_CLOSURE_REL * (was.area + is.area)) {
        return { reason: 'turned-over', message: /* internal */ `The sheet's vector area changed by ${open.toPrecision(3)}.` };
    }
    const gained = ((is.flux - was.flux) / 3) * (op === 'union' ? 1 : -1);
    const slack = BOOLEAN_VOLUME_BOUND_REL * Math.abs(vb);
    if (gained >= -slack && gained <= vb + slack) return null;
    return { reason: 'volume-bounds', message: /* internal */ `The ${op} changed the sheet's volume by ${gained.toPrecision(6)} of ${vb.toPrecision(6)}.` };
}
