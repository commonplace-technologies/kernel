/**
 * A push on an all-flat part loads the Boolean sweep and drill before it
 * runs. The grow fallback's exact fuse (`fuseGrownPrismExactly`) can be
 * reached from any push; when its carver had not landed, the fallback
 * took a different refusal, so the result depended on whether an earlier
 * edit in the process had happened to load it (Thingi10K 41713 and 51352
 * refused `offset.sheet-wall-overlap` alone and `offset.fuse-not-exact`
 * after other corpus cases, 2026-11-22). Runs isolated
 * it needs a module graph in which
 * nothing has loaded the chunk yet.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { railSweepOrNull } from '../scene/railSweepLoader';
import { prepareOffset } from './offsetStep';
import { offsetParams } from './offsetVerb';
import { activeMesh } from './VerbCore';

describe('a push loads its exact fuse before it runs', () => {
    it('loads the sweep and drill for a face of an all-flat box', async () => {
        const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const top = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.z - 1) < 1e-9));
        expect(top).toBeDefined();
        await prepareOffset(ctx, offsetParams.parse({ mode: 'push', faceIds: [top!.id], distance: 0.5 }));
        expect(railSweepOrNull()).not.toBeNull();
    }, 60_000);
});
