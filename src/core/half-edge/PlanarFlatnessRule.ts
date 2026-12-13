/**
 * Validator rule 24 (planar flatness, opt-in `checkPlanarFlatness`): see
 * the rule's comment in `MeshValidator.ts`.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { newellNormal } from './ShortCurvedLoop';
import { getPlanarityRel } from './useExactTopology';
import { planarityBand, scaleFor } from '../math/ScaleRelativeTolerance';
import { ZERO_AREA_REL } from './DegeneracyRules';
import { SurfaceTrimUnresolved } from './EdgeCurve';
import type { HalfEdge } from './HalfEdgeMesh';
import { vertexGlueGap } from './GluedSeam';

function readableSamples(h: HalfEdge, mesh: HalfEdgeMesh): Vector3[] | null {
    try {
        return sampleHalfEdgeUniform(h, 5, mesh);
    } catch (e) {
        if (e instanceof SurfaceTrimUnresolved) return null;
        throw e;
    }
}

/**
 * Each `planar` face whose outer loop, curved edges sampled, leaves the
 * planarity band of its Newell plane, widened by its tolerant edges' and
 * vertices' tolerance (ADR-126 D2) as rule 35 widens it, and at a corner
 * by the gap of the glued seams there (ADR-308). Faces in `skip`
 * (rule 2's), and loops with no area (rule 34's), are not read.
 * @internal
 */
export function checkPlanarFlatness(mesh: HalfEdgeMesh, skip: ReadonlySet<string>): string[] {
    const errors: string[] = [];
    for (const [faceId, face] of mesh.faces) {
        if (face.surface.kind !== 'planar') continue;
        if (!face.outerLoop || skip.has(faceId)) continue;
        const pts: Vector3[] = [];
        // Each point's own tolerance (ADR-126 D2): its tolerant edge's, or its vertex's own.
        const tols: number[] = [];
        for (const h of mesh.getFaceEdges(face, 'outer')) {
            if (h.curve.type !== 'line') {
                // A trim that cannot be read is rule 15's to report.
                const smp = readableSamples(h, mesh);
                if (!smp) { pts.length = 0; break; }
                for (let i = 1; i < smp.length; i++) {
                    pts.push(smp[i]);
                    tols.push(Math.max(h.tol ?? 0, i === smp.length - 1 ? Math.max(h.vertex.tol ?? 0, vertexGlueGap(h.vertex)) : 0));
                }
            } else {
                pts.push(h.vertex.position);
                tols.push(Math.max(h.tol ?? 0, h.next?.tol ?? 0, h.vertex.tol ?? 0, vertexGlueGap(h.vertex)));
            }
        }
        if (pts.length < 3) continue;
        const n = newellNormal(pts);
        const len = n.length();
        // A loop with no area (corners collinear to rounding: what BSP
        // assembly leaves along a seam) has no plane to be off; that is
        // rule 34's, reported on request.
        const extent = scaleFor(pts);
        if (!(len > ZERO_AREA_REL * extent * extent) || !Number.isFinite(len)) continue;
        n.divideScalar(len);
        const band = planarityBand(extent, getPlanarityRel());
        // Measured from the outline's centroid. A tolerant face (an
        // imported one, ADR-126) is widened as rule 35 widens it:
        // each point by its own tolerance and the face's largest.
        const c = new Vector3();
        for (const q of pts) c.add(q);
        c.divideScalar(pts.length);
        let faceTol = 0;
        for (const t of tols) if (t > faceTol) faceTol = t;
        let worst = 0;
        let over = false;
        for (let i = 0; i < pts.length; i++) {
            const q = pts[i];
            const d = Math.abs((q.x - c.x) * n.x + (q.y - c.y) * n.y + (q.z - c.z) * n.z);
            if (d > worst) worst = d;
            if (d > band + (faceTol > 0 ? tols[i] + faceTol : 0)) over = true;
        }
        if (over) {
            errors.push(
                `Face ${faceId}: kind 'planar' but its outer loop is not flat ` +
                    `(a point ${worst.toPrecision(3)} off its plane; band ${band.toPrecision(3)}${faceTol > 0 ? `, edge tolerance ${faceTol.toPrecision(3)}` : ''})`,
            );
        }
    }
    return errors;
}
