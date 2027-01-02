import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { draw, erase, meshVerbContext, offset } from '../kernelApi';
import { BecameChain, chainBecame } from './BecameSince';
import { diffSavedModels } from './ModelDiff';
import type { FaceBecame, VerbBecame } from './VerbBecame';
import '../arrangement/ArrangementFaceSync';

const BOX = { base: { kind: 'rectangle' as const, corners: [[0, 0, 0], [2, 0, 0], [2, 1, 0], [0, 1, 0]] as [[number, number, number], [number, number, number], [number, number, number], [number, number, number]] }, height: 3 };

const faces = (lines: readonly FaceBecame[]) => [...lines].map((l) => `${l.kind} ${l.face} <- ${l.from.join(',')}`).sort();
const edit = (f: VerbBecame['faces'], b: VerbBecame['bodies'] = []): VerbBecame => ({ faces: f, halfEdges: [], vertices: [], bodies: b });

describe('chaining became (pure)', () => {
    it('a piece cut from a piece is a piece of the first face', () => {
        const out = chainBecame([
            edit([{ face: 'top', kind: 'kept', from: ['top'] }, { face: 'p1', kind: 'split', from: ['top'] }]),
            edit([{ face: 'p1', kind: 'kept', from: ['p1'] }, { face: 'p2', kind: 'split', from: ['p1'] }]),
        ]);
        expect(faces(out.faces)).toEqual(['kept top <- top', 'split p1 <- top', 'split p2 <- top']);
    });

    it('a cut erased again leaves the face kept, and the piece has no line', () => {
        const out = chainBecame([
            edit([{ face: 'top', kind: 'kept', from: ['top'] }, { face: 'p1', kind: 'split', from: ['top'] }]),
            edit([{ face: 'top', kind: 'merged', from: ['top', 'p1'] }]),
        ]);
        expect(faces(out.faces)).toEqual(['kept top <- top']);
    });

    it('a face made and then removed has no line; a face from before removed is removed', () => {
        const out = chainBecame([
            edit([{ face: 'new', kind: 'made', from: [] }, { face: 'old', kind: 'removed', from: [] }]),
            edit([{ face: 'new', kind: 'removed', from: [] }]),
        ]);
        expect(faces(out.faces)).toEqual(['removed old <- ']);
    });

    it('a face made from faces keeps them as what it was built from, through later cuts', () => {
        const out = chainBecame([
            edit([{ face: 'wall', kind: 'made', from: ['top'] }, { face: 'top', kind: 'kept', from: ['top'] }]),
            edit([{ face: 'wall', kind: 'kept', from: ['wall'] }, { face: 'w2', kind: 'split', from: ['wall'] }]),
        ]);
        expect(faces(out.faces)).toEqual(['kept top <- top', 'made w2 <- top', 'made wall <- top']);
    });

    it('two faces merged, then the survivor cut, read as merged and a piece of both', () => {
        const out = chainBecame([
            edit([{ face: 'a', kind: 'merged', from: ['a', 'b'] }]),
            edit([{ face: 'a', kind: 'kept', from: ['a'] }, { face: 'c', kind: 'split', from: ['a'] }]),
        ]);
        expect(faces(out.faces)).toEqual(['merged a <- a,b', 'merged c <- a,b']);
    });

    it('a body that goes on under a new id stays kept across edits', () => {
        const out = chainBecame([
            edit([], [{ body: 'b2', kind: 'kept', from: ['b1'] }]),
            edit([], [{ body: 'b3', kind: 'kept', from: ['b2'] }]),
        ]);
        expect(out.bodies).toEqual([{ body: 'b3', kind: 'kept', from: ['b1'] }]);
    });

    it('a piece of another solid keeps saying so', () => {
        const out = chainBecame([
            edit([{ face: 'q', kind: 'split', from: ['other'], fromOther: ['other'] }]),
            edit([{ face: 'q', kind: 'kept', from: ['q'] }, { face: 'r', kind: 'split', from: ['q'] }]),
        ]);
        expect(out.faces).toContainEqual({ face: 'r', kind: 'split', from: ['other'], fromOther: ['other'] });
        expect(out.faces.some((l) => l.kind === 'removed')).toBe(false);
    });

    it('a chain copied goes on apart from its source', () => {
        const a = new BecameChain().add(edit([{ face: 'p', kind: 'split', from: ['top'] }]));
        const b = new BecameChain(a).add(edit([{ face: 'p', kind: 'removed', from: [] }]));
        expect(faces(a.read().faces)).toEqual(['split p <- top']);
        expect(faces(b.read().faces)).toEqual([]);
    });
});

