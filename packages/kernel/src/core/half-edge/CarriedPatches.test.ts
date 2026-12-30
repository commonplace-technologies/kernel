/**
 * ADR-002 (D4 amended 2026-12-09) — doubly curved patches are carried, not
 * guaranteed. This pins the contract `docs/kernel/QUERY.md` states for a
 * face whose `FaceRecord.carried` is `true`, on OpenCASCADE's own STEP
 * files (`test-models/import/step/occt/`):
 *
 * Carried exactly: a rigid move, any affine map, a save and load, a STEP
 * write and read keep the patch's own surface, and the exact Boolean cuts
 * it along its true intersection (no facets); the volume follows.
 *
 * Not guaranteed: it never unrolls exactly, a push shifts it rigidly or is
 * refused with a code, and an edge treatment refuses its edges.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Matrix4, Vector3 } from '../math/linear';
import { beforeAll, describe, expect, it } from 'vitest';
import '../kernel';
import { MeshHistory, meshVerbContext } from '../commands/MeshHistory';
import { erase, fillet, offset, subtract, transformEntities, unfold, move } from '../kernelApi';
import { loadKernel } from '../kernelLoad';
import { readStep, writeStep } from '../../../../kernel-step/src/stepApi';
import { addCuboidShell } from './CuboidBuilder';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { kernelQuery } from './KernelQuery';
import { computeMassProperties } from './MassProperties';
import { validateMesh } from './MeshValidator';
import { meshOf } from './ModelTable';
import { modelOf } from '../Model';

const OCCT = join(__dirname, '../../../../../test-models/import/step/occt');
/** Files whose faces include doubly curved patches: Bézier octants, NURBS fillets, a lofted wall, a torus. */
const FILES = ['sphere', 'torus', 'box-filleted-nurbs', 'cylinder-nurbs', 'loft-cubic', 'sphere-nurbs'];

const volume = (m: HalfEdgeMesh) => computeMassProperties(m).volume!;
const carriedFaces = (m: HalfEdgeMesh): Face[] => {
    const q = kernelQuery(m);
    return [...m.faces.values()].filter((f) => q.face(f.id)!.carried);
};
const ctx = (m: HalfEdgeMesh) => meshVerbContext(m, new MeshHistory());

async function load(name: string): Promise<HalfEdgeMesh> {
    const r = await readStep(new TextEncoder().encode(readFileSync(join(OCCT, `${name}.step`), 'latin1')));
    if (!r.ok) throw new Error(`${name}: not read`);
    return meshOf(r.bodies[0].model);
}

/** The middle of a face's corners, and the size of the whole mesh. */
function placeOf(m: HalfEdgeMesh, f: Face): { at: Vector3; size: number } {
    const at = new Vector3();
    const vs = m.getFaceVertices(f);
    for (const v of vs) at.add(v.position);
    at.divideScalar(vs.length);
    const lo = new Vector3(Infinity, Infinity, Infinity), hi = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of m.vertices.values()) { lo.min(v.position); hi.max(v.position); }
    return { at, size: hi.distanceTo(lo) };
}

beforeAll(async () => { await loadKernel(); });

