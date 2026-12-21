import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { sharedRimPoint, type RimSide } from './SharedRimPoint';

/** A unit sphere about the origin, and the plane `z = h`, as rim sides. */
const sphere: RimSide = { scale: 2, foot: (p) => ({ at: p.clone().normalize(), n: p.clone().normalize() }) };
const plane = (h: number): RimSide => ({ scale: 2, foot: (p) => ({ at: new Vector3(p.x, p.y, h), n: new Vector3(0, 0, 1) }) });

describe('sharedRimPoint', () => {
    // The plane z = 0.5 cuts the sphere in a circle of radius √0.75; a chord
    // across a quarter of it stands off both surfaces at its middle.
    const r = Math.sqrt(0.75);
    const q0 = new Vector3(r, 0, 0.5), q1 = new Vector3(0, r, 0.5);
    const chord = q1.clone().sub(q0);
    const L = chord.length(), t = chord.clone().divideScalar(L);

    it('finds the point both surfaces hold in the plane square to the chord, whichever side is first', () => {
        const mid = q0.clone().lerp(q1, 0.5);
        const a = sharedRimPoint(mid, t, L, sphere, plane(0.5))!;
        const b = sharedRimPoint(mid, t, L, plane(0.5), sphere)!;
        const onCircle = new Vector3(r * Math.SQRT1_2, r * Math.SQRT1_2, 0.5);
        expect(a.distanceTo(onCircle)).toBeLessThan(1e-12);
        expect(b.distanceTo(a)).toBeLessThan(1e-14);
    });

    it('answers null where the surfaces are tangent', () => {
        // The plane z = 1 touches the sphere at its pole only.
        const p = new Vector3(0.01, 0, 1);
        expect(sharedRimPoint(p, new Vector3(1, 0, 0), 0.02, sphere, plane(1))).toBeNull();
    });
});
