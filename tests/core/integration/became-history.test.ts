/**
 * `became` across more than one edit: chained, undone and redone, saved
 * and loaded, and across a Boolean's two operands (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/655).
 *
 * `became` is one edit's answer: what happened to each face and half-edge
 * that edit touched. It is not saved, and it says nothing of vertices. What a host can build on it, and what these
 * tests hold the kernel to:
 *
 * - chaining each edit's lines recovers every face's ancestry;
 * - undo gives every id back to the entity that had it, and redo gives
 *   back the ids the edit made, so a host's own table keyed by id stays
 *   right through both; an undone edit's ids are never drawn again;
 * - a Boolean's operands' ids stay apart in `from` when they are apart in
 *   the operands, and a face made from the second operand never takes an
 *   id of the first's, even when the second was loaded from a save of the
 *   first (then the two share ids, and `fromOther` says which operand
 *   an id in `from` names);
 * - save and load keep every id.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
    draw,
    erase,
    loadKernel,
    move,
    offset,
    subtract,
    transformEntities,
    unite,
    type FaceBecame,
} from '../../../packages/kernel/src/kernel/index';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { loadMesh, saveMesh } from '../../../packages/kernel/src/core/half-edge/MeshDocument';
import { meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type P = [number, number, number];

beforeAll(async () => {
    await loadKernel();
}, 120_000);

async function box(min: P, max: P, mesh = new HalfEdgeMesh()) {
    const ctx = meshVerbContext(mesh);
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const r = await draw.cuboid(ctx, { base: { shape: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] }, height: z1 - z0 });
    expect(r.ok).toBe(true);
    return { mesh, ctx };
}

const faceIds = (m: HalfEdgeMesh) => kernelQuery(m).faceIds();
const corners = (m: HalfEdgeMesh, id: string) => kernelQuery(m).face(id)!.outline.map((v) => kernelQuery(m).position(v)!);
const at = (m: HalfEdgeMesh, axis: 0 | 1 | 2, value: number) => faceIds(m).filter((id) => corners(m, id).every((p) => Math.abs(p[axis] - value) < 1e-9));
const saved = (m: HalfEdgeMesh) => JSON.stringify(saveMesh(m));

/**
 * A host's ancestry table, kept by chaining each edit's `became`: every
 * face now in the model, mapped to the faces of the first model it came
 * from.
 */
class Ancestry {
    readonly roots = new Map<string, ReadonlySet<string>>();
    constructor(ids: readonly string[]) { for (const id of ids) this.roots.set(id, new Set([id])); }
    apply(lines: readonly FaceBecame[]): void {
        const next = new Map<string, Set<string>>();
        for (const l of lines) {
            if (l.kind === 'removed') continue;
            const roots = new Set<string>();
            for (const from of l.from) for (const r of this.roots.get(from) ?? []) roots.add(r);
            next.set(l.face, roots);
        }
        for (const l of lines) if (l.kind === 'removed' || l.kind === 'merged') for (const from of l.from) if (from !== l.face) this.roots.delete(from);
        for (const l of lines) if (l.kind === 'removed') this.roots.delete(l.face);
        for (const [id, roots] of next) this.roots.set(id, roots);
    }
}

