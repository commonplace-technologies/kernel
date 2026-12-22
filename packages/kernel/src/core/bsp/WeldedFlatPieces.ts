/**
 * The cut pieces of flat faces that the exact Boolean's weld left a hair
 * off their plane, read flat again (`ExactBoolean.ts`, its imprint and its
 * sew).
 *
 * The imprint lays a face lying on the other solid's face within the
 * weld onto that face's points, and the sew moves each of B's seam ends
 * onto A's vertex there, up to the weld away, with the move as the
 * vertex's tolerance (ADR-126 D8). A flat face whose corner moved is
 * still flat to that tolerance. Two descriptors read it on its corners
 * and lose that:
 *  - a quad between straight rails (ADR-003, a box's side), re-derived
 *    `ruled` through its corners (`splitFace` makes a rulable quad of a
 *    `planar` face's piece);
 *  - a `trimmed-rail` piece cut from such a quad, which carries the
 *    twisted quad's rails by value. A later cut of a flat face welded in
 *    an earlier Boolean (a push that joins two solids, one after the
 *    other) makes one: the quad is twisted by the first weld, and the
 *    second cut keeps its rails.
 * Both lose their paper certificate (a cut keeps it), a twisted quad the
 * face never was (fuzz hunt 4595b52b2b, 496a312d67).
 *
 * Two more read their corners too narrowly:
 *  - a sliver quad (a pocket's wall a hair deep, 3e-6 wide and 0.5 long)
 *    whose corner the weld moved along its length: no three of its
 *    corners span a plane the fourth lies near, though all four lie
 *    within the weld of the plane halfway between its diagonals
 *    (fuzz hunt 617caaa6cd);
 *  - a flat face with an arc or ellipse for a rail, whose end the weld
 *    moved off the arc's plane: it is not a quad between straight rails
 *    at all (fuzz hunt b0db109296).
 * Both are read on the one plane their outline lies nearest.
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { isEffectivelyPlanar } from '../half-edge/RuledSurface';
import { vertexTolerance } from '../half-edge/TouchBand';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import { newellNormal } from '../half-edge/ShortCurvedLoop';
import { cornersEffectivelyPlanar } from '../math/NonDegenerateTriple';
import { Vector3 } from '../math/linear';

/** A `ruled` quad between straight rails: the descriptor a weld can twist. */
const isLineRuled = (f: Face): boolean =>
    f.surface.kind === 'ruled' && f.surface.railA.curve.type === 'line' && f.surface.railB.curve.type === 'line';

/** An edge that lies in a plane of its own: a line, a circular or an elliptic arc. */
const inAPlane = (h: HalfEdge): boolean => h.curve.type === 'line' || h.curve.type === 'arc' || h.curve.type === 'ellipse';

/** Points read along each edge of an outline whose edges are curved, for {@link nearOnePlane}. */
const OUTLINE_SAMPLES = 9;

/**
 * Do `points`, an outline in order, all lie within `band` of one plane:
 * the plane through their centroid along their Newell normal? For the
 * four corners of a twisted quad, the Newell normal is the cross product
 * of its diagonals and the plane is the one halfway between them, from
 * which each corner stands the same distance: the least that any plane
 * leaves.
 */
function nearOnePlane(points: readonly Vector3[], band: number): boolean {
    const n = newellNormal(points);
    if (!(n.lengthSq() > 0)) return false;
    n.normalize();
    const c = new Vector3();
    for (const p of points) c.add(p);
    c.divideScalar(points.length);
    return points.every((p) => Math.abs(p.clone().sub(c).dot(n)) <= band);
}

/**
 * A `ruled` face whose rails are an arc or an ellipse and a line or
 * another such curve, every edge of its outline in a plane of its own,
 * and a corner the weld moved: its outline sampled, in order. `null`
 * for any other face.
 */
function weldedFlatCurvedOutline(cut: HalfEdgeMesh, f: Face): Vector3[] | null {
    const s = f.surface;
    if (s.kind !== 'ruled' || f.innerLoops.length > 0 || isLineRuled(f)) return null;
    if (!inAPlane(s.railA) || !inAPlane(s.railB)) return null;
    const loop = cut.getFaceHalfEdges(f, 'outer');
    if (!loop.every(inAPlane) || !loop.some((h) => vertexTolerance(h.vertex) > 0)) return null;
    // Each edge after its first point up to its last, the corner it ends on: the next edge starts there.
    return loop.flatMap((h) => (h.curve.type === 'line' ? [h.vertex.position.clone()] : [...sampleHalfEdgeUniform(h, OUTLINE_SAMPLES, cut).slice(1, -1), h.vertex.position.clone()]));
}

