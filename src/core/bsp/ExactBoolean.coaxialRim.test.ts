/**
 * A quarter cylinder cut by a box whose faces lie a hair off its cap and
 * its flat side (the cylinder moved off the grid by 1e-6, the box turned
 * by 1e-7; a Bake intersect the verb fuzzer found). One end of the cut
 * rim is welded onto the box's edge and the other keeps the cylinder's
 * own position, so the re-fitted rim is tilted from the other rim by
 * 6e-7 rad: no longer coaxial to rounding, and the wall was certified
 * `measured`, a silent loss of paper. Its rails are coaxial circles in
 * step within the face's planarity band, which is what the kernel reads as
 * one surface, so the wall is still a circular cylinder: `recognized`.
 * The second case is a Bake subtract with the same rim.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { meshDifference, meshIntersection } from './MeshBoolean';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

const fixture = JSON.parse(readFileSync(new URL('./ExactBoolean.coaxialRim.fixture.json', import.meta.url), 'utf-8'));

function operands(key: 'intersect' | 'subtract'): [HalfEdgeMesh, HalfEdgeMesh] {
    const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
    meshFromJSON(a, fixture[key].a);
    meshFromJSON(b, fixture[key].b);
    return [a, b];
}

/** The curved faces of `mesh` that are not paper, with their certificates. */
function notPaper(mesh: HalfEdgeMesh): string[] {
    const curved = [...mesh.faces.values()].filter((f) => f.surface.kind === 'ruled' || f.surface.kind === 'trimmed-rail');
    expect(curved.length).toBeGreaterThan(0);
    return curved.map((f) => [f.id, developabilityCertificate(mesh, f)] as const).filter(([, c]) => !isPaperCertificate(c)).map(([id, c]) => `${id} ${c}`);
}

describe('a cylinder cut by a box a hair off its cap and side', () => {
    it('an intersection keeps its cut wall paper', () => {
        const [box, cylinder] = operands('intersect');
        const r = meshIntersection(box, cylinder, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(notPaper(r.mesh)).toEqual([]);
    }, 60_000);

    it('a difference keeps its cut wall paper', () => {
        const [a, b] = operands('subtract');
        const r = meshDifference(a, b, { exactFirst: true });
        if (!r.ok) throw new Error(`${r.reason}: ${r.detail}`);
        expect(r.engine?.used).toBe('exact');
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(notPaper(r.mesh)).toEqual([]);
    }, 60_000);
});
