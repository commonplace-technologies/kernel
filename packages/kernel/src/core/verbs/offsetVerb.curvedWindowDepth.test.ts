/**
 * A window drawn on a cylinder, pushed in by Offset at every depth
 * (ADR-026 Phase 2(b), retired 2026-12-06: `SubRegionReach`).
 *
 * Short of the wall's focal distance (its radius) the window is recessed
 * along the wall's normals. Past it, and short of the far side, it is cut
 * straight in: before, the recess went on past the axis and its floor
 * turned inside out (validator-clean, the wrong solid). Past the far side
 * under part of the window it is cut through there only (a strip of floor
 * is left between two openings); past it everywhere, through. Each result
 * is checked against its volume worked out by hand, and is one solid: a
 * cutter that started below the wall's bulge between the window's corners
 * used to leave that bulge behind as a loose sliver.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadKernel } from '../kernelLoad';
import { cylinderWall, surfaceAt } from '../bsp/TessellationGateway.hostPatch.testutil';
import { planOffset } from '../half-edge/OffsetPlan';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../half-edge/MeshSurfaceTrimEdges';
import { meshVerbContext } from '../commands/MeshHistory';
import { activeMesh } from './VerbCore';
import { pushFaceVerb } from './offsetVerb';

beforeAll(async () => { await loadHostPatchImpl(); await loadKernel(); }, 30_000);

const R = 5;
const HEIGHT = 1.6 * R;
/** The window: an eighth of the way round (45°), from 0.3 to 0.6 of the height. */
const U0 = 0.1;
const U1 = 0.225;
const WINDOW_HEIGHT = 0.3 * HEIGHT;
const HALF_ANGLE = Math.PI * (U1 - U0);

function windowOnCylinder() {
    const ctx = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const w = cylinderWall('window', R, HEIGHT);
    mesh.fromJSON(w.mesh.toJSON());
    const host = mesh.faces.get(w.host.id)!;
    const corners = [[U0, 0.3], [U1, 0.3], [U1, 0.6], [U0, 0.6]].map(([u, v]) => mesh.addVertex(surfaceAt(host, u, v)));
    const drawn: HalfEdge[] = [];
    for (let i = 0; i < 4; i++) {
        const segs = sketchDrawSegment(mesh, corners[i], corners[(i + 1) % 4]);
        for (const seg of segs) retagEdgeAsSurfaceTrim(mesh, seg, mesh.faces.get(host.id)!);
        drawn.push(...segs);
    }
    const pane = [...mesh.faces.values()].find((f) => f.id !== host.id
        && mesh.getFaceHalfEdges(f).some((h) => drawn.includes(h) || drawn.includes(h.twin!)))!;
    pane.surface = { kind: 'host-patch', hostFaceId: host.id, offset: 0 };
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    return { ctx, mesh, pane };
}

/** What a straight cut `d` deep (from the window's corners, along its middle radius) removes. */
function straightCut(d: number): number {
    const a = R * Math.sin(HALF_ANGLE);
    const floor = R * Math.cos(HALF_ANGLE) - d;
    const n = 20000;
    let s = 0;
    for (let i = 0; i < n; i++) {
        const y = -a + ((i + 0.5) * 2 * a) / n;
        const top = Math.sqrt(R * R - y * y);
        s += Math.max(0, top - Math.max(floor, -top));
    }
    return (WINDOW_HEIGHT * s * 2 * a) / n;
}

describe('Offset of a window on a cylinder, by depth', () => {
    const full = Math.PI * R * R * HEIGHT;

    it('short of the focal distance: a recess along the wall', async () => {
        const { ctx, mesh, pane } = windowOnCylinder();
        expect(planOffset(mesh, pane, -3).kind).toBe('sub-region-bump');
        expect((await pushFaceVerb(ctx, { faceId: pane.id, distance: -3 })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        // The recess is the annular sector from radius 5 to 2 over 45°,
        // its floor's top and bottom edges chords of the radius-2 circle.
        const r = R - 3;
        const sector = HALF_ANGLE * (R * R - r * r);
        const segment = (r * r / 2) * (2 * HALF_ANGLE - Math.sin(2 * HALF_ANGLE));
        expect(computeSignedVolume(mesh)).toBeCloseTo(full - (sector + segment) * WINDOW_HEIGHT, 3);
    }, 60_000);

    it.each([6, 8.5])('past the focal distance, short of the far side (%s): cut straight in', async (d) => {
        const { ctx, mesh, pane } = windowOnCylinder();
        expect(planOffset(mesh, pane, -d).kind).toBe('composer-carve');
        expect((await pushFaceVerb(ctx, { faceId: pane.id, distance: -d })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 0 });
        expect(computeSignedVolume(mesh)).toBeCloseTo(full - straightCut(d), 3);
        // Not faceted: two caps, the wall, the pocket's floor and four sides.
        expect(mesh.faces.size).toBe(8);
    }, 60_000);

    it('past the far side under the window\'s edges only: cut through there, a strip of floor left between', async () => {
        const { ctx, mesh, pane } = windowOnCylinder();
        const plan = planOffset(mesh, pane, -9.5);
        expect(plan.kind).toBe('through-cut');
        // The nearest far side is under the window's side edges, not its middle.
        if (plan.kind === 'through-cut') expect(plan.depth).toBeCloseTo(2 * R * Math.cos(HALF_ANGLE), 3);
        expect((await pushFaceVerb(ctx, { faceId: pane.id, distance: -9.5 })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 2 });
        expect(computeSignedVolume(mesh)).toBeCloseTo(full - straightCut(9.5), 3);
    }, 60_000);

    it('past the far side everywhere: through, one solid (no sliver of the wall left over the window)', async () => {
        const { ctx, mesh, pane } = windowOnCylinder();
        expect(planOffset(mesh, pane, -12).kind).toBe('through-cut');
        expect((await pushFaceVerb(ctx, { faceId: pane.id, distance: -12 })).error).toBeUndefined();
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(computeEulerPoincareCounts(mesh)).toMatchObject({ C: 1, G: 1 });
        expect(computeSignedVolume(mesh)).toBeCloseTo(full - straightCut(12), 3);
    }, 60_000);
});
