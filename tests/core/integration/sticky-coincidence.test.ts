/**
 * ADR-310: a coincidence a Boolean decided stays decided until the faces
 * part past the release band. Rockwood's test 7 with drifting offsets: a
 * pair joined inside the weld and then moved apart by less than the
 * release band still names as one plane and still meets the next Boolean
 * as one plane; the same geometry reached without the join does neither.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { draw, offset, unite } from '../../../packages/kernel/src/core/kernelApi';
import { loadKernel } from '../../../packages/kernel/src/core/kernelLoad';
import { describeFaceName, resolveFaceName } from '../../../packages/kernel/src/core/half-edge/CarrierNames';
import { stickAliases } from '../../../packages/kernel/src/core/half-edge/CarrierAliases';
import { CarrierTable, carrierTableFromJSON, carrierTableToJSON, type Carrier, type PlaneCarrier } from '../../../packages/kernel/src/core/half-edge/CarrierTable';
import { toleranceContext } from '../../../packages/kernel/src/core/ToleranceContext';

type P = [number, number, number];

beforeAll(async () => {
    await loadKernel();
}, 120_000);

afterEach(() => {
    toleranceContext.resetLinear();
});

/** The weld these tests set: large enough for a push to move a face by a fraction of a weld or two. */
const WELD = 1e-3;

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

/** The face whose corners all lie at height `z` (within a tenth of a weld) and one of which lies at `x`. */
function topAt(m: HalfEdgeMesh, z: number, x: number): string {
    return [...m.faces.values()].find((f) => {
        const vs = m.getFaceVertices(f);
        return vs.every((v) => Math.abs(v.position.z - z) < 0.1 * WELD) && vs.some((v) => Math.abs(v.position.x - x) < 1e-9);
    })!.id;
}

function facesAtZ(m: HalfEdgeMesh, z: number): number {
    return [...m.faces.values()].filter((f) => m.getFaceVertices(f).every((v) => Math.abs(v.position.z - z) < 0.1 * WELD)).length;
}

/**
 * Two boxes touching along an edge (they stay two solids), the second's
 * top `gap` below the first's; with `drift`, made `0.5` weld below, so
 * the two tops join one class, then pushed down by `drift` weld.
 */
async function touchingBoxes(gap: number, drift?: number): Promise<{ a: HalfEdgeMesh; nameA: ReturnType<typeof describeFaceName> }> {
    const w = toleranceContext.linear;
    const a = await box([0, 0, 0], [2, 2, 2]);
    const b = await box([2, 2, 0], [4, 4, 2 - (drift === undefined ? gap : 0.5) * w]);
    const nameA = describeFaceName(a, topAt(a, 2, 0));
    expect((await unite(meshVerbContext(a), { other: b })).ok).toBe(true);
    if (drift !== undefined) {
        const top = topAt(a, 2 - 0.5 * w, 4);
        expect((await offset(meshVerbContext(a), { mode: 'push', faceIds: [top], distance: -drift * w })).ok).toBe(true);
    }
    return { a, nameA };
}

describe('ADR-310 sticky coincidence', () => {
    it('names: a pair joined at the weld stays aliased while it drifts inside the release band, and lets go past it', async () => {
        toleranceContext.update({ linearTolerance: WELD });
        const { a, nameA } = await touchingBoxes(1.7, 1.2);
        // 0.5 + 1.2 = 1.7 welds apart: past the weld, inside twice it.
        expect(resolveFaceName(a, nameA!)).toHaveLength(2);
        const top = topAt(a, 2 - 1.7 * WELD, 4);
        expect((await offset(meshVerbContext(a), { mode: 'push', faceIds: [top], distance: -1.2 * WELD })).ok).toBe(true);
        // 2.9 welds apart: released.
        expect(resolveFaceName(a, nameA!)).toEqual([topAt(a, 2, 0)]);
    });

    it('names: the same 1.7 welds reached without the join are two planes', async () => {
        toleranceContext.update({ linearTolerance: WELD });
        const { a, nameA } = await touchingBoxes(1.7);
        expect(resolveFaceName(a, nameA!)).toEqual([topAt(a, 2, 0)]);
    });

    it('geometry: the next Boolean meets a drifted class as one plane, and the same gap without the join as two', async () => {
        toleranceContext.update({ linearTolerance: WELD });
        for (const sticky of [true, false]) {
            const { a } = sticky ? await touchingBoxes(1.7, 1.2) : await touchingBoxes(1.7);
            expect(facesAtZ(a, 2 - 1.7 * WELD)).toBe(1);
            const slab = await box([0, 0, 2], [4, 4, 3]);
            expect((await unite(meshVerbContext(a), { other: slab })).ok).toBe(true);
            // Sticky: the second box's top went onto the class plane and
            // met the slab's floor. Not: it stays 1.7 welds under it.
            expect(facesAtZ(a, 2 - 1.7 * WELD), sticky ? 'sticky' : 'fresh').toBe(sticky ? 0 : 1);
        }
    });
});

describe('ADR-310 alias classes (stickAliases)', () => {
    const plane = (id: string, offset: number, alias?: string): PlaneCarrier => ({ kind: 'plane', id, normal: [0, 0, 1], offset, ...(alias ? { alias } : {}) });
    const settle = (cs: PlaneCarrier[], band = 1): Map<string, Carrier> => {
        const out = new Map<string, Carrier>(cs.map((c) => [c.id, c]));
        const age = new Map(cs.map((c, i) => [c.id, i]));
        return stickAliases(out, (id) => cs.find((c) => c.id === id)?.alias, age, band);
    };
    const aliasOf = (m: Map<string, Carrier>, id: string): string | undefined => (m.get(id) as PlaneCarrier).alias;

    it('no creep: a chain joins only while the class spans the release band', () => {
        const m = settle([plane('a', 0), plane('b', 0.9), plane('c', 1.8), plane('d', 2.7)]);
        expect(['a', 'b', 'c', 'd'].map((id) => aliasOf(m, id))).toEqual(['a', 'a', 'a', undefined]);
    });

    it('a member past the release band from its root leaves alone; the rest stay', () => {
        const m = settle([plane('a', 0, 'a'), plane('b', 1.5, 'a'), plane('c', 2.5, 'a')]);
        expect(['a', 'b', 'c'].map((id) => aliasOf(m, id))).toEqual(['a', 'a', undefined]);
    });

    it('a class whose root is gone keeps its eldest member as root; a lone member keeps no class', () => {
        const m = settle([plane('b', 0.5, 'a'), plane('c', 1.2, 'a'), plane('e', 9, 'a')]);
        expect(['b', 'c', 'e'].map((id) => aliasOf(m, id))).toEqual(['b', 'b', undefined]);
    });

    it('planes facing each other join (the touching faces of two solids)', () => {
        const m = settle([plane('a', 0), { kind: 'plane', id: 'b', normal: [0, 0, -1], offset: -0.5 }]);
        expect(aliasOf(m, 'b')).toBe('a');
    });

    it('the class is saved', () => {
        const m = settle([plane('a', 0), plane('b', 0.5)]);
        const t = carrierTableFromJSON(carrierTableToJSON(new CarrierTable(m, new Map(), new Map())));
        expect(t.plane('b')?.alias).toBe('a');
    });
});
