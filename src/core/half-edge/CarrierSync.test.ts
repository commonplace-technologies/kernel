/**
 * The carriers follow each edit: a face keeps its carrier, a piece takes
 * its face's, a moved face moves its plane, a face that leaves its plane
 * takes a new carrier, and a carrier left with nothing is a ghost.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshVerbContext } from '../commands/MeshHistory';
import { draw, erase, offset } from '../kernelApi';
import { loadKernel } from '../kernelLoad';
import { carrierTableFromJSON, carrierTableToJSON, releaseGhostCarriers } from './CarrierTable';
import { describeFaceName, resolveFaceName } from './CarrierNames';

type P = [number, number, number];

beforeAll(async () => {
    await loadKernel();
}, 120_000);

async function box(min: P, max: P): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const r = await draw.cuboid(meshVerbContext(m), {
        base: { shape: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] },
        height: z1 - z0,
    });
    expect(r.ok).toBe(true);
    return m;
}

function faceAt(m: HalfEdgeMesh, axis: 'x' | 'y' | 'z', at: number): string[] {
    return [...m.faces.values()].filter((f) => m.getFaceVertices(f).every((v) => Math.abs(v.position[axis] - at) < 1e-9)).map((f) => f.id);
}

const carrierOf = (m: HalfEdgeMesh, face: string) => m.records.carriers.ofFace.get(face);

describe('carriers follow the edit', () => {
    it('a box: six faces on six plane carriers, no line carriers', async () => {
        const m = await box([0, 0, 0], [4, 4, 4]);
        const t = m.records.carriers;
        expect(t.ofFace.size).toBe(6);
        expect(new Set(t.ofFace.values()).size).toBe(6);
        expect([...t.carriers.values()].every((c) => c.kind === 'plane' && !c.ghost)).toBe(true);
        expect(t.ofHalfEdge.size).toBe(0);
    });

    it('a line across the top: both parts on the top\'s carrier; the line has one of its own; erasing it leaves a ghost line', async () => {
        const m = await box([0, 0, 0], [4, 4, 4]);
        const [top] = faceAt(m, 'z', 4);
        const c = carrierOf(m, top)!;
        const ctx = meshVerbContext(m);
        const line = await draw.line(ctx, { points: [[2, 0, 4], [2, 4, 4]] });
        expect(line.ok).toBe(true);
        const parts = faceAt(m, 'z', 4);
        expect(parts).toHaveLength(2);
        for (const p of parts) expect(carrierOf(m, p)).toBe(c);
        const lines = [...m.records.carriers.carriers.values()].filter((x) => x.kind === 'line');
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatchObject({ kind: 'line', host: c });
        const edge = [...m.halfEdges.values()].find((h) => m.records.carriers.ofHalfEdge.has(h.id))!;
        const erased = await erase(ctx, { entityIds: [edge.id] });
        expect(erased.ok).toBe(true);
        expect(m.records.carriers.carriers.get(lines[0].id)).toMatchObject({ kind: 'line', ghost: true });
        expect(m.records.carriers.ofHalfEdge.size).toBe(0);
        // Undo brings the live line back; redo the ghost.
        ctx.commandManager.undo();
        expect(m.records.carriers.carriers.get(lines[0].id)?.ghost).toBeUndefined();
        expect(m.records.carriers.ofHalfEdge.size).toBe(2);
        ctx.commandManager.redo();
        expect(m.records.carriers.carriers.get(lines[0].id)?.ghost).toBe(true);
    });

    it('released ghosts are gone, and names on them find nothing; live carriers are never released', async () => {
        const m = await box([0, 0, 0], [4, 4, 4]);
        const ctx = meshVerbContext(m);
        expect((await draw.line(ctx, { points: [[2, 0, 4], [2, 4, 4]] })).ok).toBe(true);
        const right = faceAt(m, 'z', 4).find((f) => m.getFaceVertices(m.faces.get(f)!).some((v) => v.position.x === 4))!;
        const name = describeFaceName(m, right)!;
        const edge = [...m.halfEdges.values()].find((h) => m.records.carriers.ofHalfEdge.has(h.id))!;
        expect((await erase(ctx, { entityIds: [edge.id] })).ok).toBe(true);
        // The ghost line still cuts the name's region: it finds the whole top.
        expect(resolveFaceName(m, name)).toEqual(faceAt(m, 'z', 4));
        const before = m.records.carriers;
        const live = [...before.carriers.values()].filter((c) => !c.ghost).map((c) => c.id);
        const released = releaseGhostCarriers(before, [...live, ...before.carriers.keys()]);
        expect([...released.carriers.values()].some((c) => c.ghost)).toBe(false);
        expect([...released.carriers.keys()]).toEqual(live);
        m.records.carriers = released;
        expect(resolveFaceName(m, name)).toEqual([]);
        // Nothing to release: the same table.
        expect(releaseGhostCarriers(released)).toBe(released);
    });

    it('a whole face pushed keeps its carrier, moved; a rectangle pushed in takes a new one', async () => {
        const m = await box([0, 0, 0], [4, 4, 4]);
        const [top] = faceAt(m, 'z', 4);
        const c = carrierOf(m, top)!;
        const ctx = meshVerbContext(m);
        expect((await offset(ctx, { mode: 'push', faceIds: [top], distance: 1 })).ok).toBe(true);
        expect(carrierOf(m, top)).toBe(c);
        expect(m.records.carriers.plane(c)?.offset).toBeCloseTo(5);
        const r = await draw.rectangle(ctx, { corners: [[1, 1, 5], [3, 1, 5], [3, 3, 5], [1, 3, 5]] });
        const [rect] = r.created.faces;
        expect(carrierOf(m, rect)).toBe(c);
        expect((await offset(ctx, { mode: 'push', faceIds: [rect], distance: -1 })).ok).toBe(true);
        expect(carrierOf(m, top)).toBe(c);
        const floor = faceAt(m, 'z', 4);
        expect(floor).toHaveLength(1);
        expect(carrierOf(m, floor[0])).not.toBe(c);
    });

    it('saves and loads', async () => {
        const m = await box([0, 0, 0], [4, 4, 4]);
        await draw.line(meshVerbContext(m), { points: [[2, 0, 4], [2, 4, 4]] });
        const json = JSON.parse(JSON.stringify(m.toJSON()));
        const back = new HalfEdgeMesh();
        back.fromJSON(json);
        expect(carrierTableToJSON(back.records.carriers)).toEqual(carrierTableToJSON(m.records.carriers));
        expect(carrierTableFromJSON({}).empty).toBe(true);
    });
});
