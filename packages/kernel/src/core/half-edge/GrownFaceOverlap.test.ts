/**
 * `fuseGrownPrismExactly` on a curved wall: the round end of a D-shaped
 * block standing on a plate, grown outward square to its rulings. The
 * volume the wall sweeps has its floor on the plate's top, facing it (what
 * the grow fallback's `extrudeFace` left lying there, ABC 00066103); fused
 * by the exact Boolean, that floor is interior and the wall stays one
 * half-cylinder.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell, addCurvedPolygonPrismShell } from './CuboidBuilder';
import type { EdgeCurveJSON } from './EdgeCurve';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { exactBoolean } from '../bsp/ExactBoolean';
import * as drill from '../bsp/TrimmedRailDrill';
import { loadCoincidentFaces } from './CoincidentFacesCore';
import { fuseGrownPrismExactly, grownFaceLaidOnFace } from './GrownFaceOverlap';
import { addPolygonPrismShell } from './CuboidBuilder';
import { coincidentFacesImplOrNull } from './CoincidentFacesCore';
import { arcFromThreePoints } from '../math/ArcMath';
import { LINE_CURVE, edgeCurveToJSON } from './EdgeCurve';

beforeAll(async () => {
    await Promise.all([drill.loadExactCarve(), loadCoincidentFaces()]);
}, 60_000);

const R = 0.5;

/** A 4 × 4 × 2 plate with a D-shaped block on its top, 1 high: x from 1 to 2, then a half circle about (2, 2) bulging +x. */
function plateWithD(): HalfEdgeMesh {
    const plate = new HalfEdgeMesh();
    addCuboidShell(plate, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
    const d = new HalfEdgeMesh();
    const arc: EdgeCurveJSON = { type: 'arc', center: [2, 2, 2], normal: [0, 0, 1], radius: R, startAngle: -Math.PI / 2, sweepAngle: Math.PI, refAxis: [1, 0, 0] };
    addCurvedPolygonPrismShell(d, [new Vector3(2, 2 - R, 2), new Vector3(2, 2 + R, 2), new Vector3(1, 2 + R, 2), new Vector3(1, 2 - R, 2)], [arc, { type: 'line' }, { type: 'line' }, { type: 'line' }], 1);
    const r = exactBoolean(plate, d, 'union');
    if (r.kind !== 'exact') throw new Error(`union: ${r.stage} ${r.reason}`);
    return r.mesh;
}

describe('GrownFaceOverlap — the exact fuse of a curved wall grown outward', () => {
    it('the D\'s round end grown 0.5: fused onto the plate, the wall still one half-cylinder', () => {
        const mesh = plateWithD();
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && mesh.getFaceEdges(f, 'outer').some((h) => h.curve.type === 'arc'));
        expect(wall).toBeDefined();
        const before = computeSignedVolume(mesh);
        expect(fuseGrownPrismExactly(mesh, wall!.id, 0.5, () => drill)).toBe(true);
        expect(validateMesh(mesh, '+1', { expectClosed: true, checkFlatOverlap: true })).toEqual([]);
        // The region between the half circle and its copy moved 0.5 is its chord (2R) times 0.5, 1 high.
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(2 * R * 0.5, 9);
        const arcs = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'arc' && h.vertex.position.x > 2 + 0.5 - 1e-9);
        expect(arcs.length).toBeGreaterThan(0);
    }, 60_000);

    // ABC 00063586: a concave corner round of a pocket, grown out across
    // the pocket's floor (the fallback's `extrudeFace`). Its bottom rim
    // sweeps a face of two arcs lying flat on the floor, facing it: a
    // ruled face of curved rails, which rule 36c did not read.
    function slabWithRoundedL(): HalfEdgeMesh {
        const slab = new HalfEdgeMesh();
        addCuboidShell(slab, { min: new Vector3(0, 0, 0), max: new Vector3(10, 10, 1) });
        const l = new HalfEdgeMesh();
        const line = edgeCurveToJSON(LINE_CURVE), k = 4 * Math.SQRT1_2;
        const round = edgeCurveToJSON(arcFromThreePoints(new Vector3(8, 4, 1), new Vector3(8 - k, 8 - k, 1), new Vector3(4, 8, 1)));
        const corners = [[0, 0], [10, 0], [10, 4], [8, 4], [4, 8], [4, 10], [0, 10]].map(([x, y]) => new Vector3(x, y, 1));
        addCurvedPolygonPrismShell(l, corners, [line, line, line, round, line, line, line], 1);
        const r = exactBoolean(slab, l, 'union');
        if (r.kind !== 'exact') throw new Error(`union: ${r.stage} ${r.reason}`);
        return r.mesh;
    }

    it('a concave round grown across its floor: the grow lays a face of two arcs on the floor, and it is read', () => {
        const mesh = slabWithRoundedL();
        const round = [...mesh.faces.values()].find((f) => f.surface.kind === 'ruled' && mesh.getFaceEdges(f, 'outer').some((h) => h.curve.type === 'arc'))!;
        const before = new Set(mesh.faces.keys());
        mesh.extrudeFace(round, 5);
        const laid = coincidentFacesImplOrNull()!.checkCoincidentFaces(mesh, { flatOverlap: true });
        expect(laid).toHaveLength(1);
        expect(laid[0]).toMatch(/overlap in one plane in one shell, facing each other/);
        expect(grownFaceLaidOnFace(mesh, before)).toBe(laid[0]);
    }, 60_000);

    /** An L in section (x, z), 10 deep in y: a floor at z = 1 for x < 10, and a wall up to z = 5 whose face leans from x = 10 at the floor to `10 + lean`; its floor grown by 3. */
    const grownBesideLean = (lean: number) => {
        const mesh = new HalfEdgeMesh();
        const section = [[0, 0], [12, 0], [12, 5], [10 + lean, 5], [10, 1], [0, 1]].map(([x, z]) => new Vector3(x, 0, z));
        addPolygonPrismShell(mesh, section, -10);
        const floor = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f, 'outer').every((v) => v.position.z === 1))!;
        const before = new Set(mesh.faces.keys());
        mesh.extrudeFace(floor, 3);
        return { mesh, before };
    };

    it('a wall grown a hair inside a wall leaning off it: the fold between them is read as the same collision (Thingi 1120770)', () => {
        // The grown wall at x = 10 stands 7.5e-7 off the leaning one at its
        // top, within the model's linear tolerance (1.6e-5): not in one
        // plane for 36c's float band, a fold for rule 20.
        const { mesh, before } = grownBesideLean(1e-6);
        expect(coincidentFacesImplOrNull()!.checkCoincidentFaces(mesh, { flatOverlap: true })).toEqual([]);
        expect(grownFaceLaidOnFace(mesh, before)).toMatch(/coplanar across half-edge .* wound in opposite directions/);
    }, 60_000);

    it('a wall grown beside a wall leaning 0.07° off it leaves a thin slot, not a fold', () => {
        // 0.00375 apart at the top: a real wedge of air, thinner than rule
        // 20's angle but far wider than the linear tolerance.
        const { mesh, before } = grownBesideLean(0.005);
        expect(grownFaceLaidOnFace(mesh, before)).toBeNull();
    }, 60_000);
});
