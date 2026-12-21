/**
 * ADR-036 — a coplanar RESIDUAL piece is clipped by the opposing tree, not
 * judged whole by its centroid.
 *
 * `classifyPolygonAgainstBspTree` stops a polygon at the first tree node
 * whose plane it lies in and hands it to the coplanar resolver as it
 * arrived: clipped by the nodes ABOVE that node, by nothing below it. The
 * resolver then gave each residual piece (the part overlapping no opposing
 * face on that plane) ONE in/out answer, from its centroid.
 *
 * That is wrong whenever the opposing solid's boundary crosses the piece
 * further down the tree. The case here: a solid with a notch, and a cutter
 * whose wall is flush with a notch jamb's PLANE but sits on the far side of
 * the solid, running out through its outer wall. When the jamb is the
 * tree's root splitter, the cutter's wall triangles arrive whole; one of
 * them straddles the outer wall and was kept or dropped entire, leaving a
 * hole (`open-result`). Whether the jamb comes first is only the operand's
 * face ORDER (`buildBspTree` splits on the first polygon), so the same two
 * solids succeeded or failed by how they happened to be stored.
 *
 * The tests force every order.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { validateMesh, computeEulerPoincareCounts, computeSignedVolume } from '../half-edge/MeshValidator';
import { buildBspTree, type BspPolygon } from './BspTree';
import { recombine, type BooleanOp } from './Recombine';
import { tessellateMeshForBsp } from './TessellationGateway';
import { assembleBrep } from './AssembleBrep';
import { meshDifference } from './MeshBoolean';

function box(min: [number, number, number], max: [number, number, number]): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min: new Vector3(...min), max: new Vector3(...max) });
    return m;
}

/** A 10 × 10 × 8 block with a notch down through its top on the +y side:
 * jambs on the planes x = ±1.5. */
function notchedBlock(): HalfEdgeMesh {
    const r = meshDifference(box([-5, -5, 0], [5, 5, 8]), box([-1.5, 3, 4.8], [1.5, 7, 10]));
    if (!r.ok) throw new Error('fixture: the first notch failed');
    return r.mesh;
}
const NOTCH_VOLUME = 3 * 2 * 3.2;

/** The second cutter: on the −y side, its walls on the SAME planes x = ±1.5,
 * running out through the block's y = −5 wall and its top. */
const SECOND: [[number, number, number], [number, number, number]] = [[-1.5, -7, 5.6], [1.5, -3, 10.4]];
const SECOND_VOLUME = 3 * 2 * 2.4;

/** Run the Boolean with operand A's polygons rotated so `first` leads —
 * i.e. with that polygon's plane as A's root splitter. */
function runWithRoot(polysA: readonly BspPolygon[], polysB: readonly BspPolygon[], first: number, op: BooleanOp) {
    const a = [...polysA.slice(first), ...polysA.slice(0, first)];
    const tris = recombine(a, polysB, buildBspTree(a)!, buildBspTree(polysB)!, op);
    return assembleBrep(tris);
}

describe('ADR-036 — a coplanar residual is clipped by the opposing tree', () => {
    it('difference: every splitter order gives the same closed solid', () => {
        const a = notchedBlock();
        const b = box(...SECOND);
        const pa = tessellateMeshForBsp(a, 'A');
        const pb = tessellateMeshForBsp(b, 'B');
        const want = 800 - NOTCH_VOLUME - SECOND_VOLUME;
        const failures: string[] = [];
        let jambRoots = 0;
        for (let i = 0; i < pa.length; i++) {
            const onJambPlane = pa[i].vertices.every((v) => Math.abs(Math.abs(v.x) - 1.5) < 1e-9);
            if (onJambPlane) jambRoots++;
            const mesh = runWithRoot(pa, pb, i, 'difference');
            const errors = validateMesh(mesh, '+1', { expectClosed: true });
            const volume = computeSignedVolume(mesh);
            if (errors.length > 0 || Math.abs(volume - want) > 1e-6) {
                failures.push(`root ${i}${onJambPlane ? ' (a jamb)' : ''}: ${errors[0] ?? `volume ${volume}`}`);
            }
        }
        // The fixture does put a jamb at the root for some orders.
        expect(jambRoots).toBeGreaterThanOrEqual(4);
        expect(failures).toEqual([]);
    });

    it('union and intersection hold under every order too', () => {
        const a = notchedBlock();
        const b = box(...SECOND);
        const pa = tessellateMeshForBsp(a, 'A');
        const pb = tessellateMeshForBsp(b, 'B');
        // B ∩ A: the part of the cutter inside the block.
        const inside = SECOND_VOLUME;
        const blockVolume = 800 - NOTCH_VOLUME;
        const cutterVolume = 3 * 4 * 4.8;
        const wants: Array<[BooleanOp, number]> = [
            ['intersection', inside],
            ['union', blockVolume + cutterVolume - inside],
        ];
        for (const [op, want] of wants) {
            const failures: string[] = [];
            for (let i = 0; i < pa.length; i++) {
                const mesh = runWithRoot(pa, pb, i, op);
                const errors = validateMesh(mesh, '+1', { expectClosed: true });
                const volume = computeSignedVolume(mesh);
                if (errors.length > 0 || Math.abs(volume - want) > 1e-6) {
                    failures.push(`${op}, root ${i}: ${errors[0] ?? `volume ${volume}`}`);
                }
            }
            expect(failures).toEqual([]);
        }
    });

    it('the stored order succeeds through meshDifference, with the merged faces', () => {
        const cut = meshDifference(notchedBlock(), box(...SECOND));
        expect(cut.ok).toBe(true);
        if (!cut.ok) return;
        expect(validateMesh(cut.mesh, '+1', { expectClosed: true })).toEqual([]);
        const { C, G } = computeEulerPoincareCounts(cut.mesh);
        expect([C, G]).toEqual([1, 0]);
        expect(computeSignedVolume(cut.mesh)).toBeCloseTo(800 - NOTCH_VOLUME - SECOND_VOLUME, 9);
    });

    it('control: a cutter sharing no plane with the notch is unaffected by order', () => {
        const a = notchedBlock();
        const b = box([-1.4, -7, 5.6], [1.3, -3, 10.4]);
        const pa = tessellateMeshForBsp(a, 'A');
        const pb = tessellateMeshForBsp(b, 'B');
        const want = 800 - NOTCH_VOLUME - 2.7 * 2 * 2.4;
        for (let i = 0; i < pa.length; i++) {
            const mesh = runWithRoot(pa, pb, i, 'difference');
            expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(mesh)).toBeCloseTo(want, 6);
        }
    });
});
