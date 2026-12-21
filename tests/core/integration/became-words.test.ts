/**
 * Two of `became`'s words: `reshaped`, the line of a face or half-edge an
 * edit moved or reshaped under its own id, and `fromOther`, the sources of
 * a Boolean's line that were the other solid's (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/655).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4 } from 'three';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { draw, move, offset, subtract, transformEntities, unite } from '../../../packages/kernel/src/core/kernelApi';
import type { FaceBecame } from '../../../packages/kernel/src/core/verbs/VerbBecame';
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

/** The axis and place of a flat face of `m` square to an axis, as `z=1`. */
function planeOf(m: HalfEdgeMesh, id: string): string | null {
    const vs = m.getFaceVertices(m.faces.get(id)!);
    for (const axis of ['x', 'y', 'z'] as const) {
        if (vs.every((v) => Math.abs(v.position[axis] - vs[0].position[axis]) < 1e-9)) return `${axis}=${+vs[0].position[axis].toFixed(9)}`;
    }
    return null;
}

const byKind = (lines: readonly FaceBecame[], kind: FaceBecame['kind']) => lines.filter((l) => l.kind === kind).map((l) => l.face).sort();

describe('reshaped: an edit that moves or reshapes a face under its own id says so', () => {
    it('lifting the top of a box reshapes the top and the four sides, not the bottom', async () => {
        const m = await box([0, 0, 0], [4, 3, 2]);
        const top = faceAt(m, 'z', 2), bottom = faceAt(m, 'z', 0);
        const sides = [faceAt(m, 'x', 0), faceAt(m, 'x', 4), faceAt(m, 'y', 0), faceAt(m, 'y', 3)];
        const r = await transformEntities(meshVerbContext(m), { entityIds: [top], matrix: new Matrix4().makeTranslation(0, 0, 1) });
        expect(r.ok).toBe(true);
        expect(byKind(r.became.faces, 'reshaped')).toEqual([top, ...sides].sort());
        expect(r.became.faces.map((l) => l.face)).not.toContain(bottom);
        for (const l of r.became.faces) expect(l.from).toEqual([l.face]);
        // The four upright edges and the top's edges, each half: 8 edges, 16 halves.
        expect(r.became.halfEdges.filter((l) => l.kind === 'reshaped')).toHaveLength(16);
        expect(r.became.faces.every((l) => l.fromOther === undefined)).toBe(true);
    });

    it('moving the whole model reshapes every face', async () => {
        const m = await box([0, 0, 0], [4, 3, 2]);
        const r = await move(meshVerbContext(m), { matrix: new Matrix4().makeTranslation(5, 0, 0) });
        expect(r.ok).toBe(true);
        expect(byKind(r.became.faces, 'reshaped')).toEqual([...m.faces.keys()].sort());
    });

    it('pushing a side out reshapes it and its four neighbors', async () => {
        const m = await box([0, 0, 0], [4, 3, 2]);
        const side = faceAt(m, 'x', 4);
        const r = await offset(meshVerbContext(m), { mode: 'push', faceIds: [side], distance: 1 });
        expect(r.ok).toBe(true);
        expect(byKind(r.became.faces, 'reshaped')).toEqual([side, faceAt(m, 'y', 0), faceAt(m, 'y', 3), faceAt(m, 'z', 0), faceAt(m, 'z', 2)].sort());
    });

    it('a line drawn across a face cuts it and reshapes nothing', async () => {
        const m = await box([0, 0, 0], [4, 3, 2]);
        const r = await draw.line(meshVerbContext(m), { points: [[2, 0, 2], [2, 3, 2]] });
        expect(r.ok).toBe(true);
        expect(byKind(r.became.faces, 'reshaped')).toEqual([]);
        expect(r.became.faces.map((l) => l.kind).sort()).toEqual(['kept', 'split']);
    });
});

describe('fromOther: a Boolean says which sources were the other solid', () => {
    it('subtracting a moved copy loaded from a save of the model names each source once', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = new HalfEdgeMesh();
        b.fromJSON(a.toJSON());
        expect((await move(meshVerbContext(b), { matrix: new Matrix4().makeTranslation(2, 2, 2) })).ok).toBe(true);
        const aIds = new Set(a.faces.keys());
        expect([...b.faces.keys()].every((id) => aIds.has(id))).toBe(true);
        const bPlanes = new Map([...b.faces.keys()].map((id) => [id, planeOf(b, id)]));
        const aPlanes = new Map([...a.faces.keys()].map((id) => [id, planeOf(a, id)]));

        const r = await subtract(meshVerbContext(a), { other: b });
        expect(r.ok).toBe(true);
        expect(r.became.faces.length).toBeGreaterThan(0);
        let fromB = 0;
        for (const l of r.became.faces) {
            expect(l.fromOther, l.face).toBeDefined();
            expect(l.from).toEqual(expect.arrayContaining([...l.fromOther!]));
            if (l.kind === 'removed') continue;
            const plane = planeOf(a, l.face);
            // A face on one of the other solid's planes came from it; the
            // rest from the model. Each source names the face it lies on.
            for (const f of l.from) {
                const other = l.fromOther!.includes(f);
                expect((other ? bPlanes : aPlanes).get(f), `${l.kind} ${l.face} from ${f}`).toBe(plane);
                if (other) fromB++;
            }
        }
        expect(fromB).toBe(3);
    });

    it('a Boolean with no ids shared gives every line fromOther, and other verbs none', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = await box([2, 2, 2], [6, 6, 6]);
        const bIds = new Set(b.faces.keys());
        const r = await unite(meshVerbContext(a), { other: b });
        expect(r.ok).toBe(true);
        for (const l of [...r.became.faces, ...r.became.halfEdges]) {
            expect(l.fromOther).toBeDefined();
        }
        for (const l of r.became.faces) {
            expect(l.fromOther).toEqual(l.from.filter((f) => bIds.has(f)));
        }
        const line = await draw.line(meshVerbContext(a), { points: [[0, 0, 0], [4, 4, 0]] });
        expect(line.ok).toBe(true);
        expect(line.became.faces.every((l) => l.fromOther === undefined)).toBe(true);
    });
});
