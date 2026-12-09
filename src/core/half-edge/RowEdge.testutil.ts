/**
 * A sheet on the normal offset of a Bézier cylinder (rows,
 * `offsetRailPair`), its two rails row edges and its two rulings lines.
 * Shared by the row-edge tests and the STEP vocabulary test.
 * @internal
 */
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { addQuadSheet } from './RadialFixtures.testutil';
import { setEdgeCurve } from './RadialRingCore';
import { cloneRailPair, offsetRailPair, railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import type { RailTrimRim } from '../math/RailPairEval';

/**
 * The sheet's offset from its base.
 * @internal
 */
export const ROW_SHEET_OFFSET = 0.3;
const D = ROW_SHEET_OFFSET;
const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: p as BezierCurve['controls'] });

/**
 * The base: a cylinder over a cubic Bézier.
 * @internal
 */
export function bezierCylinder(): RailPairValue {
    const a = [v(-2, 0, 0), v(-1, 1.5, 0), v(1, 1.5, 0), v(2, 0, 0)];
    return { railA: cubic(a), railB: cubic(a.map((p) => p.clone().add(v(0, 0, 2)))) };
}

/**
 * A sheet on the base's offset by {@link ROW_SHEET_OFFSET}: two row edges
 * and two straight rulings. Needs the developed-arc evaluator loaded.
 * @internal
 */
export function rowSheet() {
    const base = bezierCylinder();
    const lifted = offsetRailPair(base, D, 1e-9)!;
    const corners = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, w]) => railPairPoint(lifted, u, w));
    const mesh = new HalfEdgeMesh();
    const { face, vs } = addQuadSheet(mesh, corners);
    face.surface = { kind: 'trimmed-rail', rails: cloneRailPair(lifted), sourceKind: 'ruled' };
    const edgeBetween = (a: number, b: number) => [...mesh.halfEdges.values()].find((h) => h.twin?.vertex === vs[a] && h.vertex === vs[b])!;
    const rowA = { ...(lifted.railA as RailTrimRim) };
    const rowB = { ...(lifted.railB as RailTrimRim) };
    setEdgeCurve(edgeBetween(0, 1), rowA);
    setEdgeCurve(edgeBetween(3, 2), rowB);
    return { mesh, face, base, lifted, rowEdges: [edgeBetween(0, 1), edgeBetween(3, 2)] };
}

