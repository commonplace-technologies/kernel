/**
 * A part with curved walls, less the cutter a push sweeps from its flat top
 * into it (ABC 00063470). The cutter's side walls are flat quads whose
 * top and bottom edges are straight lines stored as cubic Bézier curves.
 *
 * Near the rim, one of the part's curved walls crosses a cutter wall only
 * in a stretch 5.4e-4 long beside the wall's corner. A flat face's
 * Bézier edges were crossed by sampling the section curve, and the
 * samples stepped over that stretch: the crossing was never cut, and the
 * classification found a piece outside the part joined to one inside
 * with no seam between them (`seams-do-not-divide`). A Bézier whose
 * controls lie on its chord is now the segment it is, crossed in closed
 * form.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { meshFromJSON } from '../half-edge/HalfEdgeMeshIO';
import { computeMassProperties } from '../half-edge/MassProperties';
import { loadKernel } from '../kernelLoad';
import { controlsOnChord } from '../math/BezierOnChord';
import { exactBoolean } from './ExactBoolean';
import { withOperandWeld } from './BooleanScale';

beforeAll(async () => {
    await loadKernel();
}, 120_000);

describe('a Bézier written along its chord', () => {
    it('is its segment, either way round', () => {
        const ctrl: Array<[number, number]> = [[0, 0], [1 / 3, 1 / 6], [2 / 3, 1 / 3], [1, 0.5]];
        expect(controlsOnChord(ctrl, [1, 1, 1, 1], [0, 0], [1, 0.5])).toBe(true);
        expect(controlsOnChord([...ctrl].reverse(), [1, 1, 1, 1], [0, 0], [1, 0.5])).toBe(true);
    });

    it('is not, off the chord, out of order or past an end', () => {
        expect(controlsOnChord([[0, 0], [0.3, 0.2], [0.6, 0.3], [1, 0.5]], [1, 1, 1, 1], [0, 0], [1, 0.5])).toBe(false);
        expect(controlsOnChord([[0, 0], [2 / 3, 1 / 3], [1 / 3, 1 / 6], [1, 0.5]], [1, 1, 1, 1], [0, 0], [1, 0.5])).toBe(false);
        expect(controlsOnChord([[0, 0], [1.2, 0.6], [2 / 3, 1 / 3], [1, 0.5]], [1, 1, 1, 1], [0, 0], [1, 0.5])).toBe(false);
    });
});

describe('a push cut whose walls cross a curved wall beside a corner', () => {
    it('is exact, and removes the part of the cutter inside the part', () => {
        const d = JSON.parse(gunzipSync(readFileSync(new URL('./ExactBoolean.cubicLineWall.fixture.json.gz', import.meta.url))).toString('utf-8'));
        const a = new HalfEdgeMesh(), b = new HalfEdgeMesh();
        meshFromJSON(a, d.a);
        meshFromJSON(b, d.b);
        const va = computeMassProperties(a).volume ?? NaN, vb = computeMassProperties(b).volume ?? NaN;
        const r = withOperandWeld([a, b], () => exactBoolean(a, b, 'difference'));
        expect(r.kind === 'refused' ? `${r.stage}:${r.reason} ${r.message}` : r.kind).toBe('exact');
        if (r.kind === 'refused') return;
        // Most of the cutter lies inside the part; a sliver near the rim does not.
        const removed = va - r.volume;
        expect(removed).toBeGreaterThan(0.97 * vb);
        expect(removed).toBeLessThan(vb);
    }, 120_000);
});
