/**
 * One piece of a round wall pushed in moves about the wall's own axis, to
 * the smaller radius, its new sides toward the axis, as a whole round wall
 * does (decision 2026-12-27; ADR-028). It was carved as a rigid copy of the
 * piece moved along its middle normal: the copy kept its radius about a
 * moved center, the push removed more than the offset does, and pushing
 * the piece back out was refused. A rigid copy and the outward push's
 * concentric growth also left a hair between the piece and the wall (fuzz
 * hunt bucket d288001ffe), a face drawn wrong.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume } from '../half-edge/MeshValidator';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadKernel } from '../kernelLoad';
import { loadRailSweep } from './railSweepLoader';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';

beforeAll(async () => {
    await Promise.all([loadKernel(), loadRailSweep(), loadCommitImprint()]);
}, 60_000);

/** A quarter turn of a 1 × 0.5 rectangle about the z axis, its round wall in three 30° pieces. */
const QUARTER = readFileSync(new URL('./OffsetCore.roundWallPiece.fixture.json', import.meta.url), 'utf8');

/** The round wall's piece (not planar) whose arcs, of `radius`, lie between 30° and 60°. */
function piece(mesh: HalfEdgeMesh, radius: number): Face {
    const face = [...mesh.faces.values()].find((f) => f.surface.kind !== 'planar' && mesh.getFaceEdges(f, 'outer').some((h) => h.curve.type === 'arc'
        && Math.abs(h.curve.radius - radius) < 1e-9 && mesh.getFaceVertices(f, 'outer').every((v) => {
            const deg = Math.atan2(v.position.y, v.position.x) * 180 / Math.PI;
            return deg > 30 - 1e-6 && deg < 60 + 1e-6;
        })));
    if (!face) throw new Error(`no piece of radius ${radius} between 30° and 60°`);
    return face;
}

describe('a piece of a round wall pushed in', () => {
    it('moves about the axis, and pushed back out returns to the start', async () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON(JSON.parse(QUARTER));
        const ctx = meshVerbContext(mesh);
        const start = computeSignedVolume(activeMesh(ctx));
        expect((await pushFaceVerb(ctx, { faceId: piece(activeMesh(ctx), 1).id, distance: -0.5 })).error?.code ?? 'ok').toBe('ok');
        // The annular sector between radii 1 and 0.5 over 30°, 0.5 tall (a rigid copy removed 0.1294).
        const sector = (1 - 0.25) / 2 * (Math.PI / 6) * 0.5;
        expect(start - computeSignedVolume(activeMesh(ctx))).toBeCloseTo(sector, 9);
        expect((await pushFaceVerb(ctx, { faceId: piece(activeMesh(ctx), 0.5).id, distance: 0.5 })).error?.code ?? 'ok').toBe('ok');
        expect(computeSignedVolume(activeMesh(ctx))).toBeCloseTo(start, 9);
    }, 120_000);
});
