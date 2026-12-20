/**
 * A face's `ruled` descriptor must be re-derived (or
 * downgraded to `planar`) whenever its outer loop changes.
 *
 * The bug: `makeArcEdge`'s face-split path called `splitFace(face, v1, v2)`
 * — which classifies BOTH sub-faces from their loops' curve types — and
 * only THEN stamped the arc onto the new chord. The classification had
 * read the chord as a straight line, so a sub-face could be tagged
 * `ruled` with the arc sitting in a ruling slot ("rulings must be
 * straight"). `splitFace` now takes the curve as an argument.
 *
 * The matrix below covers every loop-changing op a drawing gesture
 * reaches on a ruled quad (ADR-003: every sketched rectangle is one):
 *   - a circle (three arcs through `makeArcEdgeWithCrossings`) crossing
 *     EACH of the quad's four edges;
 *   - an arc chord splitting a quad directly (the minimal repro of the
 *     mutation site — no crossings involved);
 *   - a line (`makeFaceEdgeWithCrossings`, the line tool op) crossing an
 *     edge;
 *   - `splitEdge` on a ruled quad's edge (the loop grows to five edges).
 * Each runs in the XY plane AND in a rotated, off-origin frame (the
 * axis-aligned fixture blind spot). There is no Bezier twin: Bezier
 * edges have no crossings path and `makeBezierEdge` refuses a chord
 * across an existing face, so the Bezier variant of this mutation site
 * is unreachable.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { hasRails } from './FaceSurface';
import { arcFromThreePoints } from '../math/ArcMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type Frame = { name: string; m: Matrix4 };

const FRAMES: Frame[] = [
    { name: 'XY plane', m: new Matrix4() },
    {
        name: 'rotated, off-origin plane',
        m: new Matrix4().compose(
            new Vector3(13.7, -4.2, 6.1),
            new Quaternion().setFromAxisAngle(new Vector3(0.3, -0.8, 0.5).normalize(), 1.137),
            new Vector3(1, 1, 1),
        ),
    },
];

/** Local 2D point → world, through the frame. */
const P = (f: Frame, x: number, y: number): Vector3 => new Vector3(x, y, 0).applyMatrix4(f.m);

/** Rectangle [-2,1]×[-1,1], drawn with the Line tool's sketch op. */
function rectangle(f: Frame) {
    const mesh = new HalfEdgeMesh();
    const corners = [[-2, -1], [1, -1], [1, 1], [-2, 1]]
        .map(([x, y]) => mesh.addVertex(P(f, x, y)));
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
    expect(mesh.faces.size).toBe(1);
    const quad = [...mesh.faces.values()][0];
    expect(quad.surface.kind).toBe('ruled');
    return { mesh, corners, quad };
}

/** Every rail-bearing face: 4-edge simple boundary, straight rulings, own rails. */
function expectHonestDescriptors(mesh: HalfEdgeMesh): void {
    for (const face of mesh.faces.values()) {
        if (!hasRails(face.surface)) continue;
        const loop = mesh.getFaceEdges(face, 'outer') as HalfEdge[];
        expect(loop).toHaveLength(4);
        expect(mesh.canBeRuledQuad(loop)).toBe(true);
        expect(face.surface.railA.face).toBe(face);
        expect(face.surface.railB.face).toBe(face);
    }
}

/**
 * Validator-clean, one connected sheet, and Euler unchanged. The open
 * sketch sheet is a disc (χ = V − E + F − H = 1, the unbounded exterior
 * carries no face); cutting across it — adding a vertex on an edge, an
 * edge splitting a face, a region bulging past the boundary — keeps it
 * a disc, so χ must come back unchanged.
 */
