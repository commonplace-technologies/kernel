/**
 * DeepCAD 0041-00410721 (the public DeepCAD corpus):
 * six prisms of one sketch joined by Bake Union. Two exact-Boolean faults
 * stopped the join, each pinned here on the prisms that showed it.
 *
 * 1. The `on` sense of a coplanar contact was read one step off the
 *    contact, sized from the piece's own clearance. Beside a sliver of the
 *    other solid (a quarter disc's wall 0.9 mm below the line it shares
 *    with the next prism) the step landed outside both solids and read
 *    `same` for an opposed contact: A ∪ B refused (`unbalanced-seam`) and
 *    B ∪ A did not. Fixed (the sense is read from steps both ways
 *    that cross both solids' boundaries); pinned here on 0041's prisms.
 * 2. The heal's coplanar merge left a seam as a wire lying in the merged
 *    top and bottom faces: three prisms meet at the center of an arc, and
 *    the edge two of them share stayed, from the outline to the center,
 *    once the merge had taken the other two. The carve of that top face
 *    then refused (`imprint:unpartnered`). The heal now takes such wires
 *    away.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { isDetachedWire } from '../half-edge/VertexRing';
import { drawArc } from '../verbs/arcVerb';
import { loadKernel } from '../kernelLoad';
import { drawPolyline } from '../verbs/lineVerb';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

type XY = [number, number];
/** An arc from `from` to `to` about `centre`, counterclockwise when `ccw`. */
type Piece = { line: [XY, XY] } | { arc: { centre: XY; from: XY; to: XY; ccw: boolean } };

const MM = 1e-3;
const H = 25.4 * MM;

/** A prism of the closed outline `pieces` (in millimeters, z = 0 up by H), drawn and pushed by the verbs. */
async function prism(pieces: Piece[]): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh);
    const at = ([x, y]: XY): [number, number, number] => [x * MM, y * MM, 0];
    const through = ({ centre: [cx, cy], from, to, ccw }: { centre: XY; from: XY; to: XY; ccw: boolean }): XY => {
        const a0 = Math.atan2(from[1] - cy, from[0] - cx);
        let sweep = Math.atan2(to[1] - cy, to[0] - cx) - a0;
        if (ccw && sweep < 0) sweep += 2 * Math.PI;
        if (!ccw && sweep > 0) sweep -= 2 * Math.PI;
        const r = Math.hypot(from[0] - cx, from[1] - cy), m = a0 + sweep / 2;
        return [cx + r * Math.cos(m), cy + r * Math.sin(m)];
    };
    for (const p of pieces) {
        const r = 'line' in p
            ? await drawPolyline(ctx, { points: [at(p.line[0]), at(p.line[1])] })
            : await drawArc(ctx, { start: at(p.arc.from), through: at(through(p.arc)), end: at(p.arc.to) });
        expect(r.error ?? null).toBeNull();
    }
    expect(mesh.faces.size).toBe(1);
    const face = [...mesh.faces.values()][0];
    const pushed = await pushFaceVerb(ctx, { faceId: face.id, distance: H });
    expect(pushed.error ?? null).toBeNull();
    if (computeSignedVolume(mesh) < 0) throw new Error('the prism grew the wrong way');
    return mesh;
}

// The sketch's points (DeepCAD's, in millimeters).
const X0 = -37.74057, X1 = -46.7983, X2 = -31.92509, X3 = -4.26985, Y1 = -6.94426, Y2 = 28.68283;
const R_DISC = 8.15196;

/** The quarter disc and its sliver below y = Y1 (profile JGC). */
const disc = (): Promise<HalfEdgeMesh> => prism([
    { line: [[0, 0], [R_DISC, 0]] },
    { arc: { centre: [0, 0], from: [R_DISC, 0], to: [X3, Y1], ccw: false } },
    { line: [[X3, Y1], [0, Y1]] },
    { line: [[0, Y1], [0, 0]] },
]);
/** The strip beside it, with a round end below y = Y1 (profile JGS). */
const strip = (): Promise<HalfEdgeMesh> => prism([
    { line: [[0, 0], [X0, 0]] },
    { line: [[X0, 0], [X1, 0]] },
    { arc: { centre: [X0, 0], from: [X1, 0], to: [X2, Y1], ccw: true } },
    { line: [[X2, Y1], [X3, Y1]] },
    { line: [[X3, Y1], [0, Y1]] },
    { line: [[0, Y1], [0, 0]] },
]);
const rect = (x0: number, x1: number): Promise<HalfEdgeMesh> => prism([
    { line: [[x0, 0], [x1, 0]] },
    { line: [[x1, 0], [x1, Y2]] },
    { line: [[x1, Y2], [x0, Y2]] },
    { line: [[x0, Y2], [x0, 0]] },
]);

function exactUnion(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'union'));
    if (r.kind !== 'exact') throw new Error(`refused: ${r.stage}:${r.reason}: ${r.message}`);
    expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    return r.mesh;
}

describe('DeepCAD 0041: exact union of prisms in one sketch', () => {
    beforeAll(async () => {
        await loadKernel();
    });

    it('a contact beside a sliver of the other solid reads opposed, so the union runs either way round', async () => {
        const [a, b] = [await strip(), await disc()];
        const sum = computeSignedVolume(a) + computeSignedVolume(b);
        for (const [x, y] of [[a, b], [b, a]]) {
            const u = exactUnion(x, y);
            expect(Math.abs(computeSignedVolume(u) - sum) / sum).toBeLessThan(1e-6);
        }
    });

    it('three prisms meeting at an arc\'s center join with no wire left on the merged faces', async () => {
        const left = await rect(X1, X0), mid = await rect(X0, 0), round = await strip();
        const sum = [left, mid, round].reduce((s, m) => s + computeSignedVolume(m), 0);
        const u = exactUnion(exactUnion(round, mid), left);
        expect([...u.halfEdges.values()].filter(isDetachedWire)).toEqual([]);
        expect(Math.abs(computeSignedVolume(u) - sum) / sum).toBeLessThan(1e-6);
        // The top and the bottom are one face each.
        const onPlane = (z: number) => [...u.faces.values()].filter((f) => u.getFaceVertices(f).every((v) => Math.abs(v.position.z - z) < 1e-12));
        const caps = [...onPlane(0), ...onPlane(H)];
        expect(caps).toHaveLength(2);
    });
});
