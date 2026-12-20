// An edge keeps its id when a face is added to it (plan: the model behind
// a handle, D3). The edge is named by its smallest half-edge id, and ids
// sort by when they were drawn, so a later use never takes the name.
import { describe, expect, it } from 'vitest';
import { draw, loadKernel } from '../../kernel/index';
import { newEntityId, reserveEntityIds, entityIdTag } from './EntityId';
import { kernelQuery } from './KernelQuery';
import { loadMesh, saveMesh } from './MeshDocument';
import { meshVerbContext } from '../kernelApi';
import { HalfEdgeMesh } from './HalfEdgeMesh';

const base = { shape: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] } as const;

/** The id of the edge from `a` to `b`, by position. */
function edgeBetween(mesh: HalfEdgeMesh, a: readonly number[], b: readonly number[]): string {
    const q = kernelQuery(mesh);
    const at = (id: string | null, p: readonly number[]) => id !== null && q.position(id)!.every((x, i) => Math.abs(x - p[i]) < 1e-9);
    const found = q.edgeIds().filter((id) => {
        const e = q.edge(id)!;
        return (at(e.start, a) && at(e.end, b)) || (at(e.start, b) && at(e.end, a));
    });
    expect(found).toHaveLength(1);
    return found[0];
}

describe('edge ids', () => {
    it('sort as they were drawn, past a change in the counter\'s digit count', () => {
        const ids = Array.from({ length: 2000 }, () => newEntityId());
        expect([...ids].sort()).toEqual(ids);
        expect(ids.every((id) => id.startsWith(`${entityIdTag()}_`))).toBe(true);
        expect(entityIdTag()).toMatch(/^z[0-9a-z]{7}$/);
    });

    it('a load that holds this session\'s ids moves the counter past them', () => {
        const ahead = `${entityIdTag()}_e${(36 ** 4 + 7).toString(36)}`;
        reserveEntityIds([ahead]);
        const next = newEntityId();
        expect(next > ahead).toBe(true);
    });

    it('an edge keeps its id when a sheet is drawn onto it, and through save and load', async () => {
        await loadKernel();
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        // Draw the box just under a change in the counter's digit count and
        // the sheet just over it: by plain base-36 order the sheet's ids
        // would sort first (`_zzzz` after `_10000`).
        const counted = (n: number) => `${entityIdTag()}_${String.fromCharCode(96 + n.toString(36).length)}${n.toString(36)}`;
        reserveEntityIds([counted(36 ** 5 - 200)]);
        await draw.cuboid(ctx, { base, height: 2 });
        expect(newEntityId() < counted(36 ** 5)).toBe(true);
        reserveEntityIds([counted(36 ** 5 - 1)]);
        const before = edgeBetween(mesh, [0, 0, 2], [4, 0, 2]);
        expect(kernelQuery(mesh).edge(before)!.faceIds).toHaveLength(2);

        // A sheet out from the top front edge: a third face on that edge.
        const sheet = await draw.rectangle(ctx, { corners: [[0, 0, 2], [4, 0, 2], [4, -2, 2], [0, -2, 2]] });
        expect(sheet.ok).toBe(true);
        const after = edgeBetween(mesh, [0, 0, 2], [4, 0, 2]);
        expect(kernelQuery(mesh).edge(after)!.faceIds).toHaveLength(3);
        expect(after).toBe(before);

        const loaded = loadMesh(JSON.parse(JSON.stringify(saveMesh(mesh))));
        if (!loaded.ok) throw new Error(loaded.error.message);
        expect(edgeBetween(loaded.mesh, [0, 0, 2], [4, 0, 2])).toBe(before);
    });
});
