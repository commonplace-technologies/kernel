// Regression for docs/limitations/retired/a-revolve-across-its-axis-is-faceted.md
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';
import { validateMesh } from '../MeshValidator';
import { revolve, revolveSweepOfDegrees } from '../RevolveCompose';
import { loadDevelopedArcEvaluator } from '../DevelopedArcCore';
import { handFace } from '../../math/CurveSurfaceIntersection.testutil';

// ─────────────────────────────────────────────────────────────────────
// Exactness closure — a Revolve whose profile its axis crosses
// (ADR-108 Layer 4) revolved each side with `revolveOpenProfile`,
// faceted: a rectangle straddling its axis was 144 flat facets. Since
// ADR-028 R4 slice 7 each side goes through the exact revolve: two
// cylinders with flat ends, 4 walls and 8 disc sectors each.
// ─────────────────────────────────────────────────────────────────────
describe('regression: a revolve across its axis is faceted (exactness closure)', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });
    const axis = { origin: new Vector3(0, 0, -1), direction: new Vector3(0, 0, 1) };

    it('gives each side walls on its cylinder and flat ends, with arc rims', () => {
        const mesh = new HalfEdgeMesh();
        const pts = [new Vector3(-1, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 0, 1), new Vector3(-1, 0, 1)];
        const face = handFace(mesh, pts, () => ({ kind: 'planar' }));
        revolve(mesh, { kind: 'face', face }, axis, revolveSweepOfDegrees(360));
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(mesh.faces.size).toBe(24);
        expect([...mesh.halfEdges.values()].some((h) => h.curve.type === 'arc')).toBe(true);
    });
});
