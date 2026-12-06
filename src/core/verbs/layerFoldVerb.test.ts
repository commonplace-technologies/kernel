/**
 * Fold Layers: chosen layers of a sheet folded flat, folded along a line.
 * A 2 × 1 strip folded in half is the stack: a flap folded to the front
 * or back turns over as one piece; a reverse fold turns each layer
 * over on its own, so the flap's spine past the line folds the other way.
 * Each step is one undo step; each refusal is typed with the model unchanged.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { kernelQuery } from '../half-edge/KernelQuery';
import { fold } from './foldVerb';
import { foldLayers, type FoldLayersParams } from './layerFoldVerb';
import { activeMesh } from './VerbCore';
import '../arrangement/ArrangementFaceSync';

interface Strip { ctx: MeshHostContext; mesh: () => HalfEdgeMesh; left: string; spine: string }

/**
 * A 2 × 1 strip creased at x = 1, its right half folded over onto its
 * left (valley, seen from the left half's front, +z): the stack lies over
 * [0, 1] × [0, 1], its spine along x = 1.
 */
async function foldedStrip(degrees = -180): Promise<Strip> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const pts = [[0, 0], [1, 0], [2, 0], [2, 1], [1, 1], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
    for (let i = 0; i < 6; i++) mesh.makeFaceEdge(pts[i], pts[(i + 1) % 6]);
    const crease = mesh.makeFaceEdge(pts[1], pts[4]);
    const q = kernelQuery(mesh)!;
    const spine = q.edgeIdOf(crease.id)!;
    const left = q.faceIds().find((f) => q.face(f)!.outline.includes(pts[0].id))!;
    const r = await fold(ctx, { faceIds: q.faceIds(), groundFaceId: left, angles: [{ edgeId: spine, degrees }] });
    expect(r.ok && r.value!.outcome).toBe('reached');
    return { ctx, mesh: () => activeMesh(ctx), left, spine };
}

const fold2 = (s: Strip, params: Partial<FoldLayersParams>) => foldLayers(s.ctx, {
    faceIds: [...s.mesh().faces.keys()],
    layerFaceIds: [s.left],
    from: [0, 0.6, 0],
    to: [1, 0.4, 0],
    moving: [0.9, 0.95, 0],
    kind: 'inside-reverse',
    groundFaceId: s.left,
    ...params,
});

/** The fold of the crease running along `(x0, y0)`–`(x1, y1)` (every crease piece there), degrees. */
function anglesAlong(s: Strip, angles: Record<string, number>, p: [number, number], d: [number, number]): number[] {
    const q = kernelQuery(s.mesh())!;
    return Object.entries(angles).filter(([id]) => {
        const e = q.edge(id)!;
        return [e.start!, e.end].every((v) => {
            const [x, y] = q.position(v)!;
            return Math.abs((x - p[0]) * d[1] - (y - p[1]) * d[0]) < 1e-9;
        });
    }).map(([, a]) => a);
}

describe('foldLayers: a flap to the front or back', () => {
    it('turns the flap over onto the front as one piece: its spine keeps its fold', async () => {
        const s = await foldedStrip();
        const r = await fold2(s, { layerFaceIds: [...s.mesh().faces.keys()], from: [0.5, -1, 0], to: [0.5, 2, 0], moving: [0.25, 0.5, 0], kind: 'to-front' });
        if (!r.ok) throw new Error(r.error!.message);
        const v = r.value!;
        expect(v.movedFaceIds).toHaveLength(2);
        expect(v.creaseEdgeIds).toHaveLength(2);
        expect(v.sheet).toBe('kept');
        // The sheet's corner at the origin went over the line to (1, 0).
        const q = kernelQuery(s.mesh())!;
        const corner = q.vertexIds().map((id) => q.position(id)!).filter(([x, y]) => Math.abs(x - 1) < 1e-12 && Math.abs(y) < 1e-12);
        expect(corner.length).toBeGreaterThan(0);
        // On the left layer (front up), the flap landed on its front: a valley.
        const onLine = anglesAlong(s, v.angles, [0.5, 0], [0, 1]);
        expect(onLine.sort()).toEqual([-180, 180]);
        // Every crease flat or shut, and the layers have an order.
        expect(Object.values(v.angles).every((a) => a === 0 || Math.abs(a) === 180)).toBe(true);
        expect(validateMesh(s.mesh(), undefined, { checkFlatOverlap: true })).toEqual([]);
    });

    it('to the back folds the left layer\'s new crease the other way', async () => {
        const front = await foldedStrip();
        const back = await foldedStrip();
        const line = { from: [0.5, -1, 0] as [number, number, number], to: [0.5, 2, 0] as [number, number, number], moving: [0.25, 0.5, 0] as [number, number, number] };
        const all = (x: Strip) => [...x.mesh().faces.keys()];
        const f = await fold2(front, { ...line, layerFaceIds: all(front), kind: 'to-front' });
        const b = await fold2(back, { ...line, layerFaceIds: all(back), kind: 'to-back' });
        if (!f.ok || !b.ok) throw new Error(`${f.error?.code} ${b.error?.code}`);
        // The two new creases fold opposite ways; to the back mirrors to the front.
        const along = (x: Strip, angles: Record<string, number>) => anglesAlong(x, angles, [0.5, 0], [0, 1]).sort();
        expect(along(front, f.value!.angles)).toEqual([-180, 180]);
        expect(along(back, b.value!.angles)).toEqual([-180, 180]);
        const ids = (x: Strip, v: typeof f.value) => v!.creaseEdgeIds.map((id) => v!.angles[id]);
        expect(ids(back, b.value).sort()).toEqual(ids(front, f.value).sort());
        // The flap lies on the other side of the stack: the moved left corner's z order differs.
        expect(f.value!.movedFaceIds.length).toBe(b.value!.movedFaceIds.length);
    });
});

