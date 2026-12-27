// Fuzz hunt bucket da0b2ed498 (https://github.com/commonplace-technologies/kernel/issues/245): the raw `moveVertex` fuzz
// op dragged a corner of a notched face, whose notch a line across it had
// made an inner loop, across the face's far side. The kernel's Move refuses
// that; the op now skips it, as it skips the same move on a face without holes.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Vertex } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../../../../../packages/kernel/src/core/half-edge/DevelopedArcCore';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import { transformEntities } from '../../../../../packages/kernel/src/core/verbs/transformEntitiesVerb';
import { translation } from '../../../../../packages/kernel/src/core/verbs/transformEntitiesVerb.testutil';
import { validateMesh } from '../../../../../packages/kernel/src/core/half-edge/MeshValidator';
import { runSequence, type FuzzSequenceItem } from '../GeometricFuzzer';
import { PHASE_2_ALPHABET } from '.';
import { holedLoopCrossings } from './holedLoopCrossings';

// The issue's shrunk case up to the line across the notch: an octagonal
// prism whose top has one corner pulled out past a neighbor, so the top
// is notched, and a line drawn across the notch's mouth.
const NOTCHED: FuzzSequenceItem[] = [
    { opName: 'addVoidShell', args: { minX: 0, minY: 0, minZ: 0, extX: 1, extY: 1, extZ: 1 } },
    { opName: 'addPolygonPrismShell', args: { n: 8, radius: 1.4, height: 1, cx: -5, cy: 0, cz: 0 } },
    { opName: 'splitEdge', args: { edgeIdx: 1021, pos: [0, 0, 0] } },
    { opName: 'moveVertex', args: { vertexIdx: 917, pos: [0, 0, 0] } },
    { opName: 'makeFaceEdge', args: { aIdx: 347, bIdx: 742 } },
];

function notched(): { mesh: HalfEdgeMesh; corner: Vertex } {
    const mesh = new HalfEdgeMesh();
    expect(runSequence(mesh, NOTCHED, PHASE_2_ALPHABET).failure).toBeFalsy();
    // The notch's inner corner on the top, which the case's last step drags to x = -1.
    const corner = [...mesh.vertices.values()].find((v) =>
        Math.abs(v.position.x + 3.6) < 1e-9 && Math.abs(v.position.y) < 1e-9 && Math.abs(v.position.z - 1) < 1e-9)!;
    expect(corner).toBeTruthy();
    // The line across the notch made it an inner loop of the top (`HoleBridge.ts`).
    expect([...mesh.faces.values()].some((f) => f.innerLoops.length > 0)).toBe(true);
    return { mesh, corner };
}

describe('moveVertex fuzz op: a corner dragged across its holed face (hunt bucket da0b2ed498)', () => {
    beforeAll(async () => { await loadDevelopedArcEvaluator(); });
    afterEach(() => _resetMeshPostconditionGate());

    it('counts the crossing the drag makes', () => {
        const { mesh, corner } = notched();
        expect(holedLoopCrossings(mesh)).toBe(0);
        corner.position.x = -1;
        // The hole's edge crossing the outline, and the hole's corner, now
        // outside the outline (rule 8d).
        expect(holedLoopCrossings(mesh)).toBe(2);
        expect(validateMesh(mesh).some((e) => e.includes('crosses innerLoops[0]'))).toBe(true);
    });

    it('is refused by the kernel Move, so the op skips it', async () => {
        const { mesh, corner } = notched();
        setMeshPostconditionGate(true);
        const r = await transformEntities(meshVerbContext(mesh), { entityIds: [corner.id], matrix: translation(2.6, 0, 0) });
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('postcondition-refused');
        // Rolled back: the corner is where it was and the model is valid.
        expect(mesh.vertices.get(corner.id)!.position.x).toBeCloseTo(-3.6, 12);
        expect(validateMesh(mesh)).toEqual([]);
    });
});