describe('became, chained: every face\'s ancestry is recoverable', () => {
    it('lines across a top, split again, then one erased: each face traces back to the faces it came from', async () => {
        const { mesh, ctx } = await box([0, 0, 0], [4, 4, 4]);
        const [top] = at(mesh, 2, 4);
        const sides = faceIds(mesh).filter((id) => id !== top);
        const ancestry = new Ancestry(faceIds(mesh));
        const steps = [
            () => draw.line(ctx, { points: [[2, 0, 4], [2, 4, 4]] }),
            () => draw.line(ctx, { points: [[0, 2, 4], [2, 2, 4]] }),
            () => draw.rectangle(ctx, { corners: [[2.5, 0.5, 4], [3.5, 0.5, 4], [3.5, 1.5, 4], [2.5, 1.5, 4]] }),
        ];
        for (const step of steps) {
            const r = await step();
            expect(r.ok).toBe(true);
            ancestry.apply(r.became.faces);
        }
        // Erase the first line: the faces either side of it merge.
        const q = kernelQuery(mesh);
        const firstLine = q.edgeIds().find((id) => {
            const e = q.edge(id)!;
            const [a, b] = [q.position(e.start!)!, q.position(e.end!)!];
            return a[0] === 2 && b[0] === 2 && a[2] === 4 && b[2] === 4 && Math.max(a[1], b[1]) === 4;
        })!;
        const erased = await erase(ctx, { entityIds: [firstLine] });
        expect(erased.ok).toBe(true);
        ancestry.apply(erased.became.faces);

        expect([...ancestry.roots.keys()].sort()).toEqual(faceIds(mesh).sort());
        for (const id of faceIds(mesh)) {
            const onTop = corners(mesh, id).every((p) => p[2] === 4);
            expect([...ancestry.roots.get(id)!], id).toEqual(onTop ? [top] : [id]);
        }
        for (const id of sides) expect(mesh.faces.has(id)).toBe(true);
    });

    it('a pocket pushed in, then pushed through: walls made, the floor removed, the rest kept', async () => {
        const { mesh, ctx } = await box([0, 0, 0], [4, 4, 4]);
        const ancestry = new Ancestry(faceIds(mesh));
        const rect = await draw.rectangle(ctx, { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
        ancestry.apply(rect.became.faces);
        const [floor] = rect.created.faces;
        const pocket = await offset(ctx, { mode: 'push', faceIds: [floor], distance: -1 });
        expect(pocket.ok).toBe(true);
        ancestry.apply(pocket.became.faces);
        const through = await offset(ctx, { mode: 'push', faceIds: [floor], distance: -3 });
        expect(through.ok).toBe(true);
        ancestry.apply(through.became.faces);
        expect([...ancestry.roots.keys()].sort()).toEqual(faceIds(mesh).sort());
        expect(mesh.faces.has(floor)).toBe(false);
    });
});

describe('became across undo and redo: ids go back to their owners', () => {
    it('undo restores every id with its geometry; redo restores the ids the edit made; neither reuses an id', async () => {
        const { mesh, ctx } = await box([0, 0, 0], [4, 4, 4]);
        const [top] = at(mesh, 2, 4);
        // A host's own table, keyed by face id.
        const host = new Map(faceIds(mesh).map((id) => [id, JSON.stringify(corners(mesh, id))]));
        const before = saved(mesh);
        const r = await draw.line(ctx, { points: [[2, 0, 4], [2, 4, 4]] });
        expect(r.ok).toBe(true);
        const [part] = r.created.faces;
        expect(r.became.faces.map((l) => l.kind).sort()).toEqual(['kept', 'split']);
        const after = saved(mesh);
        const partCorners = JSON.stringify(corners(mesh, part));

        expect(ctx.commandManager.undo()).toBe(true);
        expect(saved(mesh)).toBe(before);
        for (const [id, shape] of host) expect(JSON.stringify(corners(mesh, id)), id).toBe(shape);
        expect(mesh.faces.has(part)).toBe(false);

        expect(ctx.commandManager.redo()).toBe(true);
        expect(saved(mesh)).toBe(after);
        expect(JSON.stringify(corners(mesh, part))).toBe(partCorners);
        expect(mesh.faces.has(top)).toBe(true);

        // Undo, then a different edit: the undone edit's ids are not drawn again,
        // so a host that still holds `part` cannot mistake a new face for it.
        const made = new Set([...r.created.faces, ...r.created.halfEdges, ...r.created.vertices]);
        expect(ctx.commandManager.undo()).toBe(true);
        const other = await draw.line(ctx, { points: [[0, 2, 4], [4, 2, 4]] });
        expect(other.ok).toBe(true);
        for (const id of [...other.created.faces, ...other.created.halfEdges, ...other.created.vertices]) expect(made.has(id), id).toBe(false);
    });

    it('a Boolean undone and redone: both operands\' ids back where they were', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = await box([2, 2, 0], [6, 6, 4]);
        const before = saved(a.mesh), otherBefore = saved(b.mesh);
        const r = await unite(a.ctx, { other: b.mesh });
        expect(r.ok).toBe(true);
        const after = saved(a.mesh);
        expect(a.ctx.commandManager.undo()).toBe(true);
        expect(saved(a.mesh)).toBe(before);
        expect(saved(b.mesh)).toBe(otherBefore);
        expect(a.ctx.commandManager.redo()).toBe(true);
        expect(saved(a.mesh)).toBe(after);
    });
});

describe('became across a Boolean\'s two operands', () => {
    it('ids from the two operands stay apart in from', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = await box([2, 2, 0], [6, 6, 4]);
        const ownA = new Set(faceIds(a.mesh)), ownB = new Set(faceIds(b.mesh));
        for (const id of ownB) expect(ownA.has(id)).toBe(false);
        const r = await unite(a.ctx, { other: b.mesh });
        expect(r.ok).toBe(true);
        for (const l of r.became.faces) for (const id of l.from) expect(ownA.has(id) || ownB.has(id), id).toBe(true);
    });

    it('a second operand loaded from a save of the first: no line names one of its faces as the first\'s', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const loaded = loadMesh(saveMesh(a.mesh));
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        const b = loaded.mesh;
        // The copy has the same ids; move it so the two overlap.
        expect((await move(meshVerbContext(b), { matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 2, 2, 0, 1] } })).ok).toBe(true);
        const ownA = new Set(faceIds(a.mesh));
        const r = await subtract(a.ctx, { other: b });
        expect(r.ok, r.error?.code).toBe(true);
        // A face made from the copy gets an id of its own, never one of
        // A's. Its `from` names the copy's face, whose id is also one of
        // A's; `fromOther` says it is the copy's.
        for (const l of r.became.faces) {
            if (l.kind !== 'made') continue;
            expect(ownA.has(l.face), `${l.face} made from the cutter has the id of a face of A`).toBe(false);
            expect(l.fromOther, l.face).toEqual(l.from);
        }
        const ids = faceIds(a.mesh);
        expect(new Set(ids).size).toBe(ids.length);
    });
});

