/**
 * The verb result's `became`: one line per face an edit cut, merged,
 * made or removed, with the ids from before the edit it came from.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import { recordFaceLineage } from '../../../packages/kernel/src/core/half-edge/FaceLineage';
import { meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { draw, erase, offset, subtract, unite } from '../../../packages/kernel/src/core/kernelApi';
import { meshDifference, meshUnion } from '../../../packages/kernel/src/core/bsp/MeshBoolean';
import { readBecame, type FaceBecame } from '../../../packages/kernel/src/core/verbs/VerbBecame';
import { loadKernel } from '../../../packages/kernel/src/core/kernelLoad';

type P = [number, number, number];

beforeAll(async () => {
    await loadKernel();
}, 120_000);

async function box(min: P, max: P): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const r = await draw.cuboid(meshVerbContext(m), {
        base: { kind: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] },
        height: z1 - z0,
    });
    expect(r.ok).toBe(true);
    return m;
}

/** The id of the flat face of `m` whose corners all lie at `at` along `axis`. */
function faceAt(m: HalfEdgeMesh, axis: 'x' | 'y' | 'z', at: number): string {
    const hits = [...m.faces.values()].filter((f) => {
        const vs = m.getFaceVertices(f);
        return vs.length >= 3 && vs.every((v) => Math.abs(v.position[axis] - at) < 1e-9);
    });
    expect(hits.length, `faces at ${axis} = ${at}`).toBe(1);
    return hits[0].id;
}

const byFace = (lines: readonly FaceBecame[]) => new Map(lines.map((l) => [l.face, l]));
const sorted = (lines: readonly FaceBecame[]) => [...lines].sort((x, y) => (x.face < y.face ? -1 : x.face > y.face ? 1 : 0));
const ids = (m: HalfEdgeMesh) => [...m.faces.keys()];

