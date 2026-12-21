import { expect, it } from 'vitest';
import { alignmentFromDesign, type HorizontalSegment } from './index.testutil';

it('a 20 km alignment of 400 segments evaluates 10,000 points and locates 1,000 quickly', () => {
    const h: HorizontalSegment[] = [];
    let p: [number, number] = [0, 0], dir = 0;
    const kinds = ['LINE', 'CLOTHOID', 'CIRCULARARC', 'CLOTHOID'] as const;
    for (let i = 0; i < 400; i++) {
        const kind = kinds[i % 4], side = (Math.floor(i / 4) % 2) * 2 - 1, R = 600 * side;
        const seg: HorizontalSegment = kind === 'LINE' ? { kind, start: p, startDirection: dir, length: 50 }
            : kind === 'CIRCULARARC' ? { kind, start: p, startDirection: dir, startRadius: R, endRadius: R, length: 50 }
            : i % 4 === 1 ? { kind, start: p, startDirection: dir, startRadius: 0, endRadius: R, length: 50 } : { kind, start: p, startDirection: dir, startRadius: R, endRadius: 0, length: 50 };
        h.push(seg);
        const a = alignmentFromDesign({ horizontal: [seg] }).at(50);
        p = [a.point[0], a.point[1]]; dir = a.headingDegrees / 180 * Math.PI;
    }
    const a = alignmentFromDesign({ horizontal: h });
    expect(a.gaps).toEqual([]);
    let t = performance.now();
    for (let i = 0; i < 10000; i++) a.at((a.length * i) / 9999);
    const evalMs = performance.now() - t;
    t = performance.now();
    for (let i = 0; i < 1000; i++) { const q = a.at((a.length * i) / 999); const n = a.nearest([q.point[0] + 3, q.point[1] - 2]); expect(Math.abs(n.offset)).toBeLessThan(4); }
    expect(performance.now() - t).toBeLessThan(2000);
    expect(evalMs).toBeLessThan(2000);
});
