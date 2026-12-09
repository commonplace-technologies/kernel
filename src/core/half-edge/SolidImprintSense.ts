/**
 * Which way a piece of one solid lying on the other faces it (same-facing
 * or opposed), read by stepping off the piece along its surface normal:
 * `classifyImprintedPieces`' `on` sense, moved from `SolidImprint.ts`.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { faceModel } from '../math/CurveSurfaceIntersection';
import type { SolidClassification, SolidSide } from './ExactSolidClassify';

/** A point against one of the two operands, read through the operand's held classifier.
 * @internal */
export type Classify = (mesh: HalfEdgeMesh, p: Vector3) => SolidClassification;

/**
 * Halvings of the step off the surface before the `on` sense is refused:
 * from half the piece's clearance down to well under any weld (a part a
 * few centimeters across, a gap of a micron or two beside the piece).
 */
const SENSE_TRIES = 24;

/** A normal of the face's surface at its sample (either sense). */
function surfaceNormal(mesh: HalfEdgeMesh, face: Face, at: [number, number]): Vector3 | null {
    const m = faceModel(face, { faces: mesh.faces });
    if (typeof m === 'string') return null;
    if (m.space === 'plane') return m.plane!.n.clone().normalize();
    const { su, sv } = m.surf!.partials(at[0], at[1]);
    const n = new Vector3().crossVectors(su, sv);
    return n.lengthSq() > 0 ? n.normalize() : null;
}

/**
 * Same-facing or opposed, for a piece of `own` lying on `other`: step off
 * the sample point along the surface normal and ask both solids. Both
 * solids on the same side of the step means their outward normals agree.
 *
 * The step is taken both ways, and read only when each solid lies on
 * opposite sides of the two steps, as it does across its own boundary. A
 * step that reaches past another of either solid's faces (a sliver of a
 * hole a micron or two wide beside the piece, DeepCAD 0095: the first step
 * crossed it, and the piece read `opposed`) finds a solid on one side of
 * both, and is halved.
 * @internal
 */
export function onSense(
    own: HalfEdgeMesh, other: HalfEdgeMesh, face: Face, point: Vector3, at: [number, number], clearance: number, classify: Classify,
): 'same' | 'opposed' | null {
    const n = surfaceNormal(own, face, at);
    if (!n) return null;
    const sideAt = (mesh: HalfEdgeMesh, q: Vector3): SolidSide | null => {
        const c = classify(mesh, q);
        return c.kind === 'classified' && c.side !== 'on' ? c.side : null;
    };
    let step = 0.5 * clearance;
    for (let k = 0; k < SENSE_TRIES; k++, step *= 0.5) {
        const ahead = point.clone().addScaledVector(n, step);
        const behind = point.clone().addScaledVector(n, -step);
        const so = sideAt(own, ahead);
        const st = sideAt(other, ahead);
        if (!so || !st) continue;
        const sob = sideAt(own, behind);
        const stb = sideAt(other, behind);
        if (!sob || !stb || so === sob || st === stb) continue;
        return so === st ? 'same' : 'opposed';
    }
    return null;
}
