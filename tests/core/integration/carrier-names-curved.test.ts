/**
 * Carrier-based names on curved faces (Rockwood, "Carrier-Based Naming",
 * December 2026; phase 3): a paper-surface face is named by the patch it
 * lies on and the side of each cut in the patch's flat parameter domain,
 * and a patch rebuilt under its faces follows their lineage (`became`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../../../packages/kernel/src/core/math/linear';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { MeshHistory, meshVerbContext } from '../../../packages/kernel/src/core/commands/MeshHistory';
import { SnapshotCommand } from '../../../packages/kernel/src/core/commands/MeshCommands';
import { draw, offset, subtract } from '../../../packages/kernel/src/core/kernelApi';
import { loadKernel } from '../../../packages/kernel/src/core/kernelLoad';
import { describeFaceName, resolveFaceName, type FaceName } from '../../../packages/kernel/src/core/half-edge/CarrierNames';
import { sameCarrierTable, type PatchCarrier } from '../../../packages/kernel/src/core/half-edge/CarrierTable';
import { patchFoot } from '../../../packages/kernel/src/core/half-edge/CarrierPatches';
import { validateMesh } from '../../../packages/kernel/src/core/half-edge/MeshValidator';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

/** A cylinder: a circle of radius 2 round the Z axis, pushed up 4. */
async function cylinder(history = new MeshHistory()): Promise<{ mesh: HalfEdgeMesh; wall: string; history: MeshHistory }> {
    const mesh = new HalfEdgeMesh();
    const ctx = meshVerbContext(mesh, history);
    const disc = await draw.circle(ctx, { center: [0, 0, 0], radius: 2, normal: [0, 0, 1] });
    expect(disc.ok).toBe(true);
    expect((await offset(ctx, { mode: 'push', faceIds: [disc.created.faces[0]], distance: 4 })).ok).toBe(true);
    const wall = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar');
    expect(wall).toBeDefined();
    return { mesh, wall: wall!.id, history };
}

/** A box from `min` to `max`, in a mesh of its own. */
async function box(min: [number, number, number], max: [number, number, number]): Promise<HalfEdgeMesh> {
    const m = new HalfEdgeMesh();
    const [x0, y0, z0] = min, [x1, y1, z1] = max;
    const r = await draw.cuboid(meshVerbContext(m), {
        base: { kind: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] },
        height: z1 - z0,
    });
    expect(r.ok).toBe(true);
    return m;
}

function curvedFaces(m: HalfEdgeMesh): string[] {
    return [...m.faces.values()].filter((f) => f.surface.kind !== 'planar').map((f) => f.id);
}

function patchOf(m: HalfEdgeMesh, faceId: string): PatchCarrier {
    const t = m.records.carriers;
    const c = t.patch(t.ofFace.get(faceId) ?? '');
    expect(c, `face ${faceId} has a patch carrier`).toBeDefined();
    return c!;
}

/** Every face's name resolves to that face alone and describes back to itself. */
function expectRoundTrip(m: HalfEdgeMesh, label: string): Map<string, FaceName> {
    const names = new Map<string, FaceName>();
    for (const id of m.faces.keys()) {
        const n = describeFaceName(m, id);
        expect(n, `${label}: face ${id} has a name`).not.toBeNull();
        expect(resolveFaceName(m, n!), `${label}: face ${id} ${JSON.stringify(n)}`).toEqual([id]);
        names.set(id, n!);
    }
    return names;
}

