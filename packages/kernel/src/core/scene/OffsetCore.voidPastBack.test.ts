/**
 * A `−1` void's face pushed in past the void's far wall is refused as a
 * push through a void's wall (ADR-014 Q2), not as a lone part pushed past
 * its far end: a void's walls follow its authored size. A push that stays
 * inside the void still commits.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { MeshHistory } from '../commands/MeshHistory';
import { faceOffsetStep, faceOffsetMetadata, type OffsetNotice } from './OffsetCore';

function topOf(mesh: HalfEdgeMesh): Face {
    for (const f of mesh.faces.values()) {
        if (mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1.5) < 1e-9)) return f;
    }
    throw new Error('no top face');
}

function push(sign: '+1' | '-1', distance: number) {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(-0.5, -0.5, 0.5), max: new Vector3(0.5, 0.5, 1.5) });
    const face = topOf(mesh);
    const cm = new MeshHistory();
    const startState = snapshotForRestore(mesh);
    const before = JSON.stringify(mesh.toJSON());
    const notices: OffsetNotice[] = [];
    const step = faceOffsetStep(mesh, {
        faceId: face.id, distance, shear: new Vector3(), startState,
        operandSign: () => sign,
        metadata: faceOffsetMetadata(mesh, face, distance, sign),
    }, { formatDistance: String, notify: (n) => { notices.push(n); }, execute: (c) => cm.execute(c) });
    return { step, notices, unchanged: JSON.stringify(mesh.toJSON()) === before };
}

describe('Offset: a push past the far wall of a −1 void', () => {
    it('is refused as through the void\'s wall, and changes nothing', () => {
        const { step, notices, unchanged } = push('-1', -1.5);
        expect(step.committed).toBe(false);
        expect(notices.map((n) => n.code)).toContain('through-void-wall');
        expect(notices.map((n) => n.code)).not.toContain('too-far');
        expect(unchanged).toBe(true);
    });

    it('on a +1 part is still refused too far (a lone part pushed past its far end)', () => {
        const { step, notices } = push('+1', -1.5);
        expect(step.committed).toBe(false);
        expect(notices.map((n) => n.code)).toContain('too-far');
    });

    it('inside the void still commits', () => {
        expect(push('-1', -0.5).step.committed).toBe(true);
    });
});
