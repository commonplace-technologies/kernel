/**
 * Profiles against the buildingSMART alignment atomic test files (local
 * fixtures, see bsiAtomic.test.ts). Their generated PARABOLICARC and
 * CLOTHOID geometry is flat (every height equals the start height), so
 * only CIRCULARARC and CONSTANTGRADIENT are compared; the parabola is
 * checked in closed form in vertical.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { alignmentFromDesign, type VerticalSegment } from './index.testutil';

const DIR = process.env.CIVIL_FIXTURES ?? '';
const files = existsSync(DIR) ? readdirSync(DIR).filter((f) => /^GENERATED__VerticalAlignment_(CircularArc|ConstantGradient)/.test(f)) : [];

describe.skipIf(!files.length)('bSI alignment atomic testset, vertical', () => {
    for (const file of files) {
        const fx = JSON.parse(readFileSync(join(DIR, file), 'utf8')) as { name: string; design: VerticalSegment[]; polyline: [number, number, number][] };
        it(fx.name, () => {
            const v = fx.design.filter((d) => d.horizontalLength > 0);
            const a = alignmentFromDesign({ horizontal: [{ kind: 'LINE', start: [0, 0], startDirection: 0, length: 100 }], vertical: v });
            let err = 0;
            for (const [x, , z] of fx.polyline) err = Math.max(err, Math.abs(a.heightAt(x).height - z));
            expect(err).toBeLessThan(1e-9);
        });
    }
});
