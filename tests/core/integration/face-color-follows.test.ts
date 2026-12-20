/**
 * A face's color follows it through an edit, as its tags do (ADR-128
 * D2; ruled 2026-12-17): every piece of a cut face keeps its color, the
 * floor of a pocket keeps the pushed face's, and the faces a void
 * carves take the void's color (as composition gives it, ADR-007).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../../../packages/kernel/src/core/half-edge/CuboidBuilder';
import { meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { draw, offset, subtract } from '../../../packages/kernel/src/core/kernelApi';
import { meshDifference, meshUnion } from '../../../packages/kernel/src/core/bsp/MeshBoolean';
import { loadKernel } from '../../../packages/kernel/src/core/kernelLoad';

type P = [number, number, number];
const RED = '#d9534f', BLUE = '#4a7fc1', GREEN = '#5cb85c';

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

/** The faces of `m` whose corners all lie at `at` along `axis`. */
function facesAt(m: HalfEdgeMesh, axis: 'x' | 'y' | 'z', at: number) {
    return [...m.faces.values()].filter((f) => m.getFaceVertices(f).every((v) => Math.abs(v.position[axis] - at) < 1e-9));
}
const faceAt = (m: HalfEdgeMesh, axis: 'x' | 'y' | 'z', at: number) => {
    const hits = facesAt(m, axis, at);
    expect(hits.length, `faces at ${axis} = ${at}`).toBe(1);
    return hits[0];
};
const colorsOf = (m: HalfEdgeMesh) => [...m.faces.values()].map((f) => f.color ?? null);

describe('a face\'s color follows it through an edit', () => {
    it('a line across a red top leaves both parts red', async () => {
        const a = await box([0, 0, 0], [4, 4, 2]);
        a.setFaceColor(faceAt(a, 'z', 2).id, RED);
        const r = await draw.line(meshVerbContext(a), { points: [[2, 0, 2], [2, 4, 2]] });
        expect(r.ok).toBe(true);
        const tops = facesAt(a, 'z', 2);
        expect(tops).toHaveLength(2);
        for (const f of tops) expect(f.color).toBe(RED);
    });

    it('a slot through a red top and a blue front keeps both colors on every piece', async () => {
        const a = await box([0, 0, 0], [4, 4, 2]);
        a.setFaceColor(faceAt(a, 'z', 2).id, RED);
        a.setFaceColor(faceAt(a, 'y', 0).id, BLUE);
        const r = await subtract(meshVerbContext(a), { other: await box([1.6, -1, 1], [2.4, 5, 3]) });
        expect(r.ok && r.value?.engine).toBe('exact');
        const tops = facesAt(a, 'z', 2);
        expect(tops).toHaveLength(2);
        for (const f of tops) expect(f.color).toBe(RED);
        expect(faceAt(a, 'y', 0).color).toBe(BLUE);
        // The slot's walls and floor are the cutter's, which had no color.
        expect(colorsOf(a).filter((c) => c === null)).toHaveLength(10 - 3);
    });

    it('a pocket\'s floor keeps the pushed face\'s color; its new walls have none', async () => {
        const a = await box([0, 0, 0], [4, 4, 2]);
        const drawn = await draw.rectangle(meshVerbContext(a), { corners: [[1, 1, 2], [3, 1, 2], [3, 3, 2], [1, 3, 2]] });
        const rect = drawn.created.faces[0];
        a.setFaceColor(rect, RED);
        const r = await offset(meshVerbContext(a), { mode: 'push', faceIds: [rect], distance: -1 });
        expect(r.ok).toBe(true);
        expect(a.faces.get(rect)?.color).toBe(RED);
        expect(colorsOf(a).filter((c) => c === RED)).toHaveLength(1);
    });

    it('the faces a green void carves are green, on the exact engine and on the BSP engine', async () => {
        const a = await box([0, 0, 0], [4, 4, 2]);
        const c = await box([1, 1, 1], [3, 3, 3]);
        for (const f of c.faces.values()) c.setFaceColor(f.id, GREEN);
        const r = await subtract(meshVerbContext(a), { other: c });
        expect(r.ok && r.value?.engine).toBe('exact');
        expect(colorsOf(a).filter((x) => x === GREEN)).toHaveLength(5);

        const a2 = new HalfEdgeMesh();
        addCuboidShell(a2, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 2) });
        a2.setFaceColor(faceAt(a2, 'z', 2).id, RED);
        const c2 = new HalfEdgeMesh();
        addCuboidShell(c2, { min: new Vector3(1, 1, 1), max: new Vector3(3, 3, 3) });
        for (const f of c2.faces.values()) c2.setFaceColor(f.id, GREEN);
        const d = meshDifference(a2, c2, { exactFirst: false });
        if (!d.ok) throw new Error(d.detail);
        expect(colorsOf(d.mesh).filter((x) => x === GREEN)).toHaveLength(5);
        expect(faceAt(d.mesh, 'z', 2).color).toBe(RED);
    });

    it('a BSP union keeps the first operand\'s color where faces merge', () => {
        const a = new HalfEdgeMesh();
        addCuboidShell(a, { min: new Vector3(0, 0, 0), max: new Vector3(4, 4, 4) });
        a.setFaceColor(faceAt(a, 'z', 4).id, RED);
        const b = new HalfEdgeMesh();
        addCuboidShell(b, { min: new Vector3(2, 2, 0), max: new Vector3(6, 6, 4) });
        b.setFaceColor(faceAt(b, 'z', 4).id, BLUE);
        b.setFaceColor(faceAt(b, 'x', 6).id, BLUE);
        const u = meshUnion(a, b, { exactFirst: false });
        if (!u.ok) throw new Error(u.detail);
        expect(faceAt(u.mesh, 'z', 4).color).toBe(RED);
        expect(faceAt(u.mesh, 'x', 6).color).toBe(BLUE);
    });
});
