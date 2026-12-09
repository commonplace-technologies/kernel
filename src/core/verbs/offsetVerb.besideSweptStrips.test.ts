/**
 * A push on a face of a faceted sweep that turns tighter than its profile
 * leaves the swept strips beside it paper. A strip is paper only for where
 * its corners stand; a push that moved the corners it shares with its
 * neighbors in place twisted three of them off paper, which an authoring
 * verb must not leave. The push carves the face instead.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { developabilityCertificate, isPaperCertificate } from '../analysis/DevelopabilityCertificate';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { pushFaceParams, pushFaceVerb } from './offsetVerb';
import { pathSweep } from './pathSweepVerb';
import { activeMesh } from './VerbCore';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

/** A square 1.5 wide in z = 0 swept along a path that turns tighter than it. */
async function sweptSquare(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh }> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const s = 0.75;
    const v0 = mesh.addVertex(new Vector3(-s, -s, 0));
    const v1 = mesh.makeEdgeVertex(v0, new Vector3(s, -s, 0)).vertex;
    const v2 = mesh.makeEdgeVertex(v1, new Vector3(s, s, 0)).vertex;
    const v3 = mesh.makeEdgeVertex(v2, new Vector3(-s, s, 0)).vertex;
    const profile = mesh.makeFaceEdge(v3, v0).face!;
    const path = [new Vector3(0, 0, 1), new Vector3(-1, -0.5, 0), new Vector3(-1.5, -1, -1)];
    let at = mesh.addVertex(path[0]);
    const pathEdgeIds: string[] = [];
    for (const p of path.slice(1)) {
        const { edge, vertex } = mesh.makeEdgeVertex(at, p);
        pathEdgeIds.push(edge.id);
        at = vertex;
    }
    const r = await pathSweep(ctx, { profileFaceId: profile.id, pathEdgeIds });
    if (!r.ok) throw new Error(`sweep refused: ${r.error?.code}`);
    return { ctx, mesh };
}

const paperIds = (mesh: HalfEdgeMesh) => [...mesh.faces.values()]
    .filter((f) => isPaperCertificate(developabilityCertificate(mesh, f))).map((f) => f.id);

describe('push beside a faceted sweep\'s strips', () => {
    it('leaves every strip it does not remove paper, whichever face it pushes', async () => {
        const count = (await sweptSquare()).mesh.faces.size;
        let pushed = 0;
        for (let i = 0; i < count; i++) {
            const { ctx, mesh } = await sweptSquare();
            const face = [...mesh.faces.values()][i];
            const before = paperIds(mesh);
            const r = await pushFaceVerb(ctx, pushFaceParams.parse({ faceId: face.id, distance: -0.75 }));
            if (!r.ok) continue;
            pushed++;
            expect(validateMesh(mesh, '+1'), `face ${i}`).toEqual([]);
            const lost = before.filter((id) => {
                const f = mesh.faces.get(id);
                return f && !isPaperCertificate(developabilityCertificate(mesh, f));
            });
            expect(lost, `face ${i}`).toEqual([]);
        }
        expect(pushed).toBeGreaterThan(0);
    }, 300_000);
});
