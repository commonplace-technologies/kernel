/**
 * A box united with a quarter torus whose outer face grazes the box's
 * side: the torus's widest circle touches the box's face at the end of
 * the turn, and its outer face is pushed out a few millionths of the
 * part, past that face by as much. Where the two cross, a piece of the
 * cut is a sliver that wide. The exact engine found no point inside it
 * (`classify:no-interior`; it now tries points between the strip's sides,
 * `ThinStripCandidates.ts`, and makes the union), or, pushed by less than the torus's linear
 * tolerance, left a seam with no partner on the box (`imprint:unpartnered`),
 * and the BSP engine's soup did not close: the Boolean was a numerical
 * failure. Pushed by less than the tolerance it is refused for what it is,
 * the model untouched; pushed by a few tolerances or more, the union is
 * made.
 *
 * Found by the verb soak: a bake union after a revolve of a circle and a
 * push of a millionth of a grid step.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { drawCircle } from '../verbs/circleVerb';
import { pushFaceParams, pushFaceVerb } from '../verbs/offsetVerb';
import { revolveVerb } from '../verbs/revolveVerb';
import { activeMesh } from '../verbs/VerbCore';
import { loadExactBooleanEngine, meshUnion } from './MeshBoolean';
import { SUB_TOLERANCE_DETAIL, subToleranceEdgeOn } from './OperandRepair';

beforeAll(async () => { await Promise.all([loadKernel(), loadExactBooleanEngine()]); }, 60_000);

/** The quarter torus, its outer upper face pushed out by `distance`. */
async function grazingTorus(distance: number): Promise<HalfEdgeMesh> {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    // A circle of radius 0.25 about (1.25, 0, 0.25), turned a quarter about z: its widest circle has radius 1.5.
    const drawn = await drawCircle(ctx, { center: [1.25, 0, 0.25], radius: 0.25, normal: [0, 1, 0] });
    expect((await revolveVerb(ctx, { profile: { kind: 'face', faceId: drawn.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: 90 })).ok).toBe(true);
    const centroid = (f: Face) => {
        const vs = mesh.getFaceVertices(f);
        return vs.reduce((c, v) => c.add(v.position), new Vector3()).divideScalar(vs.length);
    };
    // The patch between the widest circle and the top, in the turn's first segment.
    const outer = [...mesh.faces.values()].filter((f) => {
        const c = centroid(f);
        return f.surface.kind !== 'planar' && Math.hypot(c.x, c.y) > 1.3 && c.z > 0.3;
    }).sort((f, g) => centroid(f).y - centroid(g).y)[0];
    expect((await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: outer.id, distance }))).ok).toBe(true);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return mesh;
}

function box(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    // Its side x = 1.5 touches the torus's widest circle where the turn starts (y = 0).
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1.5, 2.5, 0.75) });
    return mesh;
}

const OPTIONS = { refitCurvedFaces: true, exactFirst: true };

describe('a union where one solid grazes the other by a few millionths', () => {
    it('refuses a graze within the tolerance as an edge too short to tell apart', async () => {
        const r = meshUnion(box(), await grazingTorus(1.5e-6), OPTIONS);
        expect(r.ok ? 'made' : r.reason).toBe('unsupported-input');
        expect(!r.ok && r.detail).toBe(SUB_TOLERANCE_DETAIL);
    }, 120_000);

    it('makes the union exactly when the graze is a few tolerances, its sliver kept', async () => {
        const [b, t] = [box(), await grazingTorus(3e-6)];
        const boxVolume = computeSignedVolume(b);
        const r = meshUnion(b, t, OPTIONS);
        expect(r.ok ? 'made' : `${r.reason}: ${r.detail}`).toBe('made');
        if (!r.ok) return;
        expect(r.engine?.exactRefusal).toBeUndefined();
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        // The torus lies inside the box but for the sliver it pokes out by: the union is the box and almost nothing.
        expect(Math.abs(computeSignedVolume(r.mesh) - boxVolume)).toBeLessThan(1e-5 * boxVolume);
    }, 120_000);

    it('makes the union when the torus reaches further past the box', async () => {
        const r = meshUnion(box(), await grazingTorus(1e-4), OPTIONS);
        expect(r.ok).toBe(true);
        if (r.ok) expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);
});

describe('a short edge counts only on the other solid', () => {
    it('the pushed torus against the box it grazes, and against a box clear of it', async () => {
        const torus = await grazingTorus(1.5e-6);
        expect(subToleranceEdgeOn(torus, box())).toBe(true);
        // An imported part's short edges away from the cut say nothing of why a Boolean failed (ABC 00068663).
        const clear = new HalfEdgeMesh();
        addCuboidShell(clear, { min: new Vector3(-3, -3, 0), max: new Vector3(-2, -2, 1) });
        expect(subToleranceEdgeOn(torus, clear)).toBe(false);
    }, 60_000);
});
