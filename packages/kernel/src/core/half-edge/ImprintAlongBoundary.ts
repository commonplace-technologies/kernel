/**
 * A solid imprint's curve pieces that run along their face's own boundary,
 * dropped (`SolidImprint.ts`, step 2c): the face already has that edge, so
 * there is nothing to cut, and the imprint cannot lay a curve over an edge
 * (`curve-unsplittable`). OCCT `bop*_simple` ZL5: a cylinder through a
 * torus's tube meets it on the two circles where the torus's quarter
 * patches meet, so each patch's answer runs along its own edge.
 *
 * An imported edge holds what lies in its tube (ADR-126 D2, `tubeOf`):
 * ABC 0007 00070148's freeform push-in stands a cutter wall on the pushed
 * face's tolerant Bézier rim (tube 1.9e-7), and the wall's marched curve on
 * the neighbor patch runs 1e-9 to 9e-9 off that rim. Read at the
 * imprint's band alone (3e-9) it was kept, and its crossings with the very
 * edge it lies along could not be told apart (`edge-unreadable`).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import type { ImprintCurve } from './Imprint';
import { imprintCurvePoint } from './ImprintCurvePoint';
import { edgeHolds, tubeOf } from './ImprintTubes';
import { paddedCurveBox } from './FaceBounds';
import type { Vector3 } from '../math/linear';
import { stretchCrossesFace } from './StretchAlongEdges';

/** Samples per piece checked against the face's edges. */
const SAMPLES = 8;

/** Do two edges share an end? */
function meet(h: HalfEdge, g: HalfEdge): boolean {
    const ends = [h.vertex, h.twin?.vertex];
    return ends.includes(g.vertex) || (!!g.twin && ends.includes(g.twin.vertex));
}

/** Every half-edge on the face's loops. */
function loopEdges(face: Pick<Face, 'outerLoop' | 'innerLoops'>): HalfEdge[] {
    const out: HalfEdge[] = [];
    for (const root of [face.outerLoop, ...face.innerLoops]) {
        let h: HalfEdge | null = root;
        for (let k = 0; h && k < 4096; k++) {
            out.push(h);
            h = h.next;
            if (h === root) break;
        }
    }
    return out;
}

/**
 * Drop, on each face of `mesh` in `onFace`, the pieces every sample of
 * which an edge of the face holds within `tol` plus the edge's tube.
 * Returns how many.
 * @internal
 */
export function dropPiecesAlongBoundary(mesh: HalfEdgeMesh, onFace: Map<Face, ImprintCurve[]>, tol: number): number {
    let dropped = 0;
    for (const [face, list] of onFace) {
        // A closed band's seam (the face on both sides) is not kept: the
        // imprint moves it off the curves it cuts (`moveSeamOffCurves`), and
        // a piece along it is then cut where it lies.
        const edges = loopEdges(face).filter((h) => h.twin?.face !== face);
        const loops = [face.outerLoop, ...face.innerLoops].map((root) => loopEdges({ outerLoop: root, innerLoops: [] }).filter((h) => h.twin?.face !== face));
        // Each edge's curve inside a box grown by `tol`: a point outside it
        // is off the edge's interior, so only its ends are asked (ABC
        // 00066881: a face of 2,221 edges, every one solved for every sample).
        const reach = edges.map((h) => tol + tubeOf(h));
        const boxes = edges.map((h, k) => paddedCurveBox(h, reach[k]));
        const holds = (k: number, p: Vector3): boolean => {
            const box = boxes[k];
            if (box && (p.x < box[0] || p.y < box[1] || p.z < box[2] || p.x > box[3] || p.y > box[4] || p.z > box[5])) {
                const h = edges[k];
                return h.vertex.position.distanceTo(p) <= reach[k] || (!!h.twin && h.twin.vertex.position.distanceTo(p) <= reach[k]);
            }
            return edgeHolds(mesh, edges[k], p, reach[k]);
        };
        const kept = list.filter((ic) => {
            const at = imprintCurvePoint(ic, mesh);
            if (!at) return true;
            // Each sample on an edge, and each two in a row on one edge or
            // on two that meet: a piece leaving one loop for another runs
            // between them inside the face (ABC 0007 00072291: a cap across
            // a fin's end face, 5e-5 between its outline and its hole, then
            // along the hole's edge; one sample per 9e-5 read it as along).
            // An edge joins the run only from an edge the run is on: a
            // sample that both long sides of a face narrower than two bands
            // hold is not a step from one to the other (verb soak seed 3,
            // 2026-11-28: a cut across a wall's 2e-6 end, at a weld of
            // 1.1e-6, read as along both sides and dropped on the wall
            // alone, `imprint:unpartnered`).
            let last: number[] = [];
            for (let i = 0; i <= SAMPLES; i++) {
                const p = at(i / SAMPLES);
                const held = edges.flatMap((_, k) => (holds(k, p) ? [k] : []));
                const now = i === 0 ? held : held.filter((k) => last.some((j) => j === k || meet(edges[j], edges[k])));
                if (now.length === 0) return true;
                last = now;
            }
            // Within the band of the boundary all the way, yet from one side of a sliver to the other (`stretchCrossesFace`).
            return stretchCrossesFace(loops, at, Math.max(...last.map((k) => reach[k])));
        });
        dropped += list.length - kept.length;
        if (kept.length !== list.length) onFace.set(face, kept);
    }
    return dropped;
}
