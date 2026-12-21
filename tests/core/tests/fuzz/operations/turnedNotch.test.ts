// Fuzz hunt bucket fd76763fb5 (https://github.com/commonplace-technologies/kernel/issues/287):
// a hexagonal prism whose top has one corner pulled to the center (a
// notch), a line drawn across the notch's mouth (the notch becomes an inner
// loop, `HoleBridge.ts`), then one end of that line dragged past the notch's
// inner corner. The notch turned the outline's way: it is face again, and
// the line divides the top.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../../../../../packages/kernel/src/core/half-edge/DevelopedArcCore';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { divideTurnedNotches } from '../../../../../packages/kernel/src/core/half-edge/TurnedNotch';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import { transformEntities } from '../../../../../packages/kernel/src/core/verbs/transformEntitiesVerb';
import { translation } from '../../../../../packages/kernel/src/core/verbs/transformEntitiesVerb.testutil';
import { runSequence, type FuzzSequenceItem } from '../GeometricFuzzer';
import { PHASE_2_ALPHABET } from '.';

const NOTCHED: FuzzSequenceItem[] = [
    { opName: 'addPolygonPrismShell', args: { n: 6, radius: 1, height: 1, cx: 0, cy: 0, cz: 0 } },
    { opName: 'moveVertex', args: { vertexIdx: 225, pos: [0, 0, 0] } },
    { opName: 'makeFaceEdge', args: { aIdx: 188, bIdx: 970 } },
];

const at = (mesh: HalfEdgeMesh, x: number, y: number, z: number): Vertex => {
    const v = [...mesh.vertices.values()].find((w) =>
        Math.abs(w.position.x - x) < 1e-9 && Math.abs(w.position.y - y) < 1e-9 && Math.abs(w.position.z - z) < 1e-9);
    expect(v).toBeTruthy();
    return v!;
};

function notched(): { mesh: HalfEdgeMesh; end: Vertex } {
    const mesh = new HalfEdgeMesh();
    expect(runSequence(mesh, NOTCHED, PHASE_2_ALPHABET).failure).toBeFalsy();
    // The notch is an inner loop of the top that shares the line's ends with the outline.
    const top = [...mesh.faces.values()].filter((f) => f.innerLoops.length > 0);
    expect(top).toHaveLength(1);
    expect(mesh.getFaceVertices(top[0], 0)).toHaveLength(3);
    // The line's end at the far corner of the notch's mouth.
    return { mesh, end: at(mesh, -0.5, Math.sqrt(3) / 2, 1) };
}

const planar = (mesh: HalfEdgeMesh) => [...mesh.faces.values()].filter((f) => f.surface.kind === 'planar');

describe('a line-closed notch swung through its line (hunt bucket fd76763fb5)', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });
    afterEach(() => _resetMeshPostconditionGate());

    it('Move divides the top along the line, and the model is valid', async () => {
        const { mesh, end } = notched();
        const faces = mesh.faces.size;
        setMeshPostconditionGate(true);
        const r = await transformEntities(meshVerbContext(mesh), { entityIds: [end.id], matrix: translation(0.5, -Math.sqrt(3) / 2 - 0.2, 0) });
        expect(r.ok).toBe(true);
        expect(mesh.vertices.get(end.id)!.position.y).toBeCloseTo(-0.2, 12);
        expect(validateMesh(mesh)).toEqual([]);
        expect(mesh.faces.size).toBe(faces + 1);
        // No hole left on the top: the notch is a triangle face of its own.
        expect(planar(mesh).every((f) => f.innerLoops.length === 0)).toBe(true);
        expect(planar(mesh).map((f) => mesh.getFaceVertices(f).length).sort()).toEqual([3, 5, 6]);
    });

    it('undo restores the notch as a hole', async () => {
        const { mesh, end } = notched();
        const ctx = meshVerbContext(mesh);
        const before = mesh.faces.size;
        setMeshPostconditionGate(true);
        expect((await transformEntities(ctx, { entityIds: [end.id], matrix: translation(0.5, -Math.sqrt(3) / 2 - 0.2, 0) })).ok).toBe(true);
        ctx.commandManager.undo();
        expect(mesh.faces.size).toBe(before);
        expect([...mesh.faces.values()].filter((f) => f.innerLoops.length > 0)).toHaveLength(1);
        expect(validateMesh(mesh)).toEqual([]);
    });

    it('leaves a notch that still runs against the outline alone', () => {
        const { mesh, end } = notched();
        end.position.x = -0.4; // still past the notch's mouth: the notch stays clockwise
        const faces = mesh.faces.size;
        expect(divideTurnedNotches(mesh, [end.id])).toEqual([]);
        expect(mesh.faces.size).toBe(faces);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