describe('a history keeps what became of the model since its base', () => {
    async function boxWithHistory() {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, BOX);
        ctx.commandManager.markBecameBase(mesh);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!.id;
        return { mesh, ctx, top };
    }
    const lineAcrossTop = (x: number) => ({ points: [[x, 0, 3], [x, 1, 3]] as [number, number, number][] });

    it('chains two cuts, and undo and redo take the last out and put it back', async () => {
        const { mesh, ctx, top } = await boxWithHistory();
        const first = await draw.line(ctx, lineAcrossTop(1));
        const second = await draw.line(ctx, lineAcrossTop(0.5));
        expect(first.ok && second.ok).toBe(true);
        const both = ctx.commandManager.becameSince(mesh);
        expect(both.untracked).toBe(false);
        const pieces = both.became.faces.filter((l) => l.kind === 'split');
        expect(pieces).toHaveLength(2);
        for (const p of pieces) expect(p.from).toEqual([top]);
        expect(both.became.faces).toContainEqual({ face: top, kind: 'kept', from: [top] });

        ctx.commandManager.undo();
        expect(ctx.commandManager.becameSince(mesh).became.faces.filter((l) => l.kind === 'split')).toHaveLength(1);
        ctx.commandManager.redo();
        expect(ctx.commandManager.becameSince(mesh).became).toEqual(both.became);
    });

    it('a cut erased again reads as no change to the top', async () => {
        const { mesh, ctx, top } = await boxWithHistory();
        const line = await draw.line(ctx, lineAcrossTop(1));
        const edge = [...mesh.halfEdges.values()].find((h) => line.created.halfEdges.includes(h.id) && h.face !== null
            && Math.abs(h.vertex.position.x - 1) < 1e-9 && Math.abs(h.twin!.vertex.position.x - 1) < 1e-9)!;
        const erased = await erase(ctx, { entityIds: [edge.id] });
        expect(erased.ok).toBe(true);
        const since = ctx.commandManager.becameSince(mesh).became;
        expect(since.faces.filter((l) => l.face === top || l.from.includes(top)).map((l) => l.kind)).toEqual(['kept']);
    });

    it('undone past the base and edited anew, says it is incomplete', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, BOX);
        ctx.commandManager.markBecameBase(mesh);
        ctx.commandManager.undo();
        expect(ctx.commandManager.becameSince(mesh).untracked).toBe(true);
        await draw.line(ctx, { points: [[5, 0, 0], [6, 0, 0]] });
        expect(ctx.commandManager.becameSince(mesh).untracked).toBe(true);
        ctx.commandManager.markBecameBase(mesh);
        expect(ctx.commandManager.becameSince(mesh)).toEqual({ became: { faces: [], halfEdges: [], vertices: [], bodies: [] }, untracked: false });
    });

    it('steps that fall off the undo stack stay in the chain', async () => {
        const mesh = new HalfEdgeMesh();
        const { MeshHistory } = await import('../commands/MeshHistory');
        const ctx = meshVerbContext(mesh, new MeshHistory({ maxStackSize: 1 }));
        await draw.cuboid(ctx, BOX);
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!.id;
        await draw.line(ctx, lineAcrossTop(1));
        await draw.line(ctx, lineAcrossTop(0.5));
        const since = ctx.commandManager.becameSince(mesh);
        expect(since.untracked).toBe(false);
        // From an empty model, every face is made: the cuts are pieces of nothing from before.
        expect(since.became.faces.every((l) => l.kind === 'made')).toBe(true);
        expect(since.became.faces.some((l) => l.face === top)).toBe(true);
    });
});

describe('a diff of two saves of one model', () => {
    it('reads the pieces cut from the top as made from ids alone, and as split with the chain', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, BOX);
        ctx.commandManager.markBecameBase(mesh);
        const before = mesh.toJSON() as never;
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!.id;
        await draw.line(ctx, { points: [[1, 0, 3], [1, 1, 3]] });
        const after = mesh.toJSON() as never;

        const plain = diffSavedModels(before, after);
        expect(plain.origins).toBe('ids');
        expect(plain.became.faces).toContainEqual({ face: top, kind: 'kept', from: [top] });
        const piece = plain.became.faces.find((l) => l.kind === 'made')!;
        expect(piece).toBeDefined();

        const recorded = diffSavedModels(before, after, ctx.commandManager.becameSince(mesh).became);
        expect(recorded.origins).toBe('recorded');
        expect(recorded.became.faces).toContainEqual({ face: piece.face, kind: 'split', from: [top] });
        expect(recorded.became.faces.some((l) => l.kind === 'made' || l.kind === 'removed')).toBe(false);
    });

    it('a push reads the pushed face and its neighbors as kept, and nothing else', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        await draw.cuboid(ctx, BOX);
        const before = mesh.toJSON() as never;
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 3) < 1e-9))!.id;
        const bottom = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z) < 1e-9))!.id;
        expect((await offset(ctx, { mode: 'push', faceIds: [top], distance: 1 })).ok).toBe(true);
        const diff = diffSavedModels(before, mesh.toJSON() as never);
        const kept = diff.became.faces.filter((l) => l.kind === 'kept').map((l) => l.face);
        expect(kept).toContain(top);
        expect(kept).not.toContain(bottom);
        expect(kept).toHaveLength(5);
        expect(diff.became.faces.every((l) => l.kind === 'kept')).toBe(true);
    });

    it('two equal saves differ in nothing', async () => {
        const mesh = new HalfEdgeMesh();
        await draw.cuboid(meshVerbContext(mesh), BOX);
        const json = mesh.toJSON() as never;
        expect(diffSavedModels(json, json).became).toEqual({ faces: [], halfEdges: [], vertices: [], bodies: [] });
    });
});
