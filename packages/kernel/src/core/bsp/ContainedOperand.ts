/**
 * A Boolean of two solids, one of which lies within the other up to the
 * other's own chord sag in the BSP engine: the answer is that operand, or
 * the other, whole, with nothing cut.
 *
 * Both engines can fail on such a pair. A solid left as flat facets by an
 * earlier Boolean (its re-fit bailed) lies along the curved walls of the
 * solid it came from, its facets a chord's sag off them: intersected with
 * that solid again, the exact engine cannot pair the facets' edges with the
 * walls' curves (`imprint:unpartnered`), and the BSP engine, which cuts the
 * walls into chords of the same sag, cannot close the soup of two surfaces
 * that cross each other back and forth within it (kernel issue tracker: a
 * cylinder intersected with a ring, then intersected with the ring again).
 * The result is not in doubt: to within the BSP's own reading of the walls,
 * the faceted solid IS the intersection.
 *
 * {@link containedOperandAnswer} is asked only after both engines have
 * failed. It finds the inner solid by classifying points
 * (`shellClassifier`, `shellBoundaryTest`, ADR-118):
 *
 *  - every vertex of the inner solid, and the centroid of every face, is
 *    inside the outer solid or within the band of its boundary;
 *  - every vertex of the outer solid's render triangles is outside the
 *    inner solid or within the band of its boundary (no wall of the outer
 *    solid runs through the inner one).
 *
 * The band is the BSP engine's own sag of the outer solid's curved walls:
 * the largest distance from the centroid of one of its BSP triangles to
 * the wall it was cut from, measured by doubling the on-test's tolerance.
 * It is held to {@link MAX_BAND_REL} of the outer solid's size, so a pair
 * that only nearly nests is never answered this way.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { rigidSpan } from './BooleanScale';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { shellBoundaryTest, shellClassifier } from '../half-edge/ExactSolidClassify';
import { emitCoreSoup } from '../half-edge/MeshGLEmit';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { tessellateMeshForBsp } from './TessellationGateway';
import { CONTAINED_OPERAND_BAND_REL } from '../math/tolerances/other';

/** The band's cap, relative to the diagonal of the outer solid's box. */
const MAX_BAND_REL = CONTAINED_OPERAND_BAND_REL;
/** Render chords of the outer solid's sampled points, relative to the render sag. */
const OUTER_SAMPLE_DEVIATION = { cap: Infinity, fraction: 0.01 } as const;

type Op = 'union' | 'intersection' | 'difference';

/**
 * The answer of `op` on `a` and `b` when one lies within the other up to
 * the band (see the module doc): for an intersection the inner solid, for
 * a union the outer one, for `a` minus `b` with `a` inside `b` nothing
 * (`'empty'`). `null` when neither lies within the other, or for `a` minus
 * `b` with `b` inside `a` (a cut the engines must make).
 * @internal
 */
export function containedOperandAnswer(a: HalfEdgeMesh, b: HalfEdgeMesh, op: Op): HalfEdgeMesh | 'empty' | null {
    for (const [inner, outer] of [[b, a], [a, b]] as const) {
        // `a` minus a `b` inside it is a cut, whatever the check finds: not asked (a push's carve, ABC 00064791).
        if (op === 'difference' && inner === b) continue;
        if (!liesWithin(inner, outer)) continue;
        if (op === 'intersection') return copyOf(inner);
        if (op === 'union') return copyOf(outer);
        return inner === a ? 'empty' : null;
    }
    return null;
}

const wholeCopies = new WeakSet<HalfEdgeMesh>();

/**
 * Whether `mesh` is an operand returned whole by `containedOperandAnswer`:
 * it is that operand, so it holds to the operands by construction, and a
 * fidelity check would only re-read the operand's own faceting.
 * @internal
 */
export function isWholeOperandAnswer(mesh: HalfEdgeMesh): boolean {
    return wholeCopies.has(mesh);
}

function copyOf(mesh: HalfEdgeMesh): HalfEdgeMesh {
    const out = new HalfEdgeMesh();
    out.fromJSON(mesh.toJSON());
    wholeCopies.add(out);
    return out;
}

