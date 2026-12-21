/**
 * A fold stopped at contact clears by the model's linear tolerance (kernel
 * issue 862). The contact check reads panels as meeting only past
 * `FOLD_CONTACT_REST` (1e-5 of the sheet's size), so a fold used to stop
 * with two panels crossing that deep: ten times the linear tolerance,
 * where every other operation reads two places apart. Validator rule 45
 * (faces of one shell do not pass through each other) reported it. A fold
 * that stops at contact now backs off until the panels clear by the
 * linear tolerance.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { kernelQuery } from '../../../../../packages/kernel/src/core/half-edge/KernelQuery';
import { fold, MeshHistory } from '../../../../../packages/kernel/src/kernel';
import { HalfEdgeMesh, type Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { checkFacesMeet } from '../../../../../packages/kernel/src/core/half-edge/FacesMeet';
import { readFoldSheet } from '../../../../../packages/kernel/src/core/folding/FoldSheet';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { creasePattern, drawCreasePattern, type PatternSpec } from './foldPatterns';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/kernelApi';
import '../../../../../packages/kernel/src/core/arrangement/ArrangementFaceSync';

beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

function patternDoc(spec: PatternSpec) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    drawCreasePattern(mesh, creasePattern(spec)!);
    const crease = (k: number) => {
        const q = kernelQuery(mesh)!;
        const r = readFoldSheet(q, q.faceIds());
        if (!r.ok) throw new Error(r.reason);
        const cs = r.sheet.creases.filter((c) => !c.virtual);
        return cs[k % cs.length].edgeId;
    };
    const faceIds = () => [...mesh.faces.keys()];
    const ground = (k: number) => kernelQuery(mesh)!.faceIds()[k];
    return { mesh, ctx, crease, faceIds, ground };
}

/** A strip of three unit squares, both creases asked to −170°: the third panel comes down on the first. */
async function rollStrip(allowedStrain?: number) {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, new MeshHistory());
    const vs: Vertex[] = [];
    for (let i = 0; i <= 3; i++) for (let j = 0; j <= 1; j++) vs.push(mesh.addVertex(new Vector3(i, j, 0)));
    const at = (i: number, j: number) => vs[i * 2 + j];
    const outline = [at(0, 0), at(1, 0), at(2, 0), at(3, 0), at(3, 1), at(2, 1), at(1, 1), at(0, 1)];
    outline.forEach((v, k) => mesh.makeFaceEdge(v, outline[(k + 1) % outline.length]));
    for (let i = 1; i < 3; i++) mesh.makeFaceEdge(at(i, 0), at(i, 1));
    const q = kernelQuery(mesh)!;
    const read = readFoldSheet(q, q.faceIds());
    if (!read.ok) throw new Error(read.reason);
    const angles = read.sheet.creases.map((c) => ({ edgeId: c.edgeId, degrees: -170 }));
    const r = await fold(ctx, { faceIds: [...mesh.faces.keys()], angles, ...(allowedStrain ? { allowedStrain } : {}) });
    return { mesh, r };
}

it('a strip rolled onto itself stops with its first and last panels clear', async () => {
    const { mesh, r } = await rollStrip();
    expect(r.ok && r.value!.outcome).toBe('contact');
    expect(checkFacesMeet(mesh)).toEqual([]);
});

it('so does one folded with flex (allowedStrain), backed off along the states it solved', async () => {
    const { mesh, r } = await rollStrip(0.01);
    expect(r.ok && r.value!.outcome).toBe('contact');
    expect(checkFacesMeet(mesh)).toEqual([]);
});

it('the resting-contact miura stops clear (fold soak, restingContact)', async () => {
    const d = patternDoc({ kind: 'miura', nx: 3, ny: 3, shift: 0.4 });
    const shut = await fold(d.ctx, { faceIds: d.faceIds(), angles: [{ edgeId: d.crease(17), degrees: 180 }], followMarks: false, bend: true, groundFaceId: d.ground(8) });
    expect(shut.ok && shut.value!.outcome).toBe('reached');
    const rest = await fold(d.ctx, { faceIds: d.faceIds(), angles: [{ edgeId: d.crease(62), degrees: -90 }], followMarks: false, groundFaceId: d.ground(2) });
    expect(rest.ok && rest.value!.outcome).toBe('contact');
    expect(checkFacesMeet(d.mesh)).toEqual([]);
});

it('a bent miura fold stopped at contact stops clear (fold soak 28 November, find a)', async () => {
    const d = patternDoc({ kind: 'miura', nx: 4, ny: 3, shift: 0.2 });
    expect((await fold(d.ctx, { faceIds: d.faceIds(), angles: [{ edgeId: d.crease(24), degrees: 14 }], followMarks: false, contact: 'stop', bend: false })).ok).toBe(true);
    const r = await fold(d.ctx, { faceIds: d.faceIds(), angles: [{ edgeId: d.crease(28), degrees: -66 }], followMarks: false, contact: 'stop', bend: true });
    expect(r.ok && r.value!.outcome).toBe('contact');
    expect(checkFacesMeet(d.mesh)).toEqual([]);
});
