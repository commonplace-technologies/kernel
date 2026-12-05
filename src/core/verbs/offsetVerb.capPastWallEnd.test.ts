/**
 * A push on the end of a faceted revolve that reaches past the end of the
 * curved wall beside it. Sliding the end's corners along the walls in
 * place would carry the inner corner past the far end of the last
 * segment's inner arc: the arc turns round, and the flat faces on it fold
 * over themselves, bounding less than they cover. The push carves instead.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceParams, pushFaceVerb } from './offsetVerb';
import { drawRectangle } from './rectangleVerb';
import { revolveVerb } from './revolveVerb';
import { activeMesh } from './VerbCore';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

describe('push on a revolve\'s end past the end of its curved wall', () => {
    it('carves, and the solid bounds what it covers', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        // An annulus 1.5 to 4 round the z axis, 2.5 high, a quarter turn.
        const drawn = await drawRectangle(ctx, { corners: [[1.5, 0, 0], [4, 0, 0], [4, 0, 2.5], [1.5, 0, 2.5]] });
        const turned = await revolveVerb(ctx, { profile: { kind: 'face', faceId: drawn.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 90 });
        expect(turned.ok).toBe(true);
        const end: Face = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.x) < 1e-9))!;

        // One unit in: the inner arc of the last 30-degree segment ends at
        // x = 0.75, so the end's inner corner would slide past it.
        const r = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: end.id, distance: -1 }));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1')).toEqual([]);

        // The quarter annulus less the slab 0 <= x <= 1, 1.5 <= y <= 4 the
        // push carves (the inner arc dips under y = 1.5 there, so a sliver
        // stays): 2.5 (pi/4 (16 - 2.25) - integral_0^1 (sqrt(16 - x^2) - 1.5) dx).
        const outer = 0.5 * Math.sqrt(15) + 8 * Math.asin(0.25);
        const expected = 2.5 * (Math.PI / 4 * (16 - 2.25) - (outer - 1.5));
        expect(computeSignedVolume(mesh)).toBeCloseTo(expected, 6);
    }, 120_000);
});