/** Does `inner` lie within `outer`, up to the BSP's sag of `outer`'s walls? */
function liesWithin(inner: HalfEdgeMesh, outer: HalfEdgeMesh): boolean {
    const cap = MAX_BAND_REL * rigidSpan([outer]);
    if (!(cap > 0)) return false;
    // Cheap first: the inner solid's corners in or on the outer one at the cap.
    const inOuter = shellClassifier(outer);
    const corners = [...inner.vertices.values()].map((v) => v.position);
    const outside = (pts: readonly Vector3[]) => pts.filter((p) => {
        const c = inOuter(p);
        return c.kind !== 'classified' || c.side === 'out';
    });
    const offCorners = outside(corners);
    if (offCorners.length > 0 && !allOn(outer, offCorners, cap)) return false;
    // Then the volumes, which a freeform part can take a minute to measure (ABC 00069097).
    if (!(computeSignedVolume(inner) > 0) || !(computeSignedVolume(outer) > 0)) return false;
    const band = bspSag(outer, cap);
    if (band === null) return false;
    const reach = 2 * band; // the sag is read to within a factor of two
    if (offCorners.length > 0 && !allOn(outer, offCorners, reach)) return false;
    const centroids: Vector3[] = [];
    for (const f of inner.faces.values()) {
        const vs = inner.getFaceVertices(f);
        if (vs.length === 0) continue;
        const c = new Vector3();
        for (const v of vs) c.add(v.position);
        centroids.push(c.multiplyScalar(1 / vs.length));
    }
    const offCentroids = outside(centroids);
    if (offCentroids.length > 0 && !allOn(outer, offCentroids, reach)) return false;
    // No wall of the outer solid runs through the inner one.
    const inInner = shellClassifier(inner);
    const soup = emitCoreSoup(outer, OUTER_SAMPLE_DEVIATION);
    // Its triangles' centroids as well as their corners: a wall whose every edge lies on the inner solid's boundary
    // can still cross its inside (the underside of a head over a groove, a prism pushed across the groove and into
    // the head: ABC 00068511), and only a point inside the wall says so.
    const at = (k: number) => new Vector3(soup.positions[3 * k], soup.positions[3 * k + 1], soup.positions[3 * k + 2]);
    const samples: Vector3[] = [];
    for (let k = 0; 3 * k < soup.positions.length; k++) samples.push(at(k));
    for (let t = 0; t + 2 < soup.tris.length; t += 3) {
        samples.push(at(soup.tris[t]).add(at(soup.tris[t + 1])).add(at(soup.tris[t + 2])).multiplyScalar(1 / 3));
    }
    const inside: Vector3[] = [];
    for (const p of samples) {
        const c = inInner(p);
        if (c.kind !== 'classified') return false;
        if (c.side === 'in') inside.push(p);
    }
    return inside.length === 0 || allOn(inner, inside, reach);
}

/** Are all `pts` within `tol` of `mesh`'s boundary? */
function allOn(mesh: HalfEdgeMesh, pts: readonly Vector3[], tol: number): boolean {
    const test = shellBoundaryTest(mesh, { tol });
    return typeof test !== 'string' && pts.every((p) => test.on(p));
}

/**
 * The BSP engine's sag of `mesh`'s curved walls: the largest distance from
 * the centroid of one of its BSP triangles on a curved face to the face's
 * surface, read as the smallest of a doubling series of on-test tolerances
 * that holds it. `0` when no face is curved; `null` when it passes `cap`.
 */
function bspSag(mesh: HalfEdgeMesh, cap: number): number | null {
    let left: Vector3[] = [];
    for (const poly of tessellateMeshForBsp(mesh, 'A')) {
        if (!poly.sourceFace || poly.sourceFace.sourceKind === 'planar') continue;
        const c = new Vector3();
        for (const v of poly.vertices) c.add(v);
        left.push(c.multiplyScalar(1 / poly.vertices.length));
    }
    if (left.length === 0) return 0;
    const first = shellBoundaryTest(mesh);
    if (typeof first === 'string') return null;
    // A point's feet on the walls do not change with the tolerance: projected once, read at each.
    const feet = new Map(left.map((p) => [p, new Map<object, unknown>()]));
    let tol = first.tol;
    for (; tol <= cap; tol *= 2) {
        const test = tol === first.tol ? first : shellBoundaryTest(mesh, { tol });
        if (typeof test === 'string') return null;
        left = left.filter((p) => !test.on(p, 0, feet.get(p)));
        if (left.length === 0) return tol;
    }
    return null;
}
