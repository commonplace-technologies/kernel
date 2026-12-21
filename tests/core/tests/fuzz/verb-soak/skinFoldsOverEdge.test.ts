/**
 * A Skin that folds over along an edge it would join is kept as a
 * separate sheet: from the top arc of a 270-degree wedge to a vertical
 * edge of a box, its rulings cross and turn tangent to the arc near its
 * far end, so past the fold the skin leaves the arc on the other side of
 * the wedge's top. No order of the faces about the arc holds on both
 * sides, so the skin is not joined to it there: it keeps its own copy of
 * the arc past the fold, lying on it, and the self-crossing warning (fuzz
 * hunt bucket 13ba2c012f, fourth cause, was refused as `skin-rejected`).
 */
import { afterEach, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { facesAroundEdge } from '../../../../../packages/kernel/src/core/half-edge/RadialRingCore';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';

const STEPS = [
    { op: 'box', root: true, at: [0, 1, 0], size: [3, 5, 4], turn: 0, jitter: 0 },
    { op: 'cylinder', root: false, at: [0, 3, 1], radius: 4, height: 3, axis: 1, wedge: 0, jitter: 3 },
    { op: 'cylinder', root: true, at: [5, 2, 0], radius: 2, height: 1, axis: 0, wedge: 3, jitter: 0 },
    { op: 'skin', a: 402, b: 4 },
] as unknown as VerbStep[];

afterEach(() => { _resetMeshPostconditionGate(); });

it('a Skin folding over the arc it starts from is kept, not joined to the arc, with the self-crossing warning', async () => {
    let refusals = 0;
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => { refusals++; });
    const doc = new FuzzDocument();
    for (const step of STEPS.slice(0, 3)) await runStep(doc, step);
    // The arc, as the Skin step picks it.
    const edges = doc.edges();
    const arc = edges[402 % edges.length];
    const mesh = arc.mesh;
    const faces = mesh.faces.size;

    const r = await runStep(doc, STEPS[3]);
    expect(r?.result.ok).toBe(true);
    expect(r?.result.notices?.map((n) => n.code)).toContain('selfCrossing.rulings');
    expect(refusals).toBe(0);
    expect(validateMesh(mesh)).toEqual([]);
    expect(mesh.faces.size).toBeGreaterThan(faces);
    // Past the fold the skin keeps its own piece of the arc, not joined
    // (only the skin on it). Before the fold, where the skin leaves the arc
    // on one side, the commit's imprint joins it to the arc as it joins
    // any sheet lying along an edge.
    const skin = mesh.faces.get((r?.result as { value?: { faceId?: string } }).value!.faceId!)!;
    const arcs = mesh.getFaceHalfEdges(skin).filter((x) => x.curve.type === 'arc');
    expect(arcs.some((x) => facesAroundEdge(x).length === 1)).toBe(true);
}, 120_000);