describe('became: what happened to each face an edit touched', () => {
    it('a line across the top: the top is kept, the new part split from it; erasing the line merges it back', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const top = faceAt(a, 'z', 4);
        const line = await draw.line(meshVerbContext(a), { points: [[2, 0, 4], [2, 4, 4]] });
        expect(line.ok).toBe(true);
        const [part] = line.created.faces;
        expect(sorted(line.became.faces)).toEqual(sorted([
            { face: top, kind: 'kept', from: [top] },
            { face: part, kind: 'split', from: [top] },
        ]));
        const onLine = (p: Vector3) => p.x === 2 && p.z === 4;
        const edge = [...a.halfEdges.values()].find((h) => onLine(h.vertex.position) && h.twin !== null && onLine(h.twin.vertex.position))!;
        const erased = await erase(meshVerbContext(a), { entityIds: [edge.id] });
        expect(erased.ok).toBe(true);
        const survivor = a.faces.has(top) ? top : part;
        const gone = survivor === top ? part : top;
        expect(erased.became.faces).toEqual([{ face: survivor, kind: 'merged', from: [survivor, gone] }]);
    });

    it('a rectangle drawn on the top is split from it', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const top = faceAt(a, 'z', 4);
        const r = await draw.rectangle(meshVerbContext(a), { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
        const [rect] = r.created.faces;
        expect(sorted(r.became.faces)).toEqual(sorted([
            { face: top, kind: 'kept', from: [top] },
            { face: rect, kind: 'split', from: [top] },
        ]));
    });

    it('a pocket keeps the pushed face (no line) and makes its walls; a through-cut removes it', async () => {
        for (const [distance, wantRemoved] of [[-1, false], [-4, true]] as const) {
            const a = await box([0, 0, 0], [4, 4, 4]);
            const r0 = await draw.rectangle(meshVerbContext(a), { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
            const [rect] = r0.created.faces;
            const r = await offset(meshVerbContext(a), { mode: 'push', faceIds: [rect], distance });
            expect(r.ok).toBe(true);
            const lines = r.became.faces;
            expect(lines.filter((l) => l.kind === 'made')).toHaveLength(4);
            for (const l of lines.filter((x) => x.kind === 'made')) expect(r.created.faces).toContain(l.face);
            expect(lines.filter((l) => l.kind === 'removed')).toEqual(wantRemoved ? [{ face: rect, kind: 'removed', from: [] }] : []);
            expect(lines).toHaveLength(wantRemoved ? 5 : 4);
        }
    });

    it('subtracting a notch: the box keeps every face; the cutter\'s faces in the result are made from the cutter\'s', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const cutter = await box([3, -1, 3], [5, 5, 5]);
        const r = await subtract(meshVerbContext(a), { other: cutter });
        expect(r.ok && r.value?.engine).toBe('exact');
        const lines = r.became.faces;
        expect(lines).toHaveLength(2);
        const cutterIds = new Set(ids(cutter));
        for (const l of lines) {
            expect(l.kind).toBe('made');
            expect(l.from).toHaveLength(1);
            expect(cutterIds.has(l.from[0])).toBe(true);
            expect(a.faces.has(l.face)).toBe(true);
        }
        expect(new Set(lines.flatMap((l) => l.from)).size).toBe(2);
    });

    it('uniting two overlapping boxes: the first box\'s top and bottom absorb the second\'s', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = await box([2, 2, 0], [6, 6, 4]);
        const topA = faceAt(a, 'z', 4), bottomA = faceAt(a, 'z', 0), topB = faceAt(b, 'z', 4), bottomB = faceAt(b, 'z', 0);
        const r = await unite(meshVerbContext(a), { other: b });
        expect(r.ok && r.value?.engine).toBe('exact');
        expect(sorted(r.became.faces)).toEqual(sorted([
            { face: topA, kind: 'merged', from: [topA, topB], fromOther: [topB] },
            { face: bottomA, kind: 'merged', from: [bottomA, bottomB], fromOther: [bottomB] },
        ]));
    });

    it('the BSP engine says the same of the faces it rebuilds', () => {
        const a = new HalfEdgeMesh();
        addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(2, 2, 0), max: new Vector3(6, 6, 4) });
        const operands = new Set([...ids(a), ...ids(b)]);
        const read = (m: HalfEdgeMesh, log: Parameters<typeof readBecame>[1]) => {
            const created = ids(m).filter((id) => !ids(a).includes(id));
            const removed = ids(a).filter((id) => !m.faces.has(id));
            return readBecame(m, log, { faces: created, halfEdges: [], vertices: [] }, { faces: removed, halfEdges: [], vertices: [] }, { faces: new Set(ids(b)), halfEdges: new Set(), vertices: new Set() }).faces;
        };
        const u = recordFaceLineage(() => meshUnion(a, b, { exactFirst: false }));
        if (!u.value.ok) throw new Error(u.value.detail);
        const unionLines = byFace(read(u.value.mesh, u.log));
        expect(unionLines.get(faceAt(a, 'z', 4))).toEqual({ face: faceAt(a, 'z', 4), kind: 'merged', from: [faceAt(a, 'z', 4), faceAt(b, 'z', 4)], fromOther: [faceAt(b, 'z', 4)] });
        expect(unionLines.get(faceAt(a, 'z', 0))).toEqual({ face: faceAt(a, 'z', 0), kind: 'merged', from: [faceAt(a, 'z', 0), faceAt(b, 'z', 0)], fromOther: [faceAt(b, 'z', 0)] });
        for (const l of unionLines.values()) for (const id of l.from) expect(operands.has(id), id).toBe(true);

        const d = recordFaceLineage(() => meshDifference(a, b, { exactFirst: false }));
        if (!d.value.ok) throw new Error(d.value.detail);
        const diffLines = read(d.value.mesh, d.log);
        // The two walls of the notch are the cutter's, made new.
        const made = diffLines.filter((l) => l.kind === 'made');
        expect(made).toHaveLength(2);
        for (const l of made) for (const id of l.from) expect(ids(b)).toContain(id);
    });

    it('a wall keeps the face and makes its far side from it; the rims are made from nothing', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const top = faceAt(a, 'z', 4);
        const r = await offset(meshVerbContext(a), { mode: 'wall', faceIds: [top], edgeIds: [], vertexIds: [], distance: -1 });
        expect(r.ok).toBe(true);
        const copy = faceAt(a, 'z', 3);
        const made = r.became.faces.filter((l) => l.kind === 'made');
        expect(made).toHaveLength(5);
        expect(byFace(made).get(copy)).toEqual({ face: copy, kind: 'made', from: [top] });
        for (const l of made) if (l.face !== copy) expect(l.from).toEqual([]);
    });

    it('a refusal has nothing in became', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const r = await subtract(meshVerbContext(a), { other: a });
        expect(r.ok).toBe(false);
        expect(r.became.faces).toEqual([]);
    });
});

