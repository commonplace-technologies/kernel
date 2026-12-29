/**
 * Validator rule 20, coplanar fold (moved out of `MeshValidator.ts` so the
 * push's grow fallback asks it about the faces it made, as it asks rule
 * 36c, `GrownFaceOverlap`): two faces across an edge, each flat, wound
 * opposite ways within the planarity band read as an angle. The rule's
 * own account is at its call in `validateMesh`.
 * @internal
 */
import { Vector3 } from '../math/linear';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { newellNormal } from './ShortCurvedLoop';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { pointOnArc } from '../math/ArcMath';
import { getPlanarityRel } from './useExactTopology';
import { mayBeFlat, openPaperSheetFaces, wholeMeshOf } from './ValidatorRuleScope';
import { LINEAR_REL, scaleFor, planarityBand } from '../math/ScaleRelativeTolerance';
import { ZERO_AREA_REL } from './DegeneracyRules';
import { edgeTolerance, vertexTolerance } from './TouchBand';
import * as libm from '../math/fdlibm';

/**
 * Rule 20's reports, and the face pairs they name. `skip`: faces another
 * rule has reported (rule 2), not read. `edges`: only the folds across
 * these half-edges (default every half-edge of the mesh).
 * @internal
 */
export function checkCoplanarFold(
    mesh: HalfEdgeMesh, skip: ReadonlySet<string> = new Set(), edges?: Iterable<HalfEdge>,
): { errors: string[]; pairs: [Face, Face][] } {
    const errors: string[] = [];
    const pairs: [Face, Face][] = [];
    const unitNormals = new Map<Face, Vector3 | null>();
    const samples = new Map<Face, Vector3[]>();
    const curved = new Set<Face>();
    const maxSteps = mesh.halfEdges.size + 1;
    const planarUnitNormal = (face: Face): Vector3 | null => {
        if (unitNormals.has(face)) return unitNormals.get(face)!;
        let result: Vector3 | null = null;
        const start = face.outerLoop;
        if (start && !skip.has(face.id) && mayBeFlat(face)) {
            const pts: Vector3[] = [];
            // The loop's vector area, read on its arcs exactly: the chord
            // polygon (an arc contributes its end, not its samples) plus
            // each arc's cap. A sliver between a polyline
            // and an arc it runs just inside reads the wrong way round on
            // a few samples per arc.
            const chordPts: Vector3[] = [];
            const caps = new Vector3();
            let h: HalfEdge | null = start;
            let steps = 0;
            let clean = true;
            do {
                if (!h || !h.next || ++steps > maxSteps) { clean = false; break; }
                // A tolerant edge or vertex (ADR-126) places the face
                // only to within its tolerance: two such faces may lie
                // on each other legitimately (a lens of two tolerant
                // edges, swept), so the side it faces is not read.
                if (edgeTolerance(h) > 0 || vertexTolerance(h.vertex) > 0) { clean = false; break; }
                if (h.curve.type !== 'line') {
                    curved.add(face);
                    // An edge that cannot be sampled (a trim whose host
                    // does not resolve) is rule 15's to report.
                    let smp: Vector3[];
                    try { smp = sampleHalfEdgeUniform(h, 5, mesh); } catch { clean = false; break; }
                    for (let i = 1; i < smp.length; i++) pts.push(smp[i]);
                    if (!addArcCap(h, caps)) for (let i = 1; i < smp.length - 1; i++) chordPts.push(smp[i]);
                } else {
                    pts.push(h.vertex.position);
                }
                chordPts.push(h.vertex.position);
                h = h.next;
            } while (h !== start);
            // A closed band (its seam in the loop both ways) is not flat, however short its rulings: the wall of a hole
            // through a plate thinner than the planarity band reads as flat, its normal along the axis (ABC-0007 00076501).
            if (clean && face.surface.kind !== 'planar' && loopHasSeam(start)) clean = false;
            if (clean && pts.length >= 3) {
                const n = newellNormal(chordPts).add(caps);
                const len = n.length();
                const extent = scaleFor(pts);
                const band = planarityBand(extent, getPlanarityRel());
                // A face with no area (rule 34's, by its own measure) has
                // no side to fold: its normal is rounding noise, which
                // reads antiparallel to a neighbor as often as not (a
                // collinear sliver of the BSP Boolean's reference
                // assembly, which allows them, Thingi 100732).
                if (len > ZERO_AREA_REL * extent * extent && Number.isFinite(len)) {
                    n.divideScalar(len);
                    const p0 = pts[0];
                    let planar = true;
                    for (const q of pts) {
                        const d = (q.x - p0.x) * n.x + (q.y - p0.y) * n.y + (q.z - p0.z) * n.z;
                        if (Math.abs(d) > band) { planar = false; break; }
                    }
                    if (planar) { result = n; samples.set(face, pts); }
                }
            }
        }
        unitNormals.set(face, result);
        return result;
    };
    // The planarity band read as a bend: `rel` radians, so the dot is
    // bounded by its cosine (`-1 + rel` reported dihedrals under ~8.1°
    // as folds, found by a fuzz run; this, under ~0.57°).
    const ANTIPARALLEL = -libm.cos(getPlanarityRel());
    // A fold, not a wedge: the angle alone does not tell a face folded on
    // its neighbor from a real wedge thinner than the band (a push through
    // a thin slab of an STL leaves 0.1° wedges whose faces stand 0.017
    // apart, Thingi 87863). A pair is a fold only where one face also lies
    // within the linear tolerance (`LINEAR_REL` of the model's size) of the
    // other's plane, as rule 36c holds an overlap to its plane: a face
    // folded flat lies on its neighbor at any size, a wedge does not.
    // The model's size and its paper sheets are read off the whole mesh
    // when `mesh` is a scoped view (`wholeMeshOf`).
    let linear: number | null = null;
    const linearTol = (): number => (linear ??= LINEAR_REL * scaleFor([...wholeMeshOf(mesh).vertices.values()].map((v) => v.position)));
    const offPlane = (pts: readonly Vector3[], on: readonly Vector3[], n: Vector3): number => {
        const d = n.dot(on[0]);
        let far = 0;
        for (const q of pts) far = Math.max(far, Math.abs(n.dot(q) - d));
        return far;
    };
    const lies = (fa: Face, na: Vector3, fb: Face, nb: Vector3): boolean => {
        const pa = samples.get(fa)!, pb = samples.get(fb)!;
        // (A shallow arc's swept wall leaves its own plane by more than that:
        // the flat wall on the arc's chord has the same four corners, and
        // the two are a thin tube, not a fold.)
        const flat = (f: Face, pts: readonly Vector3[], n: Vector3): boolean => !curved.has(f) || offPlane(pts, pts, n) <= linearTol();
        return (flat(fa, pa, na) && offPlane(pb, pa, na) <= linearTol()) || (flat(fb, pb, nb) && offPlane(pa, pb, nb) <= linearTol());
    };
    // A crease of an open paper sheet folded shut (±180°) is a state
    // Fold commits (ADR-123 ruling 13): rule 36 passes its stacks, and
    // so does this rule. A sheet closed on itself is still read.
    let paperFaces: Set<Face> | null = null;
    const paper = (face: Face): boolean => (paperFaces ??= openPaperSheetFaces(wholeMeshOf(mesh))).has(face);
    const reported = new Set<string>();
    for (const h of edges ?? mesh.halfEdges.values()) {
        const id = h.id;
        const fa = h.face;
        const fb = h.twin?.face ?? null;
        if (!fa || !fb || fa === fb) continue;
        const key = fa.id < fb.id ? `${fa.id}|${fb.id}` : `${fb.id}|${fa.id}`;
        if (reported.has(key)) continue;
        const na = planarUnitNormal(fa);
        const nb = planarUnitNormal(fb);
        if (!na || !nb) continue;
        if (na.dot(nb) < ANTIPARALLEL) {
            if (paper(fa) && paper(fb)) continue;
            if (!lies(fa, na, fb, nb)) continue;
            reported.add(key);
            errors.push(
                `Faces ${fa.id} and ${fb.id}: coplanar across half-edge ${id} but wound ` +
                    `in opposite directions (a zero-dihedral fold — one face covers the ` +
                    `other's side, e.g. the unbounded exterior of an open sheet; ` +
                    `${(libm.acos(Math.max(-1, Math.min(1, -na.dot(nb)))) * 180 / Math.PI).toPrecision(2)}° from flat)`,
            );
        }
    }
    return { errors, pairs };
}