/**
 * The ids of the faces of `meshes` that are not flat (neither `planar`
 * nor a flat quad between straight rails): a piece the cut leaves under
 * one of these ids keeps its descriptor.
 * @internal
 */
export function notFlatFaceIds(meshes: readonly HalfEdgeMesh[]): Set<string> {
    const out = new Set<string>();
    for (const m of meshes) for (const f of m.faces.values()) if (f.surface.kind !== 'planar' && !isEffectivelyPlanar(m, f)) out.add(f.id);
    return out;
}

/**
 * The ids of the faces of `meshes` that are flat (`planar`, or a flat
 * quad between straight rails): the faces whose cut pieces
 * {@link flattenWeldedQuads} may read flat again when they carry a rail
 * pair by value.
 * @internal
 */
export function flatFaceIds(meshes: readonly HalfEdgeMesh[]): Set<string> {
    const out = new Set<string>();
    for (const m of meshes) for (const f of m.faces.values()) if (f.surface.kind === 'planar' || isEffectivelyPlanar(m, f)) out.add(f.id);
    return out;
}

/**
 * The face an operand had that `f` is a piece of: its own id, or the one `pieceOf` lists.
 * @internal
 */
export interface WeldedPieceLineage {
    /** The operands' faces that were flat before the cut, by id ({@link flatFaceIds}). */
    readonly flat: ReadonlySet<string>;
    /** Each cut piece with an id of its own, with the id of the operand's face it was cut from. */
    readonly pieceOf: (id: string) => string | undefined;
}

/**
 * The cut pieces of flat faces that the imprint or the sew left a hair
 * off their plane, made `planar` (see the module). A quad between
 * straight rails whose id is in `notFlat` (read before the cut: an imprint
 * that consumes its operands cuts them in place, so the operand then holds
 * the twisted piece itself) keeps its descriptor. A `trimmed-rail` piece
 * between straight rails is read only when `lineage` names it a piece of a
 * face that was flat: its rails' ends and its own corners must then lie in
 * one plane to the weld, or to a corner's own tolerance where larger.
 * @internal
 */
export function flattenWeldedQuads(cut: HalfEdgeMesh, notFlat: ReadonlySet<string>, tol: number, lineage?: WeldedPieceLineage): void {
    for (const f of cut.faces.values()) {
        const s = f.surface;
        if (isLineRuled(f)) {
            if (notFlat.has(f.id) || isEffectivelyPlanar(cut, f)) continue;
            const corners = cut.getFaceVertices(f); // a corner with its own tolerance (ADR-126 D6) is on the plane within it
            const band = corners.reduce((m, v) => Math.max(m, vertexTolerance(v)), tol);
            const at = corners.map((v) => v.position);
            if (cornersEffectivelyPlanar(at, band) || nearOnePlane(at, band)) f.surface = { kind: 'planar' };
            continue;
        }
        const outline = weldedFlatCurvedOutline(cut, f);
        if (outline) {
            const band = cut.getFaceVertices(f).reduce((m, v) => Math.max(m, vertexTolerance(v)), tol);
            if (nearOnePlane(outline, band)) f.surface = { kind: 'planar' };
            continue;
        }
        if (!lineage || s.kind !== 'trimmed-rail' || s.sourceKind !== 'ruled') continue;
        const { railA, railB } = s.rails;
        if (railA.type !== 'segment' || railB.type !== 'segment') continue;
        if (!lineage.flat.has(lineage.pieceOf(f.id) ?? f.id)) continue;
        const corners = cut.getFaceVertices(f, 'all');
        const band = corners.reduce((m, v) => Math.max(m, vertexTolerance(v)), tol);
        if (cornersEffectivelyPlanar([railA.a, railA.b, railB.b, railB.a], band)
            && cornersEffectivelyPlanar([railA.a, railA.b, railB.b, railB.a, ...corners.map((v) => v.position)], band)) {
            f.surface = { kind: 'planar' };
        }
    }
}
