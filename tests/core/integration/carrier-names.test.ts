/**
 * Carrier-based names (Rockwood, "Carrier-Based Naming", December 2026),
 * checked with his test protocol on the planar Boolean cases:
 *
 * 1. Describe every face and edge of each result.
 * 2. Perturb within the stratum: move each carrier (push each face a
 *    little) so no corner crosses a carrier.
 * 3. Round trip: every name resolves to exactly one face, and describing
 *    that face gives the same name.
 * 4. Cross an event: names of faces it leaves alone still round-trip;
 *    no name resolves to one face that fails the round trip.
 * 5. Split, merge and undo: names made at each step resolve as before
 *    when the sequence comes back to that step.
 * 6. Flush Booleans: names from both boxes resolve before, during and
 *    after the coincidence.
 * 7. Tolerance flicker: the aliasing does not change between successive
 *    operations at the same offset.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { draw, erase, intersect, offset, subtract, unite } from '../../../packages/kernel/src/core/kernelApi';
import { loadKernel } from '../../../packages/kernel/src/core/kernelLoad';
import { describeEdgeName, describeFaceName, resolveEdgeName, resolveFaceName, type EdgeName, type FaceName } from '../../../packages/kernel/src/core/half-edge/CarrierNames';
import { edgeOf } from '../../../packages/kernel/src/core/half-edge/RadialRingCore';
import { toleranceContext } from '../../../packages/kernel/src/core/ToleranceContext';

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

function edgeIds(m: HalfEdgeMesh): string[] {
    const out = new Set<string>();
    for (const h of m.halfEdges.values()) out.add(edgeOf(h).id);
    return [...out];
}

interface Names {
    faces: Map<string, FaceName>;
    edges: Map<string, EdgeName>;
}

/** Step 1: describe every face and edge. */
function describeAll(m: HalfEdgeMesh): Names {
    const faces = new Map<string, FaceName>();
    for (const id of m.faces.keys()) {
        const n = describeFaceName(m, id);
        if (n) faces.set(id, n);
    }
    const edges = new Map<string, EdgeName>();
    for (const id of edgeIds(m)) {
        const n = describeEdgeName(m, id);
        if (n) edges.set(id, n);
    }
    return { faces, edges };
}

/** Step 3: each name resolves to its own face (edge) alone, and describes back to itself. */
function expectRoundTrip(m: HalfEdgeMesh, names: Names, label: string): void {
    for (const [id, n] of names.faces) {
        expect(resolveFaceName(m, n), `${label}: face ${id} ${JSON.stringify(n)}`).toEqual([id]);
        expect(describeFaceName(m, id), `${label}: face ${id}`).toEqual(n);
    }
    for (const [id, n] of names.edges) {
        expect(resolveEdgeName(m, n), `${label}: edge ${id} ${JSON.stringify(n)}`).toEqual([id]);
        expect(describeEdgeName(m, id), `${label}: edge ${id}`).toEqual(n);
    }
}

/** The planar Boolean cases. */
const CASES: Array<{ name: string; run: () => Promise<HalfEdgeMesh> }> = [
    {
        name: 'subtract a notch',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 4]);
            expect((await subtract(meshVerbContext(a), { other: await box([3, -1, 3], [5, 5, 5]) })).ok).toBe(true);
            return a;
        },
    },
    {
        name: 'subtract a groove (the top in two pieces on one plane)',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 4]);
            expect((await subtract(meshVerbContext(a), { other: await box([1, -1, 3], [3, 5, 5]) })).ok).toBe(true);
            return a;
        },
    },
    {
        name: 'subtract a blind pocket',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 4]);
            expect((await subtract(meshVerbContext(a), { other: await box([1, 1, 2], [3, 3, 5]) })).ok).toBe(true);
            return a;
        },
    },
    {
        name: 'subtract a through hole',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 4]);
            expect((await subtract(meshVerbContext(a), { other: await box([1, 1, -1], [3, 3, 5]) })).ok).toBe(true);
            return a;
        },
    },
    {
        name: 'unite two overlapping boxes',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 4]);
            expect((await unite(meshVerbContext(a), { other: await box([2, 2, 0], [6, 6, 4]) })).ok).toBe(true);
            return a;
        },
    },
    {
        name: 'unite a step',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 2]);
            expect((await unite(meshVerbContext(a), { other: await box([2, 0, 0], [6, 4, 4]) })).ok).toBe(true);
            return a;
        },
    },
    {
        name: 'intersect two overlapping boxes',
        run: async () => {
            const a = await box([0, 0, 0], [4, 4, 4]);
            expect((await intersect(meshVerbContext(a), { other: await box([2, 2, 2], [6, 6, 6]) })).ok).toBe(true);
            return a;
        },
    },
];