describe('carrier names on curved faces', () => {
    it('names a cylinder wall by its patch', async () => {
        const { mesh, wall } = await cylinder();
        const name = describeFaceName(mesh, wall);
        expect(name).toEqual({ on: patchOf(mesh, wall).id, sides: [] });
        expectRoundTrip(mesh, 'cylinder');
    });

    it('keeps the pieces a slab cut leaves of a wall on its patch, each named by the side of the cut', async () => {
        const { mesh, wall } = await cylinder();
        const before = describeFaceName(mesh, wall)!;
        const carrier = patchOf(mesh, wall);
        const r = await subtract(meshVerbContext(mesh), { other: await box([-3, -3, 1], [3, 3, 2]) });
        expect(r.ok, r.error?.code).toBe(true);
        const pieces = curvedFaces(mesh);
        expect(pieces).toHaveLength(2);
        // Both pieces are on the wall's carrier, which kept its surface.
        for (const p of pieces) {
            expect(patchOf(mesh, p).id).toBe(carrier.id);
            expect(patchOf(mesh, p).surface).toEqual(carrier.surface);
        }
        // The name from before the cut matches both pieces (a split), and each piece's own name one.
        expect(resolveFaceName(mesh, before).sort()).toEqual([...pieces].sort());
        const names = expectRoundTrip(mesh, 'slab cut');
        for (const p of pieces) {
            expect(names.get(p)!.on).toBe(carrier.id);
            expect(names.get(p)!.sides).toHaveLength(1);
            expect(mesh.records.carriers.plane(names.get(p)!.sides[0].carrier)).toBeDefined();
        }
    });

    it('tells apart the pieces of a sheet split along a ruling by a trace in the patch domain', async () => {
        const mesh = new HalfEdgeMesh();
        const history = new MeshHistory();
        const ctx = meshVerbContext(mesh, history);
        const arc = await draw.arcCenterRadius(ctx, { center: [0, 0, 0], start: [2, 0, 0], normal: [0, 0, 1], sweepDegrees: 180 });
        expect(arc.ok).toBe(true);
        const edges = [...new Set(arc.created.halfEdges.map((h) => mesh.halfEdges.get(h)!.id))];
        expect((await offset(ctx, { mode: 'group', edgeIds: edges, vector: [0, 0, 4] })).ok).toBe(true);
        const [sheet] = curvedFaces(mesh);
        const carrier = patchOf(mesh, sheet);
        const before = describeFaceName(mesh, sheet)!;
        // Split the sheet along its ruling at a quarter turn.
        const at = (z: number) => [...mesh.halfEdges.values()].find((h) => h.curve.type === 'arc' && h.face?.id === sheet
            && Math.abs(h.vertex.position.z - z) < 1e-9 && Math.abs((h.twin?.vertex ?? h.prev!.vertex).position.z - z) < 1e-9)!;
        expect(history.execute(new SnapshotCommand(mesh, () => {
            const lo = mesh.splitEdge(at(0), new Vector3(0, 2, 0));
            const hi = mesh.splitEdge(at(4), new Vector3(0, 2, 4));
            mesh.splitFace(mesh.faces.get(sheet)!, lo, hi);
        }, 'Split Along Ruling'))).toBe(true);
        expect(validateMesh(mesh)).toEqual([]);
        const pieces = curvedFaces(mesh);
        expect(pieces).toHaveLength(2);
        for (const p of pieces) expect(patchOf(mesh, p).id).toBe(carrier.id);
        expect(resolveFaceName(mesh, before).sort()).toEqual([...pieces].sort());
        const names = expectRoundTrip(mesh, 'ruling split');
        // Nothing but the ruling parts them: each piece is named by its side of a trace.
        const t = mesh.records.carriers;
        for (const p of pieces) {
            const sides = names.get(p)!.sides;
            expect(sides).toHaveLength(1);
            const trace = t.trace(sides[0].carrier);
            expect(trace?.host).toBe(carrier.id);
            // The trace is the ruling: one `u` all along it in the domain.
            expect(Math.abs(trace!.a[0] - trace!.b[0])).toBeLessThan(1e-6);
        }
        expect(names.get(pieces[0])!.sides[0].side).toBe(-names.get(pieces[1])!.sides[0].side);
    });

    it('follows a pushed wall: its carrier moves to the new surface and old names resolve to it', async () => {
        const { mesh, wall, history } = await cylinder();
        const names = expectRoundTrip(mesh, 'before push');
        const carrier = patchOf(mesh, wall);
        const r = await offset(meshVerbContext(mesh, history), { mode: 'push', faceIds: [wall], distance: 0.5 });
        expect(r.ok, r.error?.code).toBe(true);
        const walls = curvedFaces(mesh);
        expect(walls).toHaveLength(1);
        const moved = patchOf(mesh, walls[0]);
        expect(moved.id).toBe(carrier.id);
        // The carrier holds the rebuilt surface: a point on the new wall is on it.
        const p = new Vector3(2.5, 0, 2);
        expect(patchFoot(moved.surface, p).point.distanceTo(p)).toBeLessThan(1e-6);
        expect(resolveFaceName(mesh, names.get(wall)!)).toEqual(walls);
        expectRoundTrip(mesh, 'after push');
    });

    it('saves, loads, undoes and redoes patch and trace carriers', async () => {
        const { mesh, history } = await cylinder();
        const ctx = meshVerbContext(mesh, history);
        expect((await subtract(ctx, { other: await box([-3, -3, 1], [3, 3, 2]) })).ok).toBe(true);
        const names = expectRoundTrip(mesh, 'cut');
        const table = mesh.records.carriers;
        expect([...table.carriers.values()].some((c) => c.kind === 'patch')).toBe(true);
        expect([...table.carriers.values()].some((c) => c.kind === 'trace')).toBe(true);

        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        expect(sameCarrierTable(copy.records.carriers, table)).toBe(true);
        for (const [id, n] of names) expect(resolveFaceName(copy, n), `loaded: ${id}`).toEqual([id]);

        history.undo();
        expect(curvedFaces(mesh)).toHaveLength(1);
        history.redo();
        expect(sameCarrierTable(mesh.records.carriers, table)).toBe(true);
        for (const [id, n] of names) expect(resolveFaceName(mesh, n), `redone: ${id}`).toEqual([id]);
    });
});
