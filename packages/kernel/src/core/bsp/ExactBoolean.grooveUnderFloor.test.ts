/**
 * The exact Boolean of a block with a round hole, cut by a box whose floor
 * crosses the hole below its axis (DeepCAD 0060-00605266: the push of the
 * top face down past a 5 mm hole).
 *
 * What is left of the hole is a groove under the floor: a strip of the
 * hole's band whose four corners all lie on the floor's plane. Healing the
 * seams merged coplanar faces by their corners alone, so the groove was
 * merged into the floor on either side of it, and the floor took the
 * band's surface: "trimmed-rail boundary vertex … off the face's surface",
 * and the push refused `offset.carve-not-exact`.
 *
 * The same groove, made directly: a block minus a rod (radius `r`) lying
 * along `x` past both its ends, its axis `d·r` above the block's top. What
 * the rod cuts is a strip of its band whose four corners lie on the top,
 * between the top's two halves. At three sizes. Removed volume: the
 * disc's segment below the top, `r²(acos d − d√(1 − d²))`, times the
 * block's length.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, 120_000);

const T = 120_000;

function exact(a: HalfEdgeMesh, b: HalfEdgeMesh): { mesh: HalfEdgeMesh; volume: number } {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
    if (res.kind !== 'exact') throw new Error(`${a.faces.size} faces: refused at ${res.stage}: ${res.reason} — ${res.message}`);
    return { mesh: res.mesh, volume: res.volume };
}

describe('exact Boolean: a rod sunk part way into a block leaves a groove between two floors', () => {
    for (const r of [1, 5e-3, 25]) {
        for (const d of [0.77, 0.3]) {
            it(`r = ${r}, axis ${d}·r above the top`, () => {
                // A pentagon prism, 3r deep under z = 0: the top's half
                // beyond the groove keeps five corners, so it is `planar`
                // (a flat quad comes tagged `ruled`, which no merge takes),
                // as 0060's floor is.
                const block = new HalfEdgeMesh();
                const footprint = [[-2, -2], [2, -2], [2, 2], [0, 3], [-2, 2]].map(([x, y]) => new Vector3(x * r, y * r, -3 * r));
                addPolygonPrismShell(block, footprint, 3 * r);
                // Along x, past both ends of the block.
                const { mesh: rod } = buildMonogonSolid({ center: new Vector3(-3 * r, 0, d * r), axis: new Vector3(1, 0, 0), radius: r, height: 6 * r });
                const before = computeSignedVolume(block);
                const { mesh, volume } = exact(block, rod);
                expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);

                // The groove is the band's, its four corners on the top's
                // plane, and the top stays two flat faces either side of it.
                const curved = [...mesh.faces.values()].filter((f) => f.surface.kind !== 'planar' && f.surface.kind !== 'ruled');
                expect(curved.length).toBe(1);
                for (const v of mesh.getFaceVertices(curved[0])) expect(v.position.z / r).toBeCloseTo(0, 9);
                const top = [...mesh.faces.values()].filter((f) => f !== curved[0] && mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) <= 1e-9 * r));
                expect(top.length).toBe(2);

                // The disc's segment below the top, the length of the block.
                const segment = r * r * (Math.acos(d) - d * Math.sqrt(1 - d * d));
                // Measured on the band's tessellation: compared as a fraction.
                expect(Math.abs((before - volume) / (segment * 4 * r) - 1)).toBeLessThan(1e-2);
            }, T);
        }
    }
});
