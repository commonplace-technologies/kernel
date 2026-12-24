/**
 * An ellipse drawn across a rectangle that lies in its plane cuts both
 * sheets against each other: the overlap is a face of each, in two shells
 * (ADR-108 D3). A rectangle drawn across both afterwards leaves a valid
 * model (tool soak seed 4).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { meshVerbContext } from '../commands/MeshHistory';
import { drawEllipse } from './circleVerb';
import { drawRectangle } from './rectangleVerb';
import { activeMesh } from './VerbCore';

vi.setConfig({ testTimeout: 60_000 });

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** The corner sets of faces drawn more than once. */
function stackedFaces(mesh: HalfEdgeMesh): string[] {
    const keys = [...mesh.faces.values()].map((f) => mesh.getFaceVertices(f)
        .map((v) => v.position.toArray().map((x) => x.toFixed(6)).join(',')).sort().join(' '));
    return keys.filter((k, i) => keys.indexOf(k) !== i);
}

/** A 5 × 5.5 rectangle, and an ellipse whose edge covers its left strip. */
async function ellipseAcrossRectangle() {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const rectangle = await drawRectangle(ctx, { corners: [[1.5, 2, 0], [6.5, 2, 0], [6.5, 7.5, 0], [1.5, 7.5, 0]] });
    expect(rectangle.ok).toBe(true);
    const ellipse = await drawEllipse(ctx, {
        center: [-1, 3, 0], axis: [-0.5, -6, 0], secondRadius: 28.75 / Math.hypot(0.5, 6), normal: [0, 0, 1],
    });
    expect(ellipse.ok).toBe(true);
    return { ctx, mesh: activeMesh(ctx) };
}

describe('an ellipse drawn across a rectangle in its plane', () => {
    it('cuts both sheets: the overlap is a face of each', async () => {
        const { mesh } = await ellipseAcrossRectangle();
        expect(stackedFaces(mesh)).toHaveLength(1);
        expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
    });

    it('a rectangle drawn across both afterwards leaves a valid model', async () => {
        const { ctx, mesh } = await ellipseAcrossRectangle();
        const [ux, uy] = [2 / Math.hypot(2, 5), -5 / Math.hypot(2, 5)];
        const out = (1 - 5.5) * -uy + (5.5 + 4) * ux;
        const d = [-uy * out, ux * out];
        const r = await drawRectangle(ctx, { corners: [[3.5, 1, 0], [5.5, -4, 0], [5.5 + d[0], -4 + d[1], 0], [3.5 + d[0], 1 + d[1], 0]] });
        expect(r.ok).toBe(true);
        // The new sheet is cut too: the commit's imprint stopped at a broken
        // loop and left it whole.
        expect(mesh.faces.size).toBe(5);
        expect(validateMesh(mesh, undefined, { checkPlanarFlatness: true })).toEqual([]);
    });
});
