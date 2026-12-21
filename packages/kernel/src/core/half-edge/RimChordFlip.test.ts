/**
 * Rim chords in a grid-kind face's Boolean tessellation (`RimChordFlip`).
 *
 * NIST CTC 02 AP242-e2's host came into the Boolean open: in its bottom
 * B-spline faces 18 chords between samples of one shared edge were used
 * four times, each face across the edge clipping slivers of three of its
 * samples on its own. The fixture is two of those faces (`a67` and the
 * wall `a6n` beside it, read from the NIST file; NIST MBE PMI Validation
 * and Conformance Testing Project, no restrictions): 62 of their sides
 * were held four times before the flip, none after
 * (`test-models/kernel/nist-ctc02-rim-chord-faces.json`).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { meshFromJSON } from './HalfEdgeMeshIO';
import type { UvPoint } from '../math/RuledStripTrim';
import { withBooleanScale } from './BooleanScale';
import { flipRimChords } from './RimChordFlip';
import { tessellateMeshForBsp } from '../bsp/TessellationGateway';
import { createVertexWeld } from '../bsp/VertexWeld';

/**
 * Under `test-models/`, not `src/`: a cut-out of two faces with an open
 * rim, not a document, so the fixture-document sweeps (ring, save keys)
 * do not apply to it.
 */
const FIXTURE = join(__dirname, '..', '..', '..', '..', '..', 'test-models', 'kernel', 'nist-ctc02-rim-chord-faces.json');
type Tri = [UvPoint, UvPoint, UvPoint];
const area = (t: Tri) => ((t[1][0] - t[0][0]) * (t[2][1] - t[0][1]) - (t[1][1] - t[0][1]) * (t[2][0] - t[0][0])) / 2;

describe('flipRimChords', () => {
    // A rim along v ≈ 0 bowing a hair into the cell, earcut's way: two
    // slivers of rim samples, then one triangle up to the cell corner.
    const r: UvPoint[] = [[0, 0], [0.25, 0.001], [0.5, 0.0015], [0.75, 0.001], [1, 0]];
    const top: UvPoint = [0.5, 1];
    const rim = new Set(r);
    const tris: Tri[] = [[r[0], r[1], r[2]], [r[2], r[3], r[4]], [r[0], r[2], r[4]], [r[0], r[4], top]];
    const flipped = flipRimChords(tris, (p) => (rim.has(p) ? ['face across'] : undefined), [0, 1], [0, 1]);

    it('leaves no triangle of three rim samples', () => {
        expect(tris.filter((t) => t.every((p) => rim.has(p)))).toHaveLength(3);
        expect(flipped.filter((t) => t.every((p) => rim.has(p)))).toHaveLength(0);
    });

    it('covers the same region, every triangle wound as before', () => {
        expect(flipped).toHaveLength(tris.length);
        for (const t of flipped) expect(area(t)).toBeGreaterThan(0);
        const sum = (ts: Tri[]) => ts.reduce((s, t) => s + area(t), 0);
        expect(sum(flipped)).toBeCloseTo(sum(tris), 12);
    });

    it('keeps a chord whose flip would leave the cell', () => {
        const kept = flipRimChords(tris, (p) => (rim.has(p) ? ['face across'] : undefined), [0, 1], [0, 0.5, 1]);
        expect(kept.filter((t) => t.every((p) => rim.has(p))).length).toBeGreaterThan(0);
    });
});

describe('NIST CTC 02 AP242-e2, faces a67 and a6n', () => {
    it('tessellates with no side held more than twice', () => {
        const mesh = new HalfEdgeMesh();
        meshFromJSON(mesh, JSON.parse(readFileSync(FIXTURE, 'utf8')));
        expect(mesh.faces.size).toBe(2);
        const uses = withBooleanScale([mesh], () => {
            const weld = createVertexWeld(1e-9);
            const n = new Map<string, number>();
            for (const poly of tessellateMeshForBsp(mesh, 'A')) {
                const idx = poly.vertices.map((v) => weld.indexOf(v));
                for (let k = 0; k < idx.length; k++) {
                    const a = idx[k], b = idx[(k + 1) % idx.length];
                    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
                    n.set(key, (n.get(key) ?? 0) + 1);
                }
            }
            return [...n.values()];
        });
        expect(uses.filter((u) => u > 2)).toEqual([]);
    });
});
