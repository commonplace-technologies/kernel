/**
 * A sweep along a polyline that turns back on itself, sharper than its
 * profile is wide: the legs, mitered at the corner, run through each other.
 * The commit's imprint cuts the result where it crosses itself, resolving
 * it as the solid its surface encloses (ADR-108 Layer 4).
 *
 * After that cut, the imprint read what the result is made of off the
 * sweep's own record, which does not list what the cut made: the kernel's
 * self-check caught the difference and threw, the cut was put back, and
 * the sweep stood crossing itself, with no notice (fuzz hunt 13ba2c012f,
 * run 110; the solid's top then could not be imprinted). It is read off
 * the mesh now.
 */
import { expect, it } from 'vitest';
import { Model, draw, loadKernel, saveModel, sweep, validate } from '../../kernel/experimental';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';

it('a square swept along a path that turns back by 162°: its crossings are cut, and nothing crosses after', async () => {
    await loadKernel();
    const model = new Model();
    const square = await draw.rectangle(model, { corners: [[-0.25, -0.25, 0], [0.25, -0.25, 0], [0.25, 0.25, 0], [-0.25, 0.25, 0]] });
    const path = await draw.line(model, { points: [[0, 0, 1], [1, -0.5, 1], [0.5, 0, 1]] });
    if (!square.ok || !path.ok) throw new Error('the profile or the path was not drawn');
    const r = await sweep(model, { profileFaceId: square.created.faces[0], pathEdgeIds: path.created.halfEdges });
    expect(r.ok).toBe(true);
    expect((await validate(model)).problems).toEqual([]);
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(saveModel(model).mesh as Parameters<HalfEdgeMesh['fromJSON']>[0]);
    const { COMMIT_IMPRINT_IMPL } = await loadCommitImprint();
    expect(COMMIT_IMPRINT_IMPL.findSelfCrossings(mesh, [...mesh.faces.keys()]).filter((c) => c.kind === 'crossing')).toEqual([]);
}, 120_000);