describe.each(FILES)('a carried patch: %s', (name) => {
    it('says so in its record; a flat face does not', async () => {
        const m = await load(name);
        const q = kernelQuery(m);
        expect(carriedFaces(m).length).toBeGreaterThan(0);
        for (const f of m.faces.values()) {
            const r = q.face(f.id)!;
            if (r.surface === 'planar' || r.surface === 'ruled' || r.surface === 'trimmed-rail') expect(r.carried).toBe(false);
        }
    });

    it('is carried exactly through a move, a stretch, a save and a STEP round trip', async () => {
        const m = await load(name);
        const v0 = volume(m), n0 = carriedFaces(m).length;
        expect((await move(ctx(m), { matrix: new Matrix4().makeRotationZ(0.4).setPosition(1, -2, 3) })).ok).toBe(true);
        expect(Math.abs(volume(m) - v0) / v0).toBeLessThan(1e-9);
        expect((await transformEntities(ctx(m), { entityIds: [...m.vertices.keys()], matrix: new Matrix4().makeScale(1, 1, 2) })).ok).toBe(true);
        expect(Math.abs(volume(m) - 2 * v0) / v0).toBeLessThan(1e-9);
        expect(carriedFaces(m)).toHaveLength(n0);
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
        expect(carriedFaces(loaded)).toHaveLength(n0);
        expect(Math.abs(volume(loaded) - 2 * v0) / v0).toBeLessThan(1e-9);
        const w = writeStep([{ model: modelOf(m) }], { name: 'carried' });
        expect(w.ledger.filter((e) => e.subject === 'faces' && e.effect !== 'kept')).toEqual([]);
        const back = await readStep(new TextEncoder().encode(w.text));
        expect(back.ok).toBe(true);
        if (back.ok) expect(Math.abs(volume(meshOf(back.bodies[0].model)) - 2 * v0) / v0).toBeLessThan(1e-6);
    }, 120_000);

    it('is cut exactly by a Boolean: the patch stays a patch, with no facets', async () => {
        const m = await load(name);
        const f = carriedFaces(m)[0];
        const { at, size } = placeOf(m, f);
        const h = 0.15 * size;
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: at.clone().subScalar(h), max: at.clone().addScalar(h) });
        const faces0 = m.faces.size, v0 = volume(m);
        const r = await subtract(ctx(m), { other: box });
        expect(r.ok).toBe(true);
        expect(r.ok && r.value).toMatchObject({ engine: 'exact', faceted: 0 });
        expect(volume(m)).toBeLessThan(v0);
        expect(carriedFaces(m).length).toBeGreaterThan(0);
        // A box adds at most its six sides and splits what it crosses; facets would add hundreds of faces.
        expect(m.faces.size).toBeLessThanOrEqual(faces0 + 12);
        expect(validateMesh(m, '+1', { expectClosed: true })).toEqual([]);
    }, 120_000);

    it('erasing one of its edges takes its faces and their (u, v) trims with them', async () => {
        const m = await load(name);
        const edge = m.getFaceHalfEdges(carriedFaces(m)[0])[0];
        expect((await erase(ctx(m), { entityIds: [edge.id] })).ok).toBe(true);
        // Before 2026-12-09 the trims stayed on the face-less halves (validator rule 27(e)).
        expect(validateMesh(m, '+1', { expectClosed: false })).toEqual([]);
    }, 120_000);

    it('is not guaranteed: never unrolled exactly, a push shifts or refuses, a fillet refuses', async () => {
        const m = await load(name);
        const f = carriedFaces(m)[0];
        const exact = unfold(m, [f.id], { exactOnly: true });
        expect(exact.islands).toHaveLength(0);
        expect(exact.refused.map((x) => x.code)).toEqual([expect.stringMatching(/^(not-exact|not-developable|failed)$/)]);
        const { size } = placeOf(m, f);
        for (const distance of [0.05 * size, -0.05 * size]) {
            const copy = m.clone();
            const n0 = carriedFaces(copy).length;
            const r = await offset(ctx(copy), { mode: 'push', faceIds: [f.id], distance });
            if (r.ok) {
                // A rigid shift: the patch keeps its shape. Pushed in, it may cross the patch beside it and leave that one in pieces.
                expect(carriedFaces(copy).length).toBeGreaterThanOrEqual(n0);
                if (distance > 0) expect(carriedFaces(copy)).toHaveLength(n0);
                expect(validateMesh(copy, '+1', { expectClosed: true })).toEqual([]);
            } else expect(['cannot-build', 'removes-solid']).toContain(r.error?.code);
        }
        const edge = m.getFaceHalfEdges(f)[0];
        const r = await fillet(ctx(m.clone()), { kind: 'edge', edgeId: edge.id, radius: 0.02 * size });
        expect(r.ok).toBe(false);
    }, 120_000);
});