/**
 * Add twice the vector area between the arc half-edge `h`'s chord and its
 * arc, `r²(θ − sin θ)` along the side the half walks it, to `out`; `false`
 * (nothing added) for any other curve, and for a whole circle (no chord:
 * its samples stand for it).
 */
function addArcCap(h: HalfEdge, out: Vector3): boolean {
    const c = h.curve;
    if (c.type !== 'arc' || !h.twin || h.twin.vertex === h.vertex) return false;
    const from = h.twin.vertex.position;
    const forward = pointOnArc(c, 0).distanceToSquared(from) <= pointOnArc(c, 1).distanceToSquared(from);
    const theta = Math.abs(c.sweepAngle);
    const twice = c.radius * c.radius * (theta - libm.sin(theta));
    const sign = Math.sign(c.sweepAngle) * (forward ? 1 : -1);
    out.addScaledVector(c.normal, (sign * twice) / c.normal.length());
    return true;
}

/** Whether a face loop runs along one of its edges both ways (a closed band's seam). */
function loopHasSeam(start: HalfEdge): boolean {
    const seen = new Set<HalfEdge>();
    let h: HalfEdge | null = start;
    do { seen.add(h!); h = h!.next; } while (h && h !== start && !seen.has(h));
    for (const x of seen) if (x.twin && seen.has(x.twin)) return true;
    return false;
}
