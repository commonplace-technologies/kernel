/**
 * A wall ruled between two rows of one developable host, each lifted
 * along the host's normal (`trim-rim` rails, what `offsetRailPair` makes
 * when Offset pushes a curved wall in or out), is paper: on a general
 * cylinder at any offsets, on any other developable at one offset (the
 * band of the host's offset surface). Fuzz hunt bucket 4595b52b2b: an
 * oblique cone's wall pushed in read `trimmed-rail none`.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { offsetRailPair, type RailPairValue } from '../math/RailPairSurface';
import { offsetRowsOfOneDevelopable } from './PaperCertificate';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function arc(center: Vector3, radius: number, sweep = 2 * Math.PI): ArcCurve {
    return { type: 'arc', center, normal: v(0, 0, 1), refAxis: v(1, 0, 0), radius, startAngle: 0, sweepAngle: sweep };
}

/** An oblique cone: two parallel circles, the top one smaller and shifted. */
const obliqueCone = (): RailPairValue => ({ railA: arc(v(1.25, 1.25, 0), 1.25), railB: arc(v(0.75, -0.25, 1.5), 0.75) });

/** A right cylinder of radius 1. */
const rightCylinder = (): RailPairValue => ({ railA: arc(v(0, 0, 0), 1), railB: arc(v(0, 0, 2), 1) });

/** `rails`' rows `v = 0` and `v = 1`, lifted by `da` and `db`. */
function rows(host: RailPairValue, da: number, db: number): RailPairValue {
    return {
        railA: { type: 'trim-rim', host, uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 0] }, offset: da },
        railB: { type: 'trim-rim', host, uvCurve: { type: 'uv-line', start: [0, 1], end: [1, 1] }, offset: db },
    };
}

describe('offsetRowsOfOneDevelopable', () => {
    it('reads an oblique cone pushed in or pulled out by one offset as paper', () => {
        for (const d of [-0.25, 0.25, 0.5]) {
            const out = offsetRailPair(obliqueCone(), d, 1e-9);
            expect(out).not.toBeNull();
            expect(offsetRowsOfOneDevelopable(out!)).toBe(true);
            expect(offsetRowsOfOneDevelopable(rows(obliqueCone(), d, d))).toBe(true);
        }
    });

    it('does not read a cone whose rows take two offsets', () => {
        expect(offsetRowsOfOneDevelopable(rows(obliqueCone(), 0.1, 0.3))).toBe(false);
    });

    it('reads a cylinder at two offsets, as before', () => {
        expect(offsetRowsOfOneDevelopable(rows(rightCylinder(), 0.1, 0.3))).toBe(true);
    });

    it('does not read rows of a hypar (its normal turns along a ruling)', () => {
        const hypar: RailPairValue = {
            railA: { type: 'segment', a: v(0, 0, 0), b: v(4, 0, 0) },
            railB: { type: 'segment', a: v(0, 4, 0), b: v(4, 4, 2) },
        };
        expect(offsetRowsOfOneDevelopable(rows(hypar, 0.2, 0.2))).toBe(false);
    });

    it('does not read a cone pushed in past its top rim, where the wall folds over', () => {
        // The top circle's radius is 0.75: a push of 1 in turns the top row inside out.
        const inward = [-1, 1].find((d) => {
            const out = rows(obliqueCone(), d, d);
            return offsetRowsOfOneDevelopable(out) === false;
        });
        expect(inward).toBeDefined();
        // And a small push either way stays paper.
        expect(offsetRowsOfOneDevelopable(rows(obliqueCone(), -0.1, -0.1))).toBe(true);
        expect(offsetRowsOfOneDevelopable(rows(obliqueCone(), 0.1, 0.1))).toBe(true);
    });
});
