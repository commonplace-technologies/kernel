/**
 * A strip a push leaves is read as a general cylinder when its interior
 * rulings are parallel and a corner misses its curve's end by less than
 * the kernel's planarity tolerance; an end ruling that turns further is
 * not (fuzz hunt bucket 472692e461, run 115).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { RAIL_ROW_SAMPLES } from '../math/RailPairRecognize';
import { cylinderOffCorners } from './PaperCertificate';

/** Rows along a quarter ellipse 0.1 across, rail B the same curve carried by `width` along z. */
function strip(width: number): { a: Vector3[]; b: Vector3[] } {
    const a: Vector3[] = [];
    const b: Vector3[] = [];
    for (let i = 0; i < RAIL_ROW_SAMPLES; i++) {
        const t = (i / (RAIL_ROW_SAMPLES - 1)) * (Math.PI / 2);
        const p = new Vector3(0.1 * Math.cos(t), 0.04 * Math.sin(t), 0);
        a.push(p);
        b.push(p.clone().add(new Vector3(0, 0, width)));
    }
    return { a, b };
}

describe('cylinderOffCorners', () => {
    it('reads a strip whose corner missed its curve by 1.2e-7 as a cylinder', () => {
        const { a, b } = strip(2.5e-6);
        b[0].x += 1.2e-7;
        expect(cylinderOffCorners(a, b)).toBe(true);
    });

    it('does not read a strip whose end ruling turns past the tolerance', () => {
        const { a, b } = strip(2.5e-6);
        b[0].x += 1e-5;
        expect(cylinderOffCorners(a, b)).toBe(false);
        const wide = strip(0.05);
        wide.b[wide.b.length - 1].y += 0.01;
        expect(cylinderOffCorners(wide.a, wide.b)).toBe(false);
    });

    it('does not read rows that twist between the corners', () => {
        const { a, b } = strip(0.05);
        b[Math.floor(b.length / 2)].x += 0.01;
        expect(cylinderOffCorners(a, b)).toBe(false);
    });
});