describe('became: what happened to each half-edge an edit touched', () => {
    it('a line across the top splits the two edges it ends on, half by half; erasing it joins them back', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const before = new Set(a.halfEdges.keys());
        const line = await draw.line(meshVerbContext(a), { points: [[2, 0, 4], [2, 4, 4]] });
        const lines = line.became.halfEdges;
        const of = (kind: string) => lines.filter((l) => l.kind === kind);
        // Two edges split at the line's ends: four halves keep their ids, four pieces are new.
        expect(of('kept')).toHaveLength(4);
        expect(of('split')).toHaveLength(4);
        const kept = new Set(of('kept').map((l) => l.halfEdge));
        for (const l of of('split')) {
            expect(before.has(l.halfEdge)).toBe(false);
            expect(l.from).toHaveLength(1);
            expect(kept.has(l.from[0])).toBe(true);
        }
        // The line itself: two new halves, made from nothing.
        expect(of('made').map((l) => l.from)).toEqual([[], []]);
        expect(lines).toHaveLength(10);

        const onLine = (p: Vector3) => p.x === 2 && p.z === 4;
        const edge = [...a.halfEdges.values()].find((h) => onLine(h.vertex.position) && h.twin !== null && onLine(h.twin.vertex.position))!;
        const erased = await erase(meshVerbContext(a), { entityIds: [edge.id] });
        const joined = erased.became.halfEdges.filter((l) => l.kind === 'merged');
        expect(joined).toHaveLength(4);
        // Each kept half takes back the piece cut from it.
        const pieceOf = new Map(of('split').map((l) => [l.halfEdge, l.from[0]]));
        for (const l of joined) {
            expect(l.from).toHaveLength(2);
            expect(l.from[0]).toBe(l.halfEdge);
            expect(pieceOf.get(l.from[1])).toBe(l.halfEdge);
        }
        expect(erased.became.halfEdges.filter((l) => l.kind === 'removed').map((l) => l.halfEdge).sort())
            .toEqual([edge.id, edge.twin!.id].sort());
    });

    it('a rectangle pushed through keeps the ids of its edges: they are the rim of the hole, as of a pocket', async () => {
        for (const distance of [-1, -4]) {
            const a = await box([0, 0, 0], [4, 4, 4]);
            const r0 = await draw.rectangle(meshVerbContext(a), { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
            const [rect] = r0.created.faces;
            const rim = a.getFaceHalfEdges(a.faces.get(rect)!).flatMap((h) => [h, h.twin!]);
            const where = new Map(rim.map((h) => [h.id, [h.twin!.vertex.position.clone(), h.vertex.position.clone()]]));
            const r = await offset(meshVerbContext(a), { mode: 'push', faceIds: [rect], distance });
            expect(r.ok).toBe(true);
            for (const [id, [from, to]] of where) {
                const h = a.halfEdges.get(id);
                expect(h, `${distance}: rim half ${id}`).toBeDefined();
                expect(h!.twin!.vertex.position.distanceTo(from)).toBeLessThan(1e-9);
                expect(h!.vertex.position.distanceTo(to)).toBeLessThan(1e-9);
            }
            const lines = r.became.halfEdges;
            for (const l of lines) expect(where.has(l.halfEdge), `${distance}: line for rim half ${l.halfEdge}`).toBe(false);
            // The walls' edges are made: four down the corners, and the floor's (pocket) or the far rim's (through).
            expect(lines.filter((l) => l.kind === 'made')).toHaveLength(16);
            expect(lines).toHaveLength(16);
        }
    });

    it('subtracting a notch removes the edge it cuts away and splits the edges it cuts', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        // The box's edge along y at x = 4, z = 4: the notch takes all of it.
        const at = (p: Vector3) => p.x === 4 && p.z === 4;
        const gone = [...a.halfEdges.values()].filter((h) => at(h.vertex.position) && h.twin !== null && at(h.twin.vertex.position)).map((h) => h.id);
        expect(gone).toHaveLength(2);
        const r = await subtract(meshVerbContext(a), { other: await box([3, -1, 3], [5, 5, 5]) });
        expect(r.ok && r.value?.engine).toBe('exact');
        const lines = r.became.halfEdges;
        expect(lines.filter((l) => l.kind === 'removed').map((l) => l.halfEdge).sort()).toEqual(gone.sort());
        for (const l of lines.filter((x) => x.kind === 'split')) expect(a.halfEdges.has(l.halfEdge)).toBe(true);
        for (const l of lines) for (const id of l.from) expect(typeof id).toBe('string');
        expect(lines.filter((l) => l.kind === 'split').length).toBeGreaterThan(0);
    });
});
