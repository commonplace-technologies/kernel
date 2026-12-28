/**
 * Offset of a `trimmed-rail` round wall whose flat ends stand a hair off
 * square to its axis (about 1e-7 rad; parts from the random-verb hunt
 * (#1019)).
 *
 *  - Its end arcs are the end faces' sections of the offset surface: the
 *    rail's circle missed the far corner by the tilt times the diameter,
 *    and the push was undone (`arc does not end at its vertices`).
 *  - Where the wall meets a curved neighbor and a flat face at a corner,
 *    the arc the neighbor shares with the flat face ends at the corner,
 *    which slides along that arc's circle: the arc now follows it.
 *
 * Independent measure for the first part: a rod of length `L` whose flat
 * side stands `h` above its axis has the volume `L (π r²/2 − 2 h r)` to
 * first order in `h` (a circular segment), checked at each pushed radius.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { planOffset } from './OffsetPlan';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import fixture from './TrimmedRailOffset.offSquare.fixture.json';
import './TrimmedRailOffset';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const load = (k: 'c5' | 'c21') => {
    const mesh = new HalfEdgeMesh();
    mesh.fromJSON(fixture[k].mesh as never);
    return { mesh, face: mesh.faces.get(fixture[k].face)! };
};
const push = (mesh: HalfEdgeMesh, face: ReturnType<typeof load>['face'], d: number) => {
    expect(planOffset(mesh, face, d).kind).toBe('rail-offset');
    trimmedRailImplOrNull()!.offset.offset(mesh, face, d);
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
};

describe('Offset of a round wall with ends a hair off square', () => {
    it.each([0.5, 0.1, -0.1, -0.2])('a half-round rod pushed %s: its end arcs end at their corners; the volume is the segment\'s', (d) => {
        const { mesh, face } = load('c5');
        // Radius 0.25, length 2.5 − 2.0007, flat side 0.000297 above the axis.
        const L = 2.5 - 2.0007, h = 0.000297;
        const segment = (r: number) => L * (Math.PI * r * r / 2 - 2 * h * r);
        expect(computeSignedVolume(mesh)).toBeCloseTo(segment(0.25), 6);
        push(mesh, face, d);
        expect(computeSignedVolume(mesh)).toBeCloseTo(segment(0.25 + d), 6);
    });

    it.each([2.5e-6, 0.1, -0.1])('a round wall beside a curved neighbor, pushed %s and back: the neighbor\'s end arc follows the moved corner', (d) => {
        const { mesh, face } = load('c21');
        const before = computeSignedVolume(mesh);
        push(mesh, face, d);
        expect(Math.sign(computeSignedVolume(mesh) - before)).toBe(Math.sign(d));
        push(mesh, face, -d);
        expect(computeSignedVolume(mesh)).toBeCloseTo(before, 9);
    });
});
