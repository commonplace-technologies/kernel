/**
 * A push whose cut leaves a facet lying on the pushed solid's face, its
 * sample near that face's edge (Thingi10K 129908, read from its STL, its
 * first face pushed out by 0.124). The facet's sample reads on the other
 * solid; of the points around it, five of eight read on and three past
 * the face's edge read out. Read as a touch, the facet went out, and the
 * result was undone as not a valid solid. Points on in directions that are
 * not one line are an area on a face: the facet goes to its sense, and the
 * push builds, as it did before the touch read.
 */
import { beforeAll, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { pushFaceVerb } from './offsetVerb';
import { activeMesh } from './VerbCore';
import fixture from './offsetVerb.facetOnFaceBesideEdge.fixture.json' with { type: 'json' };

beforeAll(async () => { await loadKernel(); await loadDevelopedArcEvaluator(); });

/** The solid as `HalfEdgeMesh.toJSON` writes it, from the fixture's positions and face loops. */
function solidJSON(positions: number[][], faces: number[][]) {
    const vertices = positions.map((position, i) => ({ id: `v${i}`, position, halfEdge: '' }));
    const halfEdges: Array<{ id: string; vertex: string; twin: string; next: string; prev: string; face: string }> = [];
    const byEnds = new Map<string, number>();
    const outFaces = faces.map((loop, f) => {
        const first = halfEdges.length;
        loop.forEach((from, k) => {
            const to = loop[(k + 1) % loop.length];
            const id = halfEdges.length;
            halfEdges.push({
                id: `h${id}`, vertex: `v${to}`, twin: '', face: `f${f}`,
                next: `h${first + ((k + 1) % loop.length)}`, prev: `h${first + ((k + loop.length - 1) % loop.length)}`,
            });
            byEnds.set(`${from}>${to}`, id);
            if (!vertices[from].halfEdge) vertices[from].halfEdge = `h${id}`;
        });
        return { id: `f${f}`, outerLoop: `h${first}`, innerLoops: [] };
    });
    faces.forEach((loop) => loop.forEach((from, k) => {
        const to = loop[(k + 1) % loop.length];
        halfEdges[byEnds.get(`${from}>${to}`)!].twin = `h${byEnds.get(`${to}>${from}`)!}`;
    }));
    return { vertices, halfEdges, faces: outFaces };
}

it('pushing out the first face of Thingi10K 129908 builds a valid, larger solid', async () => {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    mesh.fromJSON(solidJSON(fixture.positions, fixture.faces) as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    const before = computeMassProperties(mesh).volume;
    const r = await pushFaceVerb(ctx, { faceId: 'f0', distance: fixture.distance });
    expect(r.ok, JSON.stringify(r)).toBe(true);
    const after = activeMesh(ctx);
    expect(validateMesh(after, '+1', { expectClosed: true })).toEqual([]);
    expect(computeMassProperties(after).volume).toBeGreaterThan(before);
}, 240_000);
