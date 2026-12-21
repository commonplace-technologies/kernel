/**
 * A Boolean whose result is solids that touch only along an edge returns
 * them as separate bodies that share nothing there: each its own copy of
 * the edge, on its own vertices (decided 2026-12-19, amending ADR-110; a
 * review, 2026-11-24: 52 OCCT Boolean cases and DeepCAD 0098-00981087
 * came back as one body pinched along that edge). The exact engine sews
 * the edge as two twin pairs between the same two vertices, pairing each
 * piece's face with the next piece's; `pairUsesBySide` pairs them by the
 * side each solid lies on, and the vertex split gives each its own ends.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadKernel } from '../kernelLoad';
import { meshDifference } from './MeshBoolean';

const box = (min: [number, number, number], max: [number, number, number]) => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
};

beforeAll(async () => {
    await loadKernel();
}, 120_000);

function solids(mesh: HalfEdgeMesh) {
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const mp = computeMassProperties(mesh);
    const shared = [...mesh.halfEdges.values()].filter((h) => h.radialNext).length;
    const points = new Set([...mesh.vertices.values()].map((v) => v.position.toArray().join(',')));
    return { shells: mp.shells.length, closed: mp.shells.every((s) => s.closed), volume: mp.volume ?? NaN, shared, twice: mesh.vertices.size - points.size };
}

describe('pieces of a Boolean that touch along an edge are separate bodies', () => {
    it('a box minus the cylinder inscribed in it is four pieces (OCCT boptuc_simple R1)', () => {
        const r = meshDifference(box([-1, -1, 0], [1, 1, 2]), buildMonogonSolid({ radius: 1, height: 2 }).mesh, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.engine?.used).toBe('exact');
        const s = solids(r.mesh);
        expect(s.shells).toBe(4);
        expect(s.closed).toBe(true);
        expect(s.volume).toBeCloseTo(8 - 2 * Math.PI, 9);
        // Four tangent lines, each held once by each of the two pieces on
        // it: nothing shared, and each line's two ends held twice.
        expect(s.shared).toBe(0);
        expect(s.twice).toBe(8);
    }, 120_000);

    it('an L cut through its reflex corner is two boxes touching along an edge, apart', () => {
        const l = meshDifference(box([0, 0, 0], [2, 2, 1]), box([1, 1, -1], [3, 3, 2]), { exactFirst: true });
        if (!l.ok) throw new Error(`${l.reason}: ${l.detail}`);
        const r = meshDifference(l.mesh, box([-1, -1, -1], [1, 1, 2]), { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.engine?.used).toBe('exact');
        const s = solids(r.mesh);
        expect(s.shells).toBe(2);
        expect(s.volume).toBeCloseTo(2, 9);
        expect(s.shared).toBe(0);
        expect(s.twice).toBe(2);
    }, 120_000);

    it('a box whose sides are tangent to a cylinder to 1e-13, minus the cylinder, is three pieces (OCCT boptuc_simple X8)', () => {
        // The box turned 30° about the cylinder's axis, its corners as
        // OpenCASCADE wrote them to STEP: two sides cut into the cylinder
        // by about 1e-13. The box top's section of the wall runs from 60°
        // over the seam to −90°, touching the side at 30° exactly halfway
        // between the crossing at 60° and the seam; the clip classified
        // that piece by its midpoint, outside by the 1e-13, and dropped it.
        // The tangent line on the wall then ended loose, the exact engine
        // refused, and the BSP engine's faceted result was one body.
        const b = new HalfEdgeMesh();
        addPolygonPrismShell(b, [
            new Vector3(0.06698729810778101, -1.116025403784, 0), new Vector3(1.366025403784, -0.3660254037844, 0),
            new Vector3(0.6160254037844299, 0.93301270189221, 0), new Vector3(-0.6830127018922, 0.18301270189221, 0),
        ], 1);
        const cyl = buildMonogonSolid({ radius: 1, height: 2, seamAxis: new Vector3(1, 0, 0) }).mesh;
        const r = meshDifference(b, cyl, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.engine?.used).toBe('exact');
        const s = solids(r.mesh);
        expect(s.shells).toBe(3);
        expect(s.closed).toBe(true);
        // OpenCASCADE's volume for the same operands.
        expect(s.volume).toBeCloseTo(0.25799035911202883, 9);
    }, 120_000);
});
