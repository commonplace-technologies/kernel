/**
 * A fan sorted clockwise at a reflex corner.
 *
 * Both defects are one mechanism. The fan sorts (`legacyTangentPlane-
 * SortAndRelink`, `computeTangentBasis`) took the tangent plane's normal
 * from per-corner crosses `(v → e.vertex) × (e.vertex → e.next.vertex)`.
 * That cross is the face normal only at a CONVEX corner. Where a circle
 * bites into a rectangle's edge, the crossing vertex is convex for the
 * lens and reflex for the remainder: the two crosses cancel exactly, the
 * sort falls back to "any two non-collinear outgoing edges", and that
 * pair's sign follows the fan array's order, which follows uuid-keyed
 * history (`splitEdgesByCutter`'s `edge.id > edge.twin.id` canonical
 * pick). A reversed normal sorts the fan clockwise, and the CCW relink
 * then fuses the faces pairwise:
 *   - The lens fuses with the sheet's unbounded exterior and the
 *     remainder with the outside bulge — two faces covering both sides of
 *     every edge, χ = 0, validator-clean before rule 20; 50/50 per run.
 *   - The same reversal while the second arc lands, where the
 *     slit pass then relabels half a loop — "in loop has face=B instead
 *     of A", deterministically.
 * The fix orients the normal by the incident faces' whole-loop Newell
 * normals (`orientFanNormalByIncidentLoops`).
 *
 * Every case runs in the XY plane AND in a rotated, off-origin frame, and
 * repeats so a uuid-dependent coin flip cannot pass by luck.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { newellNormal, densifyLoop } from './ShortCurvedLoop';
import { arcFromThreePoints } from '../math/ArcMath';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

type Frame = { name: string; m: Matrix4 };

const FRAMES: Frame[] = [
    { name: 'XY plane', m: new Matrix4() },
    {
        name: 'rotated, off-origin plane',
        m: new Matrix4().compose(
            new Vector3(-21.3, 8.9, 4.4),
            new Quaternion().setFromAxisAngle(new Vector3(-0.6, 0.2, 0.77).normalize(), 2.05),
            new Vector3(1, 1, 1),
        ),
    },
];

const P = (f: Frame, x: number, y: number): Vector3 => new Vector3(x, y, 0).applyMatrix4(f.m);

/** Rectangle [-2,1]×[-1,1] + a three-arc r = 0.5 circle, in the circle tool's frame. */
function circleAcrossQuadEdge(f: Frame, cx: number, cy: number, phase: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const rect = [[-2, -1], [1, -1], [1, 1], [-2, 1]].map(([x, y]) => mesh.addVertex(P(f, x, y)));
    for (let i = 0; i < 4; i++) sketchDrawSegment(mesh, rect[i], rect[(i + 1) % 4]);
    const at = (deg: number) => {
        const t = ((deg + phase) * Math.PI) / 180;
        return P(f, cx + 0.5 * Math.cos(t), cy + 0.5 * Math.sin(t));
    };
    const starts = [-90, 30, 150];
    const vs = starts.map((d) => mesh.addVertex(at(d)));
    for (let k = 0; k < 3; k++) {
        const arc = arcFromThreePoints(at(starts[k]), at(starts[k] + 60), at(starts[k] + 120));
        if (!arc) throw new Error('degenerate arc fixture');
        mesh.makeArcEdgeWithCrossings(vs[k], vs[(k + 1) % 3], arc, true);
    }
    return mesh;
}

/**
 * The correct result: remainder + lens + outside bulge, one connected
 * disc-like sheet (χ = 1: the unbounded exterior carries no face), every
 * face wound the same way as the sheet, and the three areas summing to
 * the rectangle plus the bulge.
 */
function expectThreeHonestRegions(mesh: HalfEdgeMesh, f: Frame): void {
    // Rule 20 (coplanar fold) is what sees the pairwise-fused result.
    expect(validateMesh(mesh, undefined, { checkCoplanarFold: true })).toEqual([]);
    expect(mesh.faces.size).toBe(3);
    const { V, E, F, H, C } = computeEulerPoincareCounts(mesh);
    expect(C).toBe(1);
    expect(V - E + F - H).toBe(1);

    const sheetNormal = new Vector3(0, 0, 1).transformDirection(f.m);
    const areas: number[] = [];
    for (const face of mesh.faces.values()) {
        const loop = mesh.getFaceHalfEdges(face, 'outer') as HalfEdge[];
        const n = newellNormal(densifyLoop(loop, 1e-4));
        // Every face faces the same way: none covers another's side.
        expect(n.clone().normalize().dot(sheetNormal)).toBeGreaterThan(1 - 1e-6);
        areas.push(n.length() / 2);
    }
    // Rectangle (6) + the part of the disc outside it: total = 6 + outside.
    // The lens and the bulge together are the disc, π·0.25.
    const total = areas.reduce((a, b) => a + b, 0);
    const largest = Math.max(...areas);
    const others = total - largest;
    expect(others).toBeCloseTo(Math.PI * 0.25, 3);
}

const RIGHT: [number, number] = [0.8, 0];
const BOTTOM: [number, number] = [-0.5, -0.8];

describe('fan orientation at a reflex corner', () => {
    for (const frame of FRAMES) {
        describe(frame.name, () => {
            // Right edge: 30° was 2 faces every run; 45°–105° a coin flip.
            for (const phase of [30, 45, 60, 75, 90, 105]) {
                it(`right-edge circle, phase ${phase}°: three honest regions, every run`, { repeats: 20 }, () => {
                    expectThreeHonestRegions(circleAcrossQuadEdge(frame, ...RIGHT, phase), frame);
                });
            }
            // Bottom edge 0°–45°: a coin flip.
            for (const phase of [0, 15, 30, 45]) {
                it(`bottom-edge circle, phase ${phase}°: three honest regions, every run`, { repeats: 20 }, () => {
                    expectThreeHonestRegions(circleAcrossQuadEdge(frame, ...BOTTOM, phase), frame);
                });
            }
            // Bottom edge 60°: face-ownership corruption, deterministically.
            it('bottom-edge circle, phase 60°: no face claims another face\'s loop', { repeats: 20 }, () => {
                expectThreeHonestRegions(circleAcrossQuadEdge(frame, ...BOTTOM, 60), frame);
            });
            // Controls — placements that were always correct stay correct.
            for (const [edge, c, phase] of [['right', RIGHT, 0], ['right', RIGHT, 15], ['bottom', BOTTOM, 90]] as const) {
                it(`control: ${edge}-edge circle, phase ${phase}°`, { repeats: 5 }, () => {
                    expectThreeHonestRegions(circleAcrossQuadEdge(frame, c[0], c[1], phase), frame);
                });
            }
        });
    }
});
