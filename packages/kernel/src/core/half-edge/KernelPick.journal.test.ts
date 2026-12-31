/**
 * ADR-120 P3 — the pick's sphere cache, kept by the change journal.
 *
 * The journal is on by default (decision 2026-10-24; a build with
 * `VITE_KERNEL_JOURNAL=0` turns it off); this file switches it on for the
 * meshes it builds (`setKernelJournal`) whatever the run's switch says, so
 * the cache runs on every CI pass. Under
 * vitest every sphere read from the cache is also checked against a fresh
 * one (`KernelPick`'s oracle), so a stale sphere throws.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { KERNEL_SELF_CHECKS } from '../hostEnvironment';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { kernelPick, type KernelPick } from './KernelPick';
import { addCuboidShell } from './CuboidBuilder';
import { JournaledFace, setKernelJournal } from './KernelJournal';
import { computeFaceBoundingSphere, type FaceBoundingSphere } from './FaceBounds';
import './CurvedSurfaceBuilders';

let was = false;
beforeAll(() => { was = setKernelJournal(true); });
afterAll(() => { setKernelJournal(was); });

type Sphere = FaceBoundingSphere;

/** The pick's sphere rows (`FaceSphereTable`), read for the test. */
function rows(pick: KernelPick): { valid: Uint8Array; spheres: Float64Array } {
    return (pick as unknown as { spheres: { valid: Uint8Array; spheres: Float64Array } }).spheres;
}

/** Spoil a face's cached sphere in its row. */
function spoil(pick: KernelPick, face: JournaledFace): void {
    rows(pick).spheres[face._slot * 4] = NaN;
}

function sweep(pick: KernelPick): Map<string, Sphere> {
    const out = new Map<string, Sphere>();
    pick.forEachFaceSphere((id, s) => { out.set(id, { ...s }); });
    return out;
}

function boxes(n: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) {
        addCuboidShell(mesh, { min: new Vector3(i * 2, 0, 0), max: new Vector3(i * 2 + 1, 1, 1) });
    }
    return mesh;
}

function fresh(mesh: HalfEdgeMesh): Map<string, Sphere> {
    const out = new Map<string, Sphere>();
    for (const f of mesh.faces.values()) {
        const s: Sphere = { cx: 0, cy: 0, cz: 0, maxRsq: 0 };
        computeFaceBoundingSphere(f, null, s);
        out.set(f.id, s);
    }
    return out;
}

describe('KernelPick sphere cache (ADR-120 P3)', () => {
    it('runs on journaled faces', () => {
        const mesh = boxes(2);
        expect([...mesh.faces.values()].every((f) => f instanceof JournaledFace)).toBe(true);
        const pick = kernelPick(mesh)!;
        sweep(pick);
        expect([...rows(pick).valid].every((x) => x === 1)).toBe(true);
        expect(rows(pick).valid.length).toBe(mesh.faces.size);
    });

    it('re-reads the faces around a moved corner and keeps the rest', () => {
        const mesh = boxes(3);
        const pick = kernelPick(mesh)!;
        sweep(pick);
        const v = [...mesh.vertices.values()][0];
        const near = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).includes(v)) as JournaledFace[];
        const far = [...mesh.faces.values()].find((f) => !near.includes(f as JournaledFace)) as JournaledFace;
        expect(near.length).toBe(3);
        v.position.z += 0.5; // in place: journaled through the vertex's own point
        // A near face's cached sphere is not read again: spoiling it is harmless.
        for (const f of near) spoil(pick, f);
        expect(sweep(pick)).toEqual(fresh(mesh));
        // A far face's is read from the cache (the oracle catches the spoiled value).
        spoil(pick, far);
        if (KERNEL_SELF_CHECKS) expect(() => sweep(pick)).toThrow(/stale sphere/);
    });

    it('follows faces added and removed between sweeps', () => {
        const mesh = boxes(2);
        const pick = kernelPick(mesh)!;
        sweep(pick);
        addCuboidShell(mesh, { min: new Vector3(10, 0, 0), max: new Vector3(11, 2, 3) });
        expect(sweep(pick)).toEqual(fresh(mesh));
        mesh.fromJSON(mesh.toJSON()); // clears and refills every map
        expect(sweep(pick)).toEqual(fresh(mesh));
        const gone = [...mesh.faces.values()][3];
        mesh.faces.delete(gone.id); // the order changes: the rows are rebuilt
        expect([...sweep(pick).keys()]).toEqual([...mesh.faces.keys()]);
        expect(sweep(pick)).toEqual(fresh(mesh));
    });

    it('culls by a reach of a ray, from the rows, and still checks the rows it culls', () => {
        const mesh = boxes(4);
        const pick = kernelPick(mesh)!;
        // A ray down through the second box only.
        const near = { ox: 2.5, oy: 0.5, oz: 10, dx: 0, dy: 0, dz: -1, base: 0, slope: 0, rel: 0 };
        const seen = new Set<string>();
        for (let pass = 0; pass < 2; pass++) { // the rows are built, then read
            seen.clear();
            pick.forEachFaceSphere((id) => { seen.add(id); }, { near });
            const box = [...mesh.faces.values()].filter((f) => mesh.getFaceVertices(f).every((v) => v.position.x > 1.5 && v.position.x < 3.5));
            expect([...seen].sort()).toEqual(box.map((f) => f.id).sort());
        }
        // A spoiled row the cull would skip is caught all the same.
        const far = [...mesh.faces.values()].find((f) => !seen.has(f.id)) as JournaledFace;
        spoil(pick, far);
        if (KERNEL_SELF_CHECKS) expect(() => pick.forEachFaceSphere(() => {}, { near })).toThrow(/stale sphere/);
    });

    // The oracle is a self-check: a shipped kernel trusts the cache.
    it.skipIf(!KERNEL_SELF_CHECKS)('throws on a sphere the journal could not see change (the oracle is live)', () => {
        const mesh = boxes(1);
        const pick = kernelPick(mesh)!;
        sweep(pick);
        const v = [...mesh.vertices.values()][0];
        // Behind the journal's back: the slot under the accessor.
        (v.position as unknown as { _z: number })._z += 1;
        expect(() => sweep(pick)).toThrow(/stale sphere/);
    });
});