function expectClean(mesh: HalfEdgeMesh, chiBefore: number): void {
    // Rule 20 (coplanar fold) sees a face wound against its neighbor —
    // the coplanar-fold signature, which every other rule passes.
    expect(validateMesh(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
    expectHonestDescriptors(mesh);
    const { C } = computeEulerPoincareCounts(mesh);
    expect(C).toBe(1);
    expect(chiBefore).toBe(1);
    expect(chi(mesh)).toBe(chiBefore);
}

function chi(mesh: HalfEdgeMesh): number {
    const { V, E, F, H } = computeEulerPoincareCounts(mesh);
    return V - E + F - H;
}

/** Circle (local center / radius) as three arcs, CircleTool-style. */
function drawCircle(mesh: HalfEdgeMesh, f: Frame, cx: number, cy: number, r: number, phase: number) {
    const at = (deg: number) => {
        const t = ((deg + phase) * Math.PI) / 180;
        return P(f, cx + r * Math.cos(t), cy + r * Math.sin(t));
    };
    const starts = [-90, 30, 150];
    const vs = starts.map((d) => mesh.addVertex(at(d)));
    for (let k = 0; k < 3; k++) {
        const arc = arcFromThreePoints(at(starts[k]), at(starts[k] + 60), at(starts[k] + 120));
        if (!arc) throw new Error('degenerate arc fixture');
        mesh.makeArcEdgeWithCrossings(vs[k], vs[(k + 1) % 3], arc, true);
    }
}

function findFace(mesh: HalfEdgeMesh, pred: (types: string[]) => boolean): Face | undefined {
    return [...mesh.faces.values()].find((f) =>
        pred(mesh.getFaceHalfEdges(f, 'outer').map((h) => h.curve.type)));
}

describe('a ruled quad\'s descriptor follows its loop', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            // Each edge of [-2,1]×[-1,1], with a center 0.2 inside it so the
            // r = 0.5 circle crosses exactly that edge, swept through the
            // circle's vertex phase so its own vertices land inside, outside
            // and astride the crossing. The right edge at phase 0 is the
            // original repro (and the circle tool frame). Right-edge 30°–105°,
            // bottom-edge 0°–45° and bottom-edge 60° are the
            // coplanar-fold placements (a fan sorted clockwise at the crossing vertex).
            const PHASES = [0, 15, 30, 45, 60, 75, 90, 105];
            const EDGES: Array<[string, number, number, number[]]> = [
                ['bottom (y = −1)', -0.5, -0.8, PHASES],
                ['right (x = 1)', 0.8, 0, PHASES],
                ['top (y = 1)', -0.5, 0.8, PHASES],
                ['left (x = −2)', -1.8, 0, PHASES],
            ];
            for (const [edge, cx, cy, phases] of EDGES) {
                for (const phase of phases) {
                    it(`a circle crossing the ${edge} edge (phase ${phase}°) is validator-clean`, { repeats: 10 }, () => {
                        const { mesh } = rectangle(frame);
                        const chi0 = chi(mesh);
                        drawCircle(mesh, frame, cx, cy, 0.5, phase);
                        expectClean(mesh, chi0);
                        // Remainder, lens inside, bulge outside.
                        expect(mesh.faces.size).toBe(3);
                    });
                }
            }

            it('an arc chord between two edge midpoints splits the quad into two honest sub-faces (the mutation site)', { repeats: 10 }, () => {
                const { mesh, corners, quad } = rectangle(frame);
                const chi0 = chi(mesh);
                const bottom = mesh.findHalfEdge(corners[0], corners[1])!;
                const top = mesh.findHalfEdge(corners[2], corners[3])!;
                const mB = mesh.splitEdge(bottom, P(frame, -0.5, -1));
                const mT = mesh.splitEdge(top, P(frame, -0.5, 1));
                expect(quad.surface.kind).toBe('planar'); // six edges now
                const arc = arcFromThreePoints(P(frame, -0.5, -1), P(frame, 0, 0), P(frame, -0.5, 1))!;
                mesh.makeArcEdgeWithCrossings(mB, mT, arc, true);

                expectClean(mesh, chi0);
                expect(mesh.faces.size).toBe(2);
                // Both halves are `line, line, line, arc` quads. A ruled tag
                // is fine, but only with the ARC as a rail — never a ruling.
                for (const face of mesh.faces.values()) {
                    const types = mesh.getFaceHalfEdges(face, 'outer').map((h) => h.curve.type).sort();
                    expect(types).toEqual(['arc', 'line', 'line', 'line']);
                    if (face.surface.kind === 'ruled') {
                        const rails = [face.surface.railA.curve.type, face.surface.railB.curve.type].sort();
                        expect(rails).toEqual(['arc', 'line']);
                    }
                }
            });

            it('a line crossing a quad edge (makeFaceEdgeWithCrossings) is validator-clean', { repeats: 10 }, () => {
                const { mesh } = rectangle(frame);
                const chi0 = chi(mesh);
                // Triangle poking through the x = 1 edge.
                const a = mesh.addVertex(P(frame, 0.2, -0.5));
                const b = mesh.addVertex(P(frame, 1.6, 0));
                const c = mesh.addVertex(P(frame, 0.2, 0.5));
                sketchDrawSegment(mesh, a, b);
                sketchDrawSegment(mesh, b, c);
                sketchDrawSegment(mesh, c, a);
                expectClean(mesh, chi0);
                expect(mesh.faces.size).toBe(3);
                expect(findFace(mesh, (t) => t.length === 3)).toBeDefined();
            });

            it('splitEdge on a ruled quad\'s edge downgrades the five-edge face to planar', () => {
                const { mesh, corners, quad } = rectangle(frame);
                const chi0 = chi(mesh);
                mesh.splitEdge(mesh.findHalfEdge(corners[1], corners[2])!, P(frame, 1, 0.25));
                expect(mesh.getFaceEdges(quad, 'outer')).toHaveLength(5);
                expect(quad.surface.kind).toBe('planar');
                expectClean(mesh, chi0);
            });
        });
    }
});
