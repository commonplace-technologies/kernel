/**
 * A loop's vector area off chords follows an edge that winds round many
 * times. ABC 0007 00071608: the side of a screw thread, one crossing seven
 * turns long along it. On three chords a turn its area came out the other
 * way round, its length within a tenth of the true one, so `FaceArea` took
 * the face for facing into its solid and the cut's volume was 13% out.
 */
import { describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdge } from './HalfEdgeMesh';
import { loopChordVectorArea } from './LoopChordArea';

const TURNS = 7.1;
const helix = (t: number) => { const a = 2 * Math.PI * TURNS * t; return new Vector3(0.012 * Math.cos(a), 0.012 * Math.sin(a), 0.02 * t); };
const inner = (t: number) => { const p = helix(t); return new Vector3(p.x / 2, p.y / 2, p.z); };

// An edge here is its own function of the parameter.
vi.mock('./EdgeTessellation', () => ({
    sampleHalfEdgeAtParameters: (h: { at: (t: number) => Vector3 }, ts: number[]) => ts.map((t) => h.at(t)),
}));

const edge = (at: (t: number) => Vector3, type = 'bezier-general'): HalfEdge =>
    ({ at, curve: { type }, vertex: { position: at(1) }, twin: { vertex: { position: at(0) } } }) as unknown as HalfEdge;

/** The strip between the two helices, outer one first. */
const loop = [
    edge(helix), edge((t) => helix(1).lerp(inner(1), t), 'line'),
    edge((t) => inner(1 - t)), edge((t) => inner(0).lerp(helix(0), t), 'line'),
];

describe('loopChordVectorArea', () => {
    it.each([11, 16, 24, 64])('reads a strip of seven turns the right way round from %i chords an edge', (panels) => {
        const want = TURNS * Math.PI * (0.012 ** 2 - 0.006 ** 2);
        const got = loopChordVectorArea(loop, panels);
        expect(got.z).toBeGreaterThan(0.75 * want);
        expect(got.z).toBeLessThan(1.05 * want);
    });

    it('ends on an edge with a true corner', () => {
        const bent = (t: number) => (t < 0.5 ? new Vector3(2 * t, 0, 0) : new Vector3(1, 2 * t - 1, 0));
        expect(loopChordVectorArea([edge(bent), edge((t) => new Vector3(1 - t, 1 - t, 0), 'line')], 16).z).toBeCloseTo(0.5, 9);
    });
});
