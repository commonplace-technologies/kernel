/**
 * Plan 041 P3 (class 7 D1; decision 2026-10-21, "Follow tolerance"):
 * an Offset distance at or under the model's weld is a click without a
 * drag. It was an absolute 1e-6: at a thousandth of unit size a frame
 * inset of three welds was refused as no distance, and at a thousand times
 * one of half a weld was run. It is now 1 × `toleranceContext.linear`,
 * which the host's tolerance auto-scale scales with the model (set here by hand).
 *
 * A face push follows the same weld: its floor was a resolution of
 * the face's extent, so a sketch pushed by under a weld became a closed
 * "box" whose cap lay on its base.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { toleranceContext } from '../ToleranceContext';
import { applyFaceOffset, frameInsetStep, type OffsetNotice } from './OffsetCore';

/** A face of a cuboid of side k off the origin, framed in by `distance`: the notice codes it raised. */
function frameInsetCodes(k: number, distance: number): string[] {
    const mesh = new HalfEdgeMesh();
    const [face] = addCuboidShell(mesh, { min: new Vector3(k, k, k), max: new Vector3(2 * k, 2 * k, 2 * k) });
    const codes: string[] = [];
    frameInsetStep(mesh, { faceId: face.id, distance, startState: mesh.toJSON() }, {
        notify: (n: OffsetNotice) => { codes.push(n.code); },
        formatDistance: (d) => String(d),
        execute: (command) => { command.execute(); return true; },
    });
    return codes;
}

describe('Offset — the least distance follows the model\'s weld', () => {
    afterEach(() => { toleranceContext.resetLinear(); });

    it.each([1e-3, 1, 1e3])('the same click-or-drag decision at %s× the size', (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        expect(frameInsetCodes(k, 0.5e-6 * k)).toEqual(['zero-distance']);
        expect(frameInsetCodes(k, 3e-6 * k)).not.toContain('zero-distance');
    });
});

/** A k × 1.5k rectangle sketch off the origin, pushed by `distance`: the notice codes, and whether it applied. */
function pushCodes(k: number, distance: number): { codes: string[]; applied: boolean; faces: number } {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(new Vector3(k, k, 0));
    const { vertex: v1 } = mesh.makeEdgeVertex(v0, new Vector3(2 * k, k, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(2 * k, 2.5 * k, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(k, 2.5 * k, 0));
    mesh.makeFaceEdge(v3, v0);
    const face = [...mesh.faces.values()][0];
    const codes: string[] = [];
    const r = applyFaceOffset(mesh, {
        faceId: face.id, distance, shear: new Vector3(), startState: mesh.toJSON(), operandSign: () => '+1',
    }, { notify: (n: OffsetNotice) => { codes.push(n.code); }, formatDistance: (d) => String(d) });
    return { codes, applied: r.applied, faces: mesh.faces.size };
}

describe('Offset — a face push at or under the weld is a click, not a zero-thickness box', () => {
    afterEach(() => { toleranceContext.resetLinear(); });

    it.each([1e-3, 1, 1e3])('at %s× the size', (k) => {
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        for (const d of [0.5e-6 * k, -0.5e-6 * k, 1e-8 * k]) {
            const under = pushCodes(k, d);
            expect(under.codes).toEqual(['zero-distance']);
            expect(under.applied).toBe(false);
            expect(under.faces).toBe(1);
        }
        const over = pushCodes(k, 3e-6 * k);
        expect(over.codes).toEqual([]);
        expect(over.applied).toBe(true);
        expect(over.faces).toBe(6);
    });
});

describe('Offset — a push under the shortest wall the kernel builds is a click', () => {
    afterEach(() => { toleranceContext.resetLinear(); });

    // On a sketch a billionth of a unit across the weld is 1e-15, far under
    // the 1e-12 `ZERO_LENGTH` floor of `extrudeFace`: a push between the two
    // threw inside the extrude instead of being refused.
    it('refuses a push over the weld but under that floor, and builds one over it', () => {
        const k = 1e-9;
        toleranceContext.update({ linearTolerance: 1e-6 * k });
        for (const d of [5e-13, -5e-13]) {
            const under = pushCodes(k, d);
            expect(under.codes).toEqual(['zero-distance']);
            expect(under.applied).toBe(false);
            expect(under.faces).toBe(1);
        }
        const over = pushCodes(k, 3e-12);
        expect(over.codes).toEqual([]);
        expect(over.applied).toBe(true);
        expect(over.faces).toBe(6);
    });
});