describe('carrier names: Rockwood test protocol on the planar Boolean cases', () => {
    for (const c of CASES) {
        it(`${c.name}: steps 1–3, every name round-trips, also after each carrier moves within its stratum`, async () => {
            const m = await c.run();
            const names = describeAll(m);
            expect(names.faces.size).toBe(m.faces.size);
            expectRoundTrip(m, names, 'as built');
            // Step 2: each carrier moved a little (all its faces pushed together), then back.
            const ctx = meshVerbContext(m);
            const byCarrier = new Map<string, string[]>();
            for (const [f, c] of m.records.carriers.ofFace) byCarrier.set(c, [...(byCarrier.get(c) ?? []), f]);
            let moved = 0;
            for (const [carrier, faceIds] of byCarrier) {
                const r = await offset(ctx, { mode: faceIds.length === 1 ? 'push' : 'move', faceIds, distance: 0.01 });
                if (!r.ok) continue;
                moved++;
                expectRoundTrip(m, names, `after moving ${carrier}`);
                ctx.commandManager.undo();
            }
            expect(moved).toBe(byCarrier.size);
            expectRoundTrip(m, names, 'back');
        });
    }

    it('step 4: across an event, names of faces it leaves alone round-trip, and no name moves to a face of another lineage', async () => {
        const a = await box([0, 0, 0], [4, 4, 4]);
        expect((await subtract(meshVerbContext(a), { other: await box([1, -1, 3], [3, 5, 5]) })).ok).toBe(true);
        const names = describeAll(a);
        expectRoundTrip(a, names, 'grooved');
        const [left, right] = faceAt(a, 'z', 4).sort((p, q) => a.getFaceVertices(a.faces.get(p)!)[0].position.x - a.getFaceVertices(a.faces.get(q)!)[0].position.x);
        expect(names.faces.get(left)!.sides.length).toBeGreaterThan(0);
        // The event: the left piece of the top leaves the top's plane.
        const r = await offset(meshVerbContext(a), { mode: 'push', faceIds: [left], distance: 0.5 });
        expect(r.ok).toBe(true);
        // Its name made on the shared plane now matches nothing; the right
        // piece's still matches the right piece alone.
        expect(resolveFaceName(a, names.faces.get(left)!)).toEqual([]);
        expect(resolveFaceName(a, names.faces.get(right)!)).toEqual([right]);
        // A name that matches one face matches its own face or one cut from it.
        const lineage = (id: string) => new Set([id, ...r.became.faces.filter((l) => l.from.includes(id)).map((l) => l.face)]);
        for (const [id, n] of names.faces) {
            const got = resolveFaceName(a, n);
            if (got.length === 1) expect(lineage(id).has(got[0]), `face ${id} resolved to ${got[0]}`).toBe(true);
        }
        // Faces the event did not touch keep their names exactly.
        for (const id of [...faceAt(a, 'z', 0), ...faceAt(a, 'x', 4), ...faceAt(a, 'y', 0), ...faceAt(a, 'y', 4)]) {
            if (!names.faces.has(id) || id === left) continue;
            expect(resolveFaceName(a, names.faces.get(id)!), `face ${id}`).toEqual([id]);
        }
    });

    it('step 5: split, merge and undo: names made at each step resolve as before when the sequence returns to it', async () => {
        const m = await box([0, 0, 0], [4, 4, 4]);
        const ctx = meshVerbContext(m);
        const [top] = faceAt(m, 'z', 4);
        const whole = describeFaceName(m, top)!;
        expect(resolveFaceName(m, whole)).toEqual([top]);
        // Split: the old name matches both pieces.
        expect((await draw.line(ctx, { points: [[2, 0, 4], [2, 4, 4]] })).ok).toBe(true);
        const pieces = faceAt(m, 'z', 4);
        expect(new Set(resolveFaceName(m, whole))).toEqual(new Set(pieces));
        const split = describeAll(m);
        expectRoundTrip(m, split, 'split');
        // Merge: every name made on the split top matches the merged face.
        const lineEdge = [...m.halfEdges.values()].find((h) => m.records.carriers.ofHalfEdge.has(h.id))!;
        expect((await erase(ctx, { entityIds: [lineEdge.id] })).ok).toBe(true);
        const [merged] = faceAt(m, 'z', 4);
        expect(resolveFaceName(m, whole)).toEqual([merged]);
        for (const id of pieces) expect(resolveFaceName(m, split.faces.get(id)!)).toEqual([merged]);
        // Undo the erase: the split names round-trip again; redo: merged again.
        ctx.commandManager.undo();
        expectRoundTrip(m, split, 'undo erase');
        ctx.commandManager.redo();
        for (const id of pieces) expect(resolveFaceName(m, split.faces.get(id)!)).toEqual([merged]);
        // Back to before the line: the first name is whole again.
        ctx.commandManager.undo();
        ctx.commandManager.undo();
        expect(resolveFaceName(m, whole)).toEqual([top]);
    });

    it('step 6: boxes flush side by side: the second box\'s top goes into the first\'s, and its names follow', async () => {
        const a = await box([0, 0, 0], [2, 2, 2]);
        const b = await box([2, 0, 0], [4, 2, 2]);
        const [topA] = faceAt(a, 'z', 2), [topB] = faceAt(b, 'z', 2);
        const nameA = describeFaceName(a, topA)!, nameB = describeFaceName(b, topB)!;
        expect((await unite(meshVerbContext(a), { other: b })).ok).toBe(true);
        const [top] = faceAt(a, 'z', 2);
        expect(resolveFaceName(a, nameA)).toEqual([top]);
        expect(resolveFaceName(a, nameB)).toEqual([top]);
        expectRoundTrip(a, describeAll(a), 'merged');
    });

    it('step 6: boxes touching along an edge, tops flush: names from both resolve before, during and after', async () => {
        const a = await box([0, 0, 0], [2, 2, 2]);
        const b = await box([2, 2, 0], [4, 4, 2]);
        const [topA] = faceAt(a, 'z', 2), [topB] = faceAt(b, 'z', 2);
        const nameA = describeFaceName(a, topA)!, nameB = describeFaceName(b, topB)!;
        expect((await unite(meshVerbContext(a), { other: b })).ok).toBe(true);
        const tops = faceAt(a, 'z', 2);
        expect(tops).toHaveLength(2);
        const other = tops.find((t) => t !== topA)!;
        // During: the two tops' carriers coincide (aliases); each old name,
        // made with nothing else on its plane, finds both; names made now
        // single each one out.
        expect(new Set(resolveFaceName(a, nameA))).toEqual(new Set(tops));
        expect(new Set(resolveFaceName(a, nameB))).toEqual(new Set(tops));
        const during = describeAll(a);
        expectRoundTrip(a, during, 'during');
        // After: the second top pushed up off the shared plane.
        expect((await offset(meshVerbContext(a), { mode: 'push', faceIds: [other], distance: 1 })).ok).toBe(true);
        expect(resolveFaceName(a, nameA)).toEqual([topA]);
        expect(resolveFaceName(a, nameB)).toEqual([other]);
        expect(resolveFaceName(a, during.faces.get(topA)!)).toEqual([topA]);
        expect(resolveFaceName(a, during.faces.get(other)!)).toEqual([other]);
    });

    it('step 7: aliasing does not change between successive operations at the same offset', async () => {
        const weld = toleranceContext.linear;
        for (const gap of [0.5 * weld, 2 * weld]) {
            const seen: number[] = [];
            for (let run = 0; run < 2; run++) {
                const a = await box([0, 0, 0], [2, 2, 2]);
                const b = await box([2, 0, 0], [4, 2, 2 + gap]);
                const nameA = describeFaceName(a, faceAt(a, 'z', 2)[0])!;
                expect((await unite(meshVerbContext(a), { other: b })).ok).toBe(true);
                seen.push(resolveFaceName(a, nameA).length);
            }
            expect(seen[1], `gap ${gap}`).toBe(seen[0]);
        }
    });
});
