/**
 * The exact Boolean of two right circular cylinders of one radius whose
 * axes cross (a Steinmetz pair): they meet in two plane ellipses that
 * cross each other where the walls touch (`EqualCylinders.ts`).
 *
 * - Two solid cylinders (OCCT `bopcommon_simple` ZE1, ZE2): the general
 *   trace could not follow the curve through the two touching points, and
 *   once the first ellipse had divided a wall into two bands the second,
 *   which runs across both, lay on neither (`off-face`): the lenses
 *   between the ellipses were never cut. The ellipses now come from their
 *   planes, and a wall two crossing rings divide is cut as pieces on the
 *   whole wall (`BandRingJoin.crossingRingBands`).
 * - Two blind holes crossing in a box (DeepCAD 0051-00517800): the wall
 *   piece between a hole's floor and the first ellipse walked its floor
 *   circle the wrong way round (a self-loop's sense, with the far rim now
 *   ellipse arcs), so the second ellipse found it unreadable. The circle's
 *   sense is now read off the angle the far rim turns about the axis
 *   (`CurvedEdgeOps.openRimSense`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh } from '../half-edge/MeshValidator';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadFaceArea } from '../half-edge/FaceAreaCore';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(), loadHostPatchImpl(), loadFaceArea()]);
}, 120_000);

const T = 120_000;

function run(a: HalfEdgeMesh, b: HalfEdgeMesh, op: 'union' | 'difference' | 'intersection'): { mesh: HalfEdgeMesh; volume: number } {
    const res = withOperandWeld([a, b], () => exactBoolean(a, b, op));
    if (res.kind !== 'exact') throw new Error(`refused at ${res.stage}: ${res.reason} — ${res.message}`);
    expect(validateMesh(res.mesh, '+1', { expectClosed: true })).toEqual([]);
    const volume = computeMassProperties(res.mesh).volume;
    if (volume === null) throw new Error('the result has no volume');
    return { mesh: res.mesh, volume };
}

/** No face of the result is a facet: every curved face is a wall piece. */
function curvedFacesExact(mesh: HalfEdgeMesh): void {
    for (const f of mesh.faces.values()) {
        expect(['planar', 'ruled', 'trimmed-rail']).toContain(f.surface.kind);
    }
}

describe('exact Boolean: two equal cylinders whose axes cross', () => {
    // r 1, each 4 long, centered on the origin, along z and along x: the
    // common part is the Steinmetz solid, 16 r³ / 3.
    const r = 1, len = 4;
    const steinmetz = (16 * r ** 3) / 3, one = Math.PI * r * r * len;
    const alongZ = () => buildMonogonSolid({ center: new Vector3(0, 0, -2), axis: new Vector3(0, 0, 1), radius: r, height: len }).mesh;
    const alongX = () => buildMonogonSolid({ center: new Vector3(-2, 0, 0), axis: new Vector3(1, 0, 0), radius: r, height: len }).mesh;
    const cases = [
        ['intersection', steinmetz],
        ['difference', one - steinmetz],
        ['union', 2 * one - steinmetz],
    ] as const;
    for (const [op, want] of cases) {
        it(op, () => {
            const res = run(alongZ(), alongX(), op);
            curvedFacesExact(res.mesh);
            // The Steinmetz solid alone (four lenses) measures 1.7e-7 off.
            expect(Math.abs(res.volume - want) / want).toBeLessThan(1e-6);
        }, T);
    }
});

describe('exact Boolean: two blind holes of one radius crossing in a box', () => {
    // Box [0, 4]³. Hole A along y, r 0.5, from y = 4 down to a floor at
    // y = 1; hole B along x, at y = 2.5, from x = 4 in to a floor at x = 1.
    // The axes meet at (2, 2.5, 2), and each hole runs right through the
    // other, so they share a Steinmetz solid 16 r³ / 3.
    const r = 0.5;
    it('the box less one hole, then less the other', () => {
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        for (const f of box.faces.values()) f.surface = { kind: 'planar' };
        const holeA = buildMonogonSolid({ center: new Vector3(2, 1, 2), axis: new Vector3(0, 1, 0), radius: r, height: 4 }).mesh;
        const once = run(box, holeA, 'difference');
        const holeB = buildMonogonSolid({ center: new Vector3(1, 2.5, 2), axis: new Vector3(1, 0, 0), radius: r, height: 4 }).mesh;
        const twice = run(once.mesh, holeB, 'difference');
        curvedFacesExact(twice.mesh);
        const want = 64 - (2 * Math.PI * r * r * 3 - (16 * r ** 3) / 3);
        expect(Math.abs(twice.volume - want) / want).toBeLessThan(1e-7);
    }, T);
});
