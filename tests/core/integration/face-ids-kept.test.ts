/**
 * Face ids kept through the edits that cut or rebuild faces.
 *
 * A face keeps its id while the edit leaves any of it: on its largest
 * surviving piece where it is cut, on the first operand's face where two
 * merge, on the floor or cap where it is pushed as a pocket or a boss.
 * Faces an edit does not touch never change id, whichever engine ran.
 * A difference's cutter faces are new in the result.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh, type Face } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import { meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { draw, offset, subtract, unite } from '../../../packages/kernel/src/core/kernelApi';
import { meshDifference, meshUnion } from '../../../packages/kernel/src/core/bsp/MeshBoolean';
import { loadKernel } from '../../../packages/kernel/src/core/kernelLoad';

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

function centroid(m: HalfEdgeMesh, f: Face): Vector3 {
    const vs = m.getFaceVertices(f);
    return vs.reduce((s, v) => s.add(v.position), new Vector3()).multiplyScalar(1 / vs.length);
}

/** The id of the flat face of `m` whose outward normal is `axis` and whose corners lie at `at` along it. */
function faceAt(m: HalfEdgeMesh, axis: 'x' | 'y' | 'z', at: number): string {
    const hits = [...m.faces.values()].filter((f) => {
        const vs = m.getFaceVertices(f);
        return vs.length >= 3 && vs.every((v) => Math.abs(v.position[axis] - at) < 1e-9);
    });
    expect(hits.length, `faces at ${axis} = ${at}`).toBe(1);
    return hits[0].id;
}

const ids = (m: HalfEdgeMesh) => new Set(m.faces.keys());

describe('face ids kept through cuts and rebuilds', () => {
    it('subtracting a notch keeps every face of the box, each on its surviving piece', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const cutter = await box([3, -1, 3], [5, 5, 5]);
        const top = faceAt(a, 'z', 4), right = faceAt(a, 'x', 4);
        const before = ids(a);
        const r = await subtract(meshVerbContext(a), { other: cutter });
        expect(r.ok && r.value?.engine).toBe('exact');
        for (const id of before) expect(a.faces.has(id), id).toBe(true);
        // The top's id is on the top's surviving piece, not on the notch's floor.
        expect(centroid(a, a.faces.get(top)!).z).toBeCloseTo(4, 9);
        expect(centroid(a, a.faces.get(top)!).x).toBeLessThan(3);
        expect(centroid(a, a.faces.get(right)!).x).toBeCloseTo(4, 9);
        // The notch's two walls are the cutter's faces: new ids.
        for (const id of ids(cutter)) expect(a.faces.has(id), id).toBe(false);
        expect(a.faces.size).toBe(8);
    });

    it('a cut face keeps its id on its largest piece, whichever piece the cut began with', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        // A thin slot through the top near one side: the top's large piece keeps its id.
        const cutter = await box([-1, 3.5, 3], [5, 3.75, 5]);
        const top = faceAt(a, 'z', 4);
        const r = await subtract(meshVerbContext(a), { other: cutter });
        expect(r.ok).toBe(true);
        const kept = a.faces.get(top);
        expect(kept).toBeDefined();
        expect(centroid(a, kept!).y).toBeLessThan(3.5);
    });

    it('uniting two overlapping boxes keeps every face that survives; merged faces keep the first box\'s id', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const b = await box([2, 2, 0], [6, 6, 4]);
        const topA = faceAt(a, 'z', 4), bottomA = faceAt(a, 'z', 0);
        const lostB = [faceAt(b, 'z', 4), faceAt(b, 'z', 0)];
        const keptIds = [...ids(a), ...[...ids(b)].filter((id) => !lostB.includes(id))];
        const r = await unite(meshVerbContext(a), { other: b });
        expect(r.ok && r.value?.engine).toBe('exact');
        expect(a.faces.size).toBe(10);
        for (const id of keptIds) expect(a.faces.has(id), id).toBe(true);
        expect(faceAt(a, 'z', 4)).toBe(topA);
        expect(faceAt(a, 'z', 0)).toBe(bottomA);
    });

    it('the BSP engine keeps the ids of the faces it rebuilds', () => {
        const a = new HalfEdgeMesh();
        addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(2, 2, 0), max: new Vector3(6, 6, 4) });
        const u = meshUnion(a, b, { exactFirst: false });
        if (!u.ok) throw new Error(u.detail);
        expect(u.mesh.faces.size).toBe(10);
        // Every face of the result has an operand's id, and the merged top and bottom have A's.
        const operandIds = new Set([...ids(a), ...ids(b)]);
        for (const id of u.mesh.faces.keys()) expect(operandIds.has(id), id).toBe(true);
        expect(faceAt(u.mesh, 'z', 4)).toBe(faceAt(a, 'z', 4));
        expect(faceAt(u.mesh, 'z', 0)).toBe(faceAt(a, 'z', 0));

        const d = meshDifference(a, b, { exactFirst: false });
        if (!d.ok) throw new Error(d.detail);
        // A's faces keep their ids; the cutter's are new.
        for (const id of ids(a)) expect(d.mesh.faces.has(id), id).toBe(true);
        for (const id of ids(b)) expect(d.mesh.faces.has(id), id).toBe(false);
    });

    it('pushing a rectangle all the way through renames no face it did not touch', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const drawn = await draw.rectangle(meshVerbContext(a), { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
        const rect = drawn.created.faces[0];
        const before = [...ids(a)].filter((id) => id !== rect);
        const r = await offset(meshVerbContext(a), { mode: 'push', faceIds: [rect], distance: -4 });
        expect(r.ok).toBe(true);
        for (const id of before) expect(a.faces.has(id), id).toBe(true);
        expect(a.faces.has(rect)).toBe(false);
        expect(a.faces.size).toBe(10);
    });

    it.each([['pocket', -1, 3], ['boss', 1, 5]] as const)('the %s\'s floor or cap keeps the pushed face\'s id', async (_name, distance, z) => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        const drawn = await draw.rectangle(meshVerbContext(a), { corners: [[1, 1, 4], [3, 1, 4], [3, 3, 4], [1, 3, 4]] });
        const rect = drawn.created.faces[0];
        const before = ids(a);
        const r = await offset(meshVerbContext(a), { mode: 'push', faceIds: [rect], distance });
        expect(r.ok).toBe(true);
        expect(r.value).toEqual({ ids: [rect] });
        for (const id of before) expect(a.faces.has(id), id).toBe(true);
        expect(centroid(a, a.faces.get(rect)!).z).toBeCloseTo(z, 9);
    });
});
