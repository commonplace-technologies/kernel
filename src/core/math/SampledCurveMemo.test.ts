import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import type { EdgeCurve } from '../half-edge/EdgeCurve';
import { curvePieces } from './SampledCurveMemo';

describe('curvePieces', () => {
    it('builds a curve\'s first pieces once and hands the same ones back; another curve gets its own', () => {
        const a = { type: 'bezier-cubic', controls: [new Vector3(), new Vector3(1, 0, 0), new Vector3(2, 1, 0), new Vector3(3, 1, 0)] } as unknown as EdgeCurve;
        const b = { ...a } as EdgeCurve;
        let built = 0;
        const make = () => { built++; return [{ t0: 0, t1: 1 }]; };
        const first = curvePieces(a, make);
        expect(curvePieces(a, make)).toBe(first);
        expect(built).toBe(1);
        expect(curvePieces(b, make)).not.toBe(first);
        expect(built).toBe(2);
    });
});