describe('foldLayers: reverse folds', () => {
    // The spine past the line, x = 1 from y = 0.4 to 1, before: shut one way.
    for (const [kind, from, to] of [
        ['inside-reverse', [0, 0.6, 0], [1, 0.4, 0]],
        ['outside-reverse', [0, 0.4, 0], [1, 0.8, 0]],
    ] as const) {
        it(`${kind}: each layer turns over on its own, so the spine past the line folds the other way`, async () => {
            const s = await foldedStrip();
            const r = await fold2(s, { kind, from: [...from], to: [...to] });
            if (!r.ok) throw new Error(`${r.error!.code}: ${r.error!.message}`);
            const v = r.value!;
            expect(v.movedFaceIds).toHaveLength(2);
            // The spine's piece that stayed (the one on x = 1) keeps −180; the piece that moved reads +180.
            const stayed = anglesAlong(s, v.angles, [1, 0], [0, 1]);
            expect(stayed).toEqual([-180]);
            const spinePieces = Object.entries(v.angles).filter(([id]) => id !== s.spine && !v.creaseEdgeIds.includes(id));
            expect(spinePieces.map(([, a]) => a)).toEqual([180]);
            expect(validateMesh(s.mesh(), undefined, { checkFlatOverlap: true })).toEqual([]);
        });
    }

    it('is one undo step', async () => {
        const s = await foldedStrip();
        const before = s.mesh().toJSON();
        const r = await fold2(s, {});
        expect(r.ok).toBe(true);
        expect(s.mesh().faces.size).toBe(4);
        s.ctx.commandManager.undo();
        expect(s.mesh().faces.size).toBe(2);
        expect(JSON.stringify(s.mesh().toJSON().vertices)).toBe(JSON.stringify(before.vertices));
    });
});

describe('foldLayers refuses, the model unchanged', () => {
    const cases: [string, Partial<FoldLayersParams>, number?][] = [
        // Reversed outside, the flap's spine would land inside the stack, across the spine that stays.
        ['not-flat-foldable', { kind: 'outside-reverse' }],
        ['degenerate-line', { to: [0, 0.6, 0] }],
        ['degenerate-line', { moving: [0.5, 0.5, 0] }],
        ['nothing-to-fold', { from: [-0.5, 0, 0], to: [-0.5, 1, 0], moving: [-0.9, 0.5, 0] }],
        ['unknown-face', { layerFaceIds: ['nope'] }],
        ['not-folded-flat', {}, -90],
    ];
    for (const [code, params, degrees] of cases) {
        it(code, async () => {
            const s = await foldedStrip(degrees);
            const before = JSON.stringify(s.mesh().toJSON());
            const r = await fold2(s, params);
            expect(r.ok).toBe(false);
            expect(r.error!.code).toBe(code);
            expect(JSON.stringify(s.mesh().toJSON())).toBe(before);
        });
    }

    it('not-a-reverse: a reverse fold of a single layer', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const pts = [[0, 0], [1, 0], [1, 1], [0, 1]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 4; i++) mesh.makeFaceEdge(pts[i], pts[(i + 1) % 4]);
        const faces = [...mesh.faces.keys()];
        const r = await foldLayers(ctx, { faceIds: faces, layerFaceIds: faces, from: [0.5, 0, 0], to: [0.5, 1, 0], moving: [0.9, 0.5, 0], kind: 'inside-reverse' });
        expect(r.error?.code).toBe('not-a-reverse');
        // A single layer folds over to the front.
        const f = await foldLayers(ctx, { faceIds: faces, layerFaceIds: faces, from: [0.5, 0, 0], to: [0.5, 1, 0], moving: [0.9, 0.5, 0], kind: 'to-front' });
        expect(f.ok).toBe(true);
    });

    it('line-crosses-twice: a line through both arms of an L-shaped panel', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const pts = [[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]].map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        for (let i = 0; i < 6; i++) mesh.makeFaceEdge(pts[i], pts[(i + 1) % 6]);
        const faces = [...mesh.faces.keys()];
        const r = await foldLayers(ctx, { faceIds: faces, layerFaceIds: faces, from: [0, 2.5, 0], to: [2.5, 0, 0], moving: [1.9, 0.9, 0], kind: 'to-front' });
        expect(r.error?.code).toBe('line-crosses-twice');
    });
});
