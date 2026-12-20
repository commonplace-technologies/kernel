/**
 * `computeSignedVolume` on a shell with twisted ruled quads (loft between
 * a rectangle and a turned rectangle). A twisted straight-edged quad is a
 * bilinear patch: its flux is the mean of its two diagonal fans, and the
 * single corner fan read 3.32 for a solid of 4.74 (verb fuzz, 2026-11-17).
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import { Vector3 } from '../math/linear';
import { loft, loftParams } from '../verbs/loftVerb';
import { activeMesh } from '../verbs/VerbCore';
import { computeSignedVolume } from './MeshValidator';
import { computeFaceMoments } from './FaceArea';
import { M_Q } from './SurfaceMoments';

function quad(mesh: HalfEdgeMesh, pts: Vector3[]): string {
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < pts.length; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    return mesh.makeFaceEdge(prev, v0).face!.id;
}

/** The bilinear patch's own volume, by the faces' moments. */
function momentVolume(mesh: HalfEdgeMesh): number {
    let q = 0;
    for (const f of mesh.faces.values()) q += computeFaceMoments(mesh, f, new Vector3())[M_Q];
    return q / 3;
}

async function twistedLoft(turn: number): Promise<HalfEdgeMesh> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const a = quad(mesh, [new Vector3(0, 0, 0), new Vector3(2, 0, 0), new Vector3(2, 1, 0), new Vector3(0, 1, 0)]);
    const c = Math.cos(turn), s = Math.sin(turn);
    const o = new Vector3(1, 1, 3);
    const x = new Vector3(c, s, 0), y = new Vector3(-s, c, 0);
    const b = quad(mesh, [
        o.clone(),
        o.clone().addScaledVector(x, 1),
        o.clone().addScaledVector(x, 1).addScaledVector(y, 1.5),
        o.clone().addScaledVector(y, 1.5),
    ]);
    const r = await loft(ctx, loftParams.parse({ sourceFaceId: a, targetFaceIds: [b] }));
    expect(r.error).toBeUndefined();
    return mesh;
}

describe('computeSignedVolume: twisted ruled quads', () => {
    it('a loft to a 45° turned rectangle measures the bilinear patches, not one diagonal fan each', async () => {
        const mesh = await twistedLoft(Math.PI / 4);
        expect([...mesh.faces.values()].some((f) => f.surface.kind === 'ruled')).toBe(true);
        const v = computeSignedVolume(mesh);
        expect(v).toBeCloseTo(momentVolume(mesh), 8);
    });

    it('agrees with the moment measure across turns', async () => {
        for (const deg of [0, 10, 30, 60, 90, 135]) {
            const mesh = await twistedLoft((deg * Math.PI) / 180);
            expect(computeSignedVolume(mesh)).toBeCloseTo(momentVolume(mesh), 8);
        }
    });
});
