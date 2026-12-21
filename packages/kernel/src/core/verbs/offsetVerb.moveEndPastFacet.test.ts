/**
 * Offset faces (`move`) on the end of a revolved ring sector. The end's
 * corners slide round the inner and outer walls; the inner one reaches
 * the corner where the last facet of the inner wall begins first. Past
 * that, the arc between them would run backwards and the caps would
 * cross themselves (fuzz hunt bucket e0f20209cb). A plane move never
 * changes the topology (ADR-101), so the move ends there, as it does
 * where a straight edge shrinks to nothing; up to there it is exact.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { meshVerbContext, type MeshHostContext } from '../commands/MeshHistory';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
} from '../commands/MeshPostconditionGate';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { revolveStations } from '../half-edge/RevolveExact';
import { loadKernel } from '../kernelLoad';
import { offsetParams, offsetVerb } from './offsetVerb';
import { drawRectangle } from './rectangleVerb';
import { revolveVerb } from './revolveVerb';
import { activeMesh } from './VerbCore';

beforeAll(async () => { await loadKernel(); }, 60_000);
beforeEach(() => {
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler(() => {});
});
afterEach(() => { _resetMeshPostconditionGate(); });

const DEGREES = 71;
const R0 = 1;
const R1 = 1.5;
const H = 0.5;
const END = (DEGREES * Math.PI) / 180;

/** A ring sector R0..R1 round the z axis, H high, DEGREES of a turn from +x; and its end face. */
async function sector(): Promise<{ ctx: MeshHostContext; mesh: HalfEdgeMesh; end: Face }> {
    const ctx: MeshHostContext = meshVerbContext(new HalfEdgeMesh());
    const mesh = activeMesh(ctx);
    const drawn = await drawRectangle(ctx, { corners: [[R0, 0, 0], [R1, 0, 0], [R1, 0, H], [R0, 0, H]] });
    const turned = await revolveVerb(ctx, { profile: { kind: 'face', faceId: drawn.created.faces[0] }, axis: { from: [0, 0, 0], to: [0, 0, 1] }, degrees: DEGREES });
    expect(turned.ok).toBe(true);
    // The end at DEGREES: every corner on the plane through the axis at that angle.
    const n = [-Math.sin(END), Math.cos(END)];
    const end = [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => Math.abs(v.position.x * n[0] + v.position.y * n[1]) < 1e-9)
        && mesh.getFaceVertices(f).some((v) => v.position.length() > 0.1 && Math.abs(Math.atan2(v.position.y, v.position.x) - END) < 1e-6))!;
    expect(end).toBeDefined();
    return { ctx, mesh, end };
}

/** The volume of the sector with its end plane moved `d` back toward its start (d < its inner reach). */
function expectedVolume(d: number): number {
    // The end plane at distance d from the axial plane at END, on the start's side:
    // in polar terms r·sin(END − θ) = d, θ_r = END − asin(d / r). The area of the
    // annulus sector cut by it is ∫ r (θ_r) dr = END (R1² − R0²)/2 − ∫ r asin(d/r) dr.
    const F = (r: number) => (r * r / 2) * Math.asin(d / r) + (d / 2) * Math.sqrt(r * r - d * d);
    return H * (END * (R1 * R1 - R0 * R0) / 2 - (F(R1) - F(R0)));
}

describe('Offset faces on a ring sector\'s end, past where the inner wall\'s last facet begins', () => {
    // The last facet of the inner wall begins at END − sweep/stations; the
    // inner corner reaches it when the end plane has moved R0·sin(sweep/stations).
    const stations = revolveStations(END);
    const reach = R0 * Math.sin(END / stations);

    it('moves exactly short of it', async () => {
        const { ctx, mesh, end } = await sector();
        const d = 0.9 * reach;
        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'move', faceIds: [end.id], distance: -d }));
        expect(r.ok).toBe(true);
        expect(validateMesh(mesh, '+1')).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeCloseTo(expectedVolume(d), 6);
    }, 120_000);

    it('refuses past it, naming the limit, and leaves the solid as it was', async () => {
        const { ctx, mesh, end } = await sector();
        const before = computeSignedVolume(mesh);
        const r = await offsetVerb(ctx, offsetParams.parse({ mode: 'move', faceIds: [end.id], distance: -0.5 }));
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('offset-wall-refused');
        expect(r.error?.message).toMatch(/shrink to nothing/);
        const limit = Number(r.error?.message.match(/under ([\d.e-]+)/)?.[1]);
        expect(limit).toBeCloseTo(reach, 6);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before, 12);
    }, 120_000);
});
