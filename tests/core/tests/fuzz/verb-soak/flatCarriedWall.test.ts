/**
 * A push's sweep along a flat face beside the pushed piece (ABC 00062345,
 * an inward push on an imported part): the shift runs in that face's plane
 * (`shiftDirection`), and the cut curve the piece shares with it lies in
 * the same plane, so the wall swept out of the curve is flat. It is kept
 * `planar`, as the exact carve reads it; a wall swept out of a curve's
 * plane is ruled between the curve and its copy (fuzz hunt bucket
 * d288001ffe, sixth cause). Typed ruled, the flat wall made the inward
 * push's exact carve refuse (`offset.carve-not-exact`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../../../../packages/kernel/src/core/math/linear';
import { setMeshPostconditionGate, setMeshPostconditionRefusalHandler } from '../../../../../packages/kernel/src/core/commands/MeshPostconditionGate';
import { flatFaceNormal } from '../../../../../packages/kernel/src/core/half-edge/FaceRegion';
import { freeformSweep } from '../../../../../packages/kernel/src/core/half-edge/FreeformShift';
import { isCarriedCurve } from '../../../../../packages/kernel/src/core/half-edge/PatchIntersectionCarry';
import { sampleHalfEdgeUniform } from '../../../../../packages/kernel/src/core/half-edge/EdgeTessellation';
import { offsetFaceNormal } from '../../../../../packages/kernel/src/core/half-edge/OffsetPlan';
import type { Face, HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { FuzzDocument, runStep, type VerbStep } from './VerbFuzzer';

const STEPS: VerbStep[] = [
    { op: 'box', root: false, at: [0, 2, 0], size: [4, 4, 1], turn: 1, jitter: 4 },
    { op: 'cylinder', root: true, at: [2, 0, 0], radius: 3, height: 5, axis: 1, wedge: 2, jitter: 1 },
    { op: 'revolve', inner: 0, width: 3, height: 2, degrees: 180, circle: true },
    { op: 'combine', kind: 'subtract', a: 51, b: 1 },
];

beforeAll(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});

/** The out-of-plane distance of the wall's points from the plane through its first three. */
function bend(mesh: HalfEdgeMesh, wall: Face): number {
    const pts = mesh.getFaceHalfEdges(wall, 'outer').flatMap((h) => sampleHalfEdgeUniform(h, 9));
    const c = pts[0];
    let best = 0;
    for (const p of pts) for (const q of pts) {
        const n = p.clone().sub(c).cross(q.clone().sub(c));
        if (n.length() > best) best = n.length();
    }
    const n = new Vector3();
    for (const p of pts) for (const q of pts) {
        const m = p.clone().sub(c).cross(q.clone().sub(c));
        if (m.length() === best) n.copy(m).normalize();
    }
    return Math.max(...pts.map((p) => Math.abs(p.clone().sub(c).dot(n))));
}

describe('the wall a shift sweeps out of a cut curve', () => {
    it('is planar when the shift runs in the curve\'s plane, ruled when it leaves it', async () => {
        const doc = new FuzzDocument();
        for (const step of STEPS) await runStep(doc, step);
        let flatSeen = 0, bentSeen = 0;
        for (const { face, mesh } of doc.faces()) {
            if (face.surface.kind === 'planar') continue;
            for (const h of mesh.getFaceHalfEdges(face, 'outer')) {
                const beside = h.twin?.face;
                const n = beside && isCarriedCurve(h.curve) ? flatFaceNormal(mesh, beside)?.normalize() : null;
                if (!n) continue;
                const out = offsetFaceNormal(mesh, face).normalize();
                const inPlane = out.clone().addScaledVector(n, -n.dot(out));
                if (inPlane.length() < 0.1) continue;
                for (const by of [inPlane.normalize().multiplyScalar(-0.05), out.clone().multiplyScalar(-0.05)]) {
                    const sweep = freeformSweep(mesh, face, by);
                    if (!sweep) continue;
                    for (const wall of sweep.faces.values()) {
                        const hes = sweep.getFaceHalfEdges(wall, 'outer');
                        if (hes.length !== 4 || hes.filter((x) => isCarriedCurve(x.curve)).length !== 2) continue;
                        const off = bend(sweep, wall);
                        if (off <= 1e-9) { flatSeen++; expect(wall.surface.kind).toBe('planar'); }
                        else if (off > 1e-4) { bentSeen++; expect(wall.surface.kind).toBe('ruled'); }
                    }
                }
            }
        }
        expect(flatSeen).toBeGreaterThan(0);
        expect(bentSeen).toBeGreaterThan(0);
    }, 120_000);
});
