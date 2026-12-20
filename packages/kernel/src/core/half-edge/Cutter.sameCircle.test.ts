/**
 * `findEdgeContaining`'s `preferredCurve` pass.
 *
 * Three things are proved here, in order:
 *
 *  1. **The identity repair is vacuous.** `splitEdge` hands the two halves
 *     of a split arc freshly-constructed sub-arc objects
 *     (`splitArcAtParameter`), so after a split NO half-edge holds the
 *     pre-split curve by object identity. A `he.curve === preferredCurve`
 *     pass can therefore never match on the geometry it exists to serve.
 *
 *  2. **The same-underlying-circle predicate is what identity was reaching
 *     for.** The two halves are different objects but agree structurally
 *     (center / radius / axis), differing only in sweep interval — which is
 *     exactly what a split produces.
 *
 *  3. **Acceptance.** A cutter producing two hits on one arc
 *     resolves the *second* hit — the one whose original `hit.edge` no
 *     longer contains it — back onto the same circle, not onto an unrelated
 *     edge that merely happens to pass through the point.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { isArc } from './EdgeCurve';
import type { ArcCurve } from './EdgeCurve';
import { arcsShareCircle } from '../math/ArcMath';
import { splitEdgesByCutter } from './MeshEdgeSplit';

/**
 * The fixture.
 *
 * A straight edge spanning `y = 0.5` from x=-2 to x=+2 is authored FIRST,
 * then a unit circle at the origin. The cutter runs along that same straight
 * edge (the documented `excludeEdgeIds` contract — "the cutter's own edge if
 * it has already been added to the mesh"), so the straight edge yields no
 * hits of its own but still contains BOTH circle hit points in its interior.
 *
 * Cutter direction is +x → -x so the FIRST hit is the one at +√0.75 (arc
 * angle 30°) and the SECOND is at -√0.75 (150°). After the first split the
 * surviving `hit.edge` spans 0°→30° and no longer contains the second point,
 * which is precisely the branch that consults `findEdgeContaining`.
 *
 * Authoring the straight edge before the circle makes the scan order
 * deterministic: `findEdgeContaining` walks `halfEdges` in insertion order,
 * so the straight edge is always reached before either post-split arc half.
 */
function buildRailAndCircleFixture() {
    const mesh = new HalfEdgeMesh();

    const railA = mesh.addVertex(new Vector3(-2, 0.5, 0));
    const railB = mesh.addVertex(new Vector3(2, 0.5, 0));
    const rail = mesh.makeFaceEdge(railA, railB);

    const circle = mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));

    const excludeEdgeIds = new Set<string>([rail.id]);
    if (rail.twin) excludeEdgeIds.add(rail.twin.id);

    return { mesh, rail, circle, excludeEdgeIds };
}

/** Count live half-edges whose curve is an arc / a straight line. */
function curveCensus(mesh: HalfEdgeMesh) {
    let arcs = 0;
    let lines = 0;
    for (const he of mesh.halfEdges.values()) {
        if (isArc(he.curve)) arcs++;
        else if (he.curve.type === 'line') lines++;
    }
    return { arcs, lines };
}

describe('the identity repair is vacuous', () => {
    it('no half-edge holds the pre-split arc object after splitEdge', () => {
        const mesh = new HalfEdgeMesh();
        const { edge } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            1,
            new Vector3(0, 0, 1),
        );

        const preSplitCurve = edge.curve;
        expect(isArc(preSplitCurve)).toBe(true);

        // Split the monogon at 90° (the +y point of the unit circle).
        mesh.splitEdge(edge, new Vector3(0, 1, 0));

        const holders = [...mesh.halfEdges.values()].filter(
            he => he.curve === preSplitCurve,
        );

        // THE VACUITY: zero holders. A `he.curve === preferredCurve` pass in
        // `findEdgeContaining` can never match after a split, so adding the
        // "missing" reference test would change nothing observable while
        // costing an extra sweep over every half-edge.
        expect(holders.length).toBe(0);

        // …and yet all four post-split half-edges are on the original circle.
        const arcHalves = [...mesh.halfEdges.values()].filter(he => isArc(he.curve));
        expect(arcHalves.length).toBe(4);
        for (const he of arcHalves) {
            expect(arcsShareCircle(he.curve as ArcCurve, preSplitCurve as ArcCurve)).toBe(
                true,
            );
        }
    });

    it('the two post-split halves share a circle but not a sweep interval', () => {
        const mesh = new HalfEdgeMesh();
        const { edge } = mesh.makeCircleEdge(
            new Vector3(0, 0, 0),
            1,
            new Vector3(0, 0, 1),
        );
        mesh.splitEdge(edge, new Vector3(0, 1, 0));

        const sweeps = new Set<number>();
        const arcs: ArcCurve[] = [];
        for (const he of mesh.halfEdges.values()) {
            if (isArc(he.curve)) {
                sweeps.add(he.curve.sweepAngle);
                arcs.push(he.curve);
            }
        }
        // Two distinct sweeps (¼ and ¾ turn) …
        expect(sweeps.size).toBe(2);
        // … but every pair agrees on the underlying circle.
        for (const a of arcs) {
            for (const b of arcs) expect(arcsShareCircle(a, b)).toBe(true);
        }
    });
});

describe('acceptance: two hits on one arc', () => {
    it('resolves the second hit onto the arc, not onto an unrelated edge through the point', () => {
        const { mesh, rail, excludeEdgeIds } = buildRailAndCircleFixture();

        const before = curveCensus(mesh);
        expect(before.arcs).toBe(2); // one monogon pair
        expect(before.lines).toBe(2); // one rail pair

        const result = splitEdgesByCutter(mesh, {
                type: 'line',
                start: new Vector3(2, 0.5, 0),
                end: new Vector3(-2, 0.5, 0),
            }, { excludeEdgeIds });

        // Two hits on the circle, both freshly materialized.
        expect(result.length).toBe(2);
        expect(result.every(r => !r.preExisting)).toBe(true);
        const x = Math.sqrt(0.75);
        expect(result[0].vertex.position.x).toBeCloseTo(x, 6);
        expect(result[1].vertex.position.x).toBeCloseTo(-x, 6);

        // THE ACCEPTANCE: both splits landed on the circle. Three arc pairs
        // (the monogon cut twice), and the rail is untouched — one pair, still
        // spanning its original endpoints.
        const after = curveCensus(mesh);
        expect(after.arcs).toBe(6);
        expect(after.lines).toBe(2);

        expect(rail.vertex.position.x).toBeCloseTo(2, 12);
        expect(rail.twin!.vertex.position.x).toBeCloseTo(-2, 12);

        // Each returned vertex is incident to at least one arc half-edge.
        for (const r of result) {
            const incidentArc = [...mesh.halfEdges.values()].some(
                he => he.vertex.id === r.vertex.id && isArc(he.curve),
            );
            expect(incidentArc).toBe(true);
        }
    });

    it('leaves the plain two-hits-on-a-circle case (no competing edge) unchanged', () => {
        const mesh = new HalfEdgeMesh();
        mesh.makeCircleEdge(new Vector3(0, 0, 0), 1, new Vector3(0, 0, 1));

        const result = splitEdgesByCutter(mesh, {
            type: 'line',
            start: new Vector3(2, 0.5, 0),
            end: new Vector3(-2, 0.5, 0),
        });

        expect(result.length).toBe(2);
        expect(curveCensus(mesh).arcs).toBe(6);
    });
});