describe('became and the saved model', () => {
    it('every id an edit made or kept survives save and load', async () => {
        const { mesh, ctx } = await box([0, 0, 0], [4, 4, 4]);
        const r = await draw.rectangle(ctx, { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
        expect(r.ok).toBe(true);
        const loaded = loadMesh(saveMesh(mesh));
        expect(loaded.ok).toBe(true);
        if (!loaded.ok) return;
        for (const l of r.became.faces) expect(loaded.mesh.faces.has(l.face), l.face).toBe(true);
        for (const l of r.became.halfEdges) if (l.kind !== 'removed') expect(loaded.mesh.halfEdges.has(l.halfEdge), l.halfEdge).toBe(true);
        expect(faceIds(loaded.mesh).sort()).toEqual(faceIds(mesh).sort());
        expect(kernelQuery(loaded.mesh).vertexIds().sort()).toEqual(kernelQuery(mesh).vertexIds().sort());
    });
});

describe('moved and merged faces', () => {
    it('a face that moves keeps its id and every id it had', async () => {
        const { mesh, ctx } = await box([0, 0, 0], [4, 4, 4]);
        const [top] = at(mesh, 2, 4);
        const r = await transformEntities(ctx, { entityIds: [top], matrix: { elements: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 1, 1] } });
        expect(r.ok).toBe(true);
        expect(mesh.faces.has(top)).toBe(true);
        expect(r.created).toEqual({ vertices: [], halfEdges: [], faces: [] });
        expect(r.removed).toEqual({ vertices: [], halfEdges: [], faces: [] });
        expect(corners(mesh, top).every((p) => p[2] === 5)).toBe(true);
    });

    it('two faces of different colors merged: the survivor keeps its own, and from names both', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = await box([2, 2, 0], [6, 6, 4]);
        const [topA] = at(a.mesh, 2, 4), [topB] = at(b.mesh, 2, 4);
        a.mesh.faces.get(topA)!.color = '#ff0000';
        b.mesh.faces.get(topB)!.color = '#0000ff';
        const r = await unite(a.ctx, { other: b.mesh });
        expect(r.ok).toBe(true);
        const merged = r.became.faces.find((l) => l.face === topA)!;
        expect(merged).toEqual({ face: topA, kind: 'merged', from: [topA, topB], fromOther: [topB] });
        expect(kernelQuery(a.mesh).face(topA)!.color).toBe('#ff0000');
    });
});
