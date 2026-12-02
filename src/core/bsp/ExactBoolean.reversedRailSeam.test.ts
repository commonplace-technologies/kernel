/**
 * A one-wall cylinder cutter whose end circle lies on a host wall's rail,
 * the two circles started at one point and walked opposite ways (ABC
 * 00061495: a push of the annular floor of a stepped bore, the cutter
 * rising from the floor's outer rim). The circle where they meet is a rail
 * of a band on both sides of the seam, on two curve objects. It was
 * refused (`sew:seam-rail-conflict`) unless the two ran the same way; a
 * closed band pairs its rails by the sense they run in at any start
 * (`resolveRailBFlip`), so a reversed copy of one circle serves as well as
 * the circle itself. The elliptic case is the same part stretched by 1.5
 * along x, every circle an ellipse.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { withOperandWeld } from './BooleanScale';
import { exactBoolean } from './ExactBoolean';
import fixture from './ExactBoolean.reversedRailSeam.fixture.json';

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
});

function load(json: unknown): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    meshFromJSON(m, json as never);
    return m;
}

const volumeOf = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;

/** The bore inside the cutter: a cone from r 3.5 mm at the floor to r 1.7526 mm, then a cylinder up to the cutter's top. */
function boreInCutter(): number {
    const floor = -0.05007432583795, coneTop = -0.04832692583795, cutterTop = -0.04733890353538577;
    const R = 0.0035, r = 0.0017526, h = coneTop - floor;
    return (Math.PI / 3) * h * (R * R + R * r + r * r) + Math.PI * r * r * (cutterTop - coneTop);
}

describe('exact difference with a cutter rail reversed on a host rail', () => {
    it.each([
        ['circle', fixture.circle, 1],
        ['ellipse', fixture.ellipse, 1.5],
    ])('%s: exact, valid, the cutter less the bore removed', (_name, pair, stretch) => {
        const a = load(pair.a), b = load(pair.b);
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason}` : r.kind).toBe('exact');
        if (r.kind === 'refused') return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const want = volumeOf(a) - (volumeOf(b) - stretch * boreInCutter());
        expect(Math.abs(volumeOf(r.mesh) - want) / want).toBeLessThan(1e-9);
    });
});
