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
import type { Vector3 } from 'three';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { getSegmentIntersection } from '../math/MathUtils';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { LOOP_BOX_PAD_REL } from '../math/tolerances/halfEdge';
import { newellNormal } from './ShortCurvedLoop';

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
    const len = Math.hypot(dx, dy, dz);
    if (len === 0) return false;
    const off = (v: Vector3): number => {
        const wx = v.x - a.x, wy = v.y - a.y, wz = v.z - a.z;
        return Math.hypot(wy * dz - wz * dy, wz * dx - wx * dz, wx * dy - wy * dx) / len;
    };
    return off(p) <= band && off(q) <= band;
}

/**
 * One error per face whose single loop crosses itself, naming
 * the first pair of edges found.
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
        const loop = mesh.getFaceHalfEdges(face, 'outer');
        if (loop.length < 4) continue; // a triangle cannot cross itself
        if (loop.some((e) => !e.twin)) continue;
        const straight = loop.map((e) => !e.curve || e.curve.type === 'line');
        const ends = loop.map((e) => [e.twin!.vertex.position, e.vertex.position] as const);
        const pad = LOOP_BOX_PAD_REL * scaleFor(ends.map(([a]) => a));
        if (kind === 'ruled' && (!straight.every(Boolean) || !inOnePlane(ends.map(([a]) => a), pad))) continue;
        const lo = ends.map(([a, b]) => [Math.min(a.x, b.x) - pad, Math.min(a.y, b.y) - pad, Math.min(a.z, b.z) - pad]);
        const hi = ends.map(([a, b]) => [Math.max(a.x, b.x) + pad, Math.max(a.y, b.y) + pad, Math.max(a.z, b.z) + pad]);
        const apart = (i: number, j: number): boolean =>
            lo[i][0] > hi[j][0] || lo[j][0] > hi[i][0] ||
            lo[i][1] > hi[j][1] || lo[j][1] > hi[i][1] ||
            lo[i][2] > hi[j][2] || lo[j][2] > hi[i][2];
        search: for (let i = 0; i < loop.length; i++) {
            if (!straight[i]) continue;
            const a0 = loop[i].twin!.vertex, a1 = loop[i].vertex;
            for (let j = i + 1; j < loop.length; j++) {
                if (!straight[j]) continue;
                const b0 = loop[j].twin!.vertex, b1 = loop[j].vertex;
                if (a0 === b0 || a0 === b1 || a1 === b0 || a1 === b1) continue;
                if (apart(i, j)) continue;
                const at = getSegmentIntersection(a0.position, a1.position, b0.position, b1.position);
                if (!at) continue;
                // Through the inside of both edges: a corner on a corner, or a
                // sliver thinner than the band, is a degenerate face (rule 34).
                if ([a0, a1, b0, b1].some((v) => v.position.distanceTo(at) <= pad)) continue;
                // Edges lying along each other (a spike folded back on
                // itself, a sliver thinner than the band): a near-parallel
                // pair can still yield a point, so test it directly.
                if (alongLine(b0.position, b1.position, a0.position, a1.position, pad)
                    || alongLine(a0.position, a1.position, b0.position, b1.position, pad)) continue;
                errors.push(
                    `Face ${faceId}: outer edge ${loop[i].id} crosses outer edge ${loop[j].id} ` +
                    `at (${at.x.toFixed(3)}, ${at.y.toFixed(3)}, ${at.z.toFixed(3)})`,
                );
                break search;
            }
        }
    }
    return errors;
}
