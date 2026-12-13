/**
 * The row edge (`EdgeCurve` `trim-rim`): a rail of an offset
 * face, exact. A sheet on the normal offset of a Bézier cylinder (rows,
 * `offsetRailPair`), its two rails row edges: drawn on `S + d·N`, read
 * back from JSON, split, moved, bounded and checked (validator rule 38).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { edgeCurveFromJSON, edgeCurveToJSON } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { ROW_SHEET_OFFSET, rowSheet } from './RowEdge.testutil';
import { tessellateHalfEdge, sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';
import { checkRowEdges, rowEdgePointsAt } from './RowEdge';
import { growBoxByEdge } from './FaceBounds';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import {
    projectToRailPair, railPairNormal, railPairPoint, railPairScale, type RailPairValue,
} from '../math/RailPairSurface';
import type { RailTrimRim } from '../math/RailPairEval';
import { rewriteEdgeCurve } from './EdgeCurveCopy';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const D = ROW_SHEET_OFFSET;

/** Distance of `p` from the offset surface, relative to its scale. */
const offSurface = (base: RailPairValue, p: Vector3) => {
    const q = projectToRailPair(base, p);
    const want = railPairPoint(base, q.u, q.v).addScaledVector(railPairNormal(base, q.u, q.v), D);
    return p.distanceTo(want) / railPairScale(base);
};

describe('row edge', () => {
    it('is drawn on S + d·N, and the sheet is valid (rule 38 clean)', () => {
        const { mesh, base, rowEdges } = rowSheet();
        for (const h of rowEdges) {
            const pts = tessellateHalfEdge(h, 1e-4, mesh);
            expect(pts.length).toBeGreaterThan(8);
            for (const p of pts) expect(offSurface(base, p)).toBeLessThan(1e-8);
            // Read from either end, the same curve.
            const there = sampleHalfEdgeAtParameters(h, [0.3]);
            const back = sampleHalfEdgeAtParameters(h.twin!, [0.7]);
            expect(there[0].distanceTo(back[0])).toBeLessThan(1e-12);
        }
        expect(checkRowEdges(mesh)).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('reads back from JSON, and so does a document holding it', () => {
        const { mesh, rowEdges } = rowSheet();
        const c = rowEdges[0].curve as RailTrimRim;
        const back = edgeCurveFromJSON(JSON.parse(JSON.stringify(edgeCurveToJSON(c)))) as RailTrimRim;
        expect(back.type).toBe('trim-rim');
        const ts = [0, 0.25, 0.5, 1];
        const a = rowEdgePointsAt(c, ts)!, b = rowEdgePointsAt(back, ts)!;
        a.forEach((p, i) => expect(p.distanceTo(b[i])).toBe(0));
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect([...loaded.halfEdges.values()].filter((h) => h.curve.type === 'trim-rim').length).toBe(4);
        expect(validateMesh(loaded)).toEqual([]);
    });

    it('splits on the row: two row edges, the new vertex on S + d·N', () => {
        const { mesh, base, rowEdges } = rowSheet();
        const h = rowEdges[0];
        const mid = sampleHalfEdgeAtParameters(h, [0.4])[0];
        const m = mesh.splitEdge(h, mid);
        expect(offSurface(base, m.position)).toBeLessThan(1e-8);
        const rows = [...mesh.halfEdges.values()].filter((x) => x.curve.type === 'trim-rim');
        expect(new Set(rows.map((x) => x.curve)).size).toBe(3);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('moves with a rigid transform, and its bounds hold it', () => {
        const { mesh, base, rowEdges } = rowSheet();
        const m = new Matrix4().makeRotationAxis(v(1, 2, 3).normalize(), 0.7).setPosition(5, -3, 2);
        bakeRigidTransform(mesh, m);
        expect(validateMesh(mesh).join('\n')).toBe('');
        const p = sampleHalfEdgeAtParameters(rowEdges[0], [0.5])[0];
        const moved = base;
        // The row's middle, moved, is where the moved row puts it.
        const before = rowSheet();
        const q = sampleHalfEdgeAtParameters(before.rowEdges[0], [0.5])[0].applyMatrix4(m);
        expect(p.distanceTo(q)).toBeLessThan(1e-9 * railPairScale(moved));
        const box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
        expect(growBoxByEdge(box, rowEdges[0])).toBe(true);
        for (const t of [0.1, 0.5, 0.9]) {
            const x = sampleHalfEdgeAtParameters(rowEdges[0], [t])[0].toArray();
            for (let i = 0; i < 3; i++) {
                expect(x[i]).toBeGreaterThanOrEqual(box[i]);
                expect(x[i]).toBeLessThanOrEqual(box[i + 3]);
            }
        }
    });

    it('rule 38: a row whose ends are off its vertices is reported', () => {
        const { mesh, rowEdges } = rowSheet();
        rewriteEdgeCurve<RailTrimRim>(rowEdges[0], (c) => { c.offset = D + 0.05; });
        expect(checkRowEdges(mesh).join('\n')).toMatch(/does not end at its vertices/);
    });
});
