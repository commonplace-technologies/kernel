/**
 * Loft's refusals no other test produced (testing audit 2027-01-01,
 * lane F), through the public API.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, loadModel, loft, query, saveModel } from '@commonplace-technologies/kernel';
import { refuses, twoCornerFace } from './refusal';

beforeAll(async () => { await loadKernel(); });

type P = readonly [number, number, number];
const square = (z: number, s = 1, c = 0): [P, P, P, P] => [[c - s, c - s, z], [c + s, c - s, z], [c + s, c + s, z], [c - s, c + s, z]];

/** The face whose outline holds the point `p` as a corner. */
function faceAt(model: Model, p: P): string {
    const q = query(model);
    const id = q.faceIds().find((f) => q.face(f)!.outline.some((v) => {
        const at = q.position(v)!;
        return Math.hypot(at[0] - p[0], at[1] - p[1], at[2] - p[2]) < 1e-9;
    }));
    if (!id) throw new Error(`no face has a corner at ${p}`);
    return id;
}

/** The vertex at `p`. */
function vertexAt(model: Model, p: P): string {
    const q = query(model);
    const id = q.vertexIds().find((v) => {
        const at = q.position(v)!;
        return Math.hypot(at[0] - p[0], at[1] - p[1], at[2] - p[2]) < 1e-9;
    });
    if (!id) throw new Error(`no vertex at ${p}`);
    return id;
}

/** The curve where two walls meet, along x = y = -1 from z = 0 to 4: the walls x = -1 and y = -1. */
const seg = (a: P, b: P) => ({ type: 'segment', a, b });
const WALLS_MEET = {
    type: 'surface-intersection',
    surfaces: [
        { railA: seg([-1, -3, 0], [-1, 3, 0]), railB: seg([-1, -3, 4], [-1, 3, 4]) },
        { railA: seg([-3, -1, 0], [3, -1, 0]), railB: seg([-3, -1, 4], [3, -1, 4]) },
    ],
    nodes: [[1 / 3, 0, 1 / 3, 0], [1 / 3, 1, 1 / 3, 1]],
    hold: [],
};

describe('loft', () => {
    it('inner-loops: a source face with a hole', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: square(0, 2) });
        await draw.rectangle(model, { corners: square(0, 0.5) });
        await draw.rectangle(model, { corners: square(3, 2) });
        const source = faceAt(model, [-2, -2, 0]);
        expect(query(model).face(source)!.holes.length).toBe(1);
        await refuses(model, 'inner-loops', (m) => loft(m, { sourceFaceId: source, targetFaceIds: [faceAt(m, [-2, -2, 3])] }));
    });

    it('chain-curved: a chain of three profiles, one of them a disc', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: square(0) });
        await draw.circle(model, { center: [0, 0, 3], radius: 1, normal: [0, 0, 1] });
        await draw.rectangle(model, { corners: square(6) });
        const disc = query(model).faceIds().find((f) => query(model).face(f)!.outline.length < 3)!;
        expect(disc).toBeDefined();
        await refuses(model, 'chain-curved', (m) => loft(m, { sourceFaceId: faceAt(m, [-1, -1, 0]), targetFaceIds: [disc, faceAt(m, [-1, -1, 6])] }));
    });

    it('rails-share-corner: two rails from one corner of the source', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: square(0) });
        await draw.rectangle(model, { corners: square(4) });
        const a = await draw.line(model, { points: [[-1, -1, 0], [-1.5, -1.5, 2], [-1, -1, 4]] });
        const b = await draw.line(model, { points: [[-1, -1, 0], [-0.5, -1.5, 2], [1, -1, 4]] });
        expect(a.ok && b.ok).toBe(true);
        await refuses(model, 'rails-share-corner', (m) => loft(m, {
            sourceFaceId: faceAt(m, [-1, -1, 0]), targetFaceIds: [faceAt(m, [-1, -1, 4])],
            railEdgeIds: [a.value!.halfEdgeIds[0], b.value!.halfEdgeIds[0]],
        }));
    });

    it('rail-curve-kind: a rail that is the curve where two surfaces meet, as a loaded file can hold', async () => {
        const drawn = new Model();
        await draw.rectangle(drawn, { corners: square(0) });
        await draw.rectangle(drawn, { corners: square(4) });
        const rail = await draw.line(drawn, { points: [[-1, -1, 0], [-1, -1, 4]] });
        const doc = saveModel(drawn) as unknown as { mesh: { halfEdges: { id: string; twin: string; curve: unknown }[] } };
        const ids = new Set([rail.value!.halfEdgeIds[0]]);
        for (const h of doc.mesh.halfEdges) if (ids.has(h.id) || ids.has(h.twin)) h.curve = WALLS_MEET;
        const loaded = loadModel(doc);
        if (!loaded.ok) throw new Error(`load refused: ${JSON.stringify(loaded).slice(0, 300)}`);
        const m = loaded.model;
        expect(vertexAt(m, [-1, -1, 4])).toBeDefined();
        await refuses(m, 'rail-curve-kind', (mm) => loft(mm, {
            sourceFaceId: faceAt(mm, [-1, -1, 0]), targetFaceIds: [faceAt(mm, [-1, -1, 4])], railEdgeIds: [rail.value!.halfEdgeIds[0]],
        }));
    });

    it('too-few-corners: a source face of two straight edges, as a loaded file can hold', async () => {
        const { model, faceId } = await twoCornerFace();
        await draw.rectangle(model, { corners: square(4) });
        await refuses(model, 'too-few-corners', (m) => loft(m, { sourceFaceId: faceId, targetFaceIds: [faceAt(m, [-1, -1, 4])] }));
    });

    it('curved-unpaired: a square lofted to a disc', async () => {
        const model = new Model();
        await draw.rectangle(model, { corners: square(0) });
        await draw.circle(model, { center: [0, 0, 3], radius: 1, normal: [0, 0, 1] });
        const disc = query(model).faceIds().find((f) => query(model).face(f)!.outline.length < 3)!;
        await refuses(model, 'curved-unpaired', (m) => loft(m, { sourceFaceId: faceAt(m, [-1, -1, 0]), targetFaceIds: [disc] }));
    });
});
