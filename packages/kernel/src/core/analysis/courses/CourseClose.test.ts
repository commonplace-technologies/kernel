/**
 * The closing course and the border rows (plan 113 §3.5,
 * §3.7), on the bay skin: the last course touches the skin along both its
 * edges and ends on the outline (no sliver course), and the twisted
 * border rows are cut into panels long enough to fabricate.
 */
import { sentences } from '../../messages/say';
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../../half-edge/DevelopedArcCore';
import { pointOnBezier } from '../../math/BezierMath';
import { fitCourses, type CourseFitResult } from './CourseFit';
import { baySkin } from './CourseFit.skins.testutil';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const BOUND = 0.01;
let fit: CourseFitResult;
beforeAll(() => {
    const mesh = new HalfEdgeMesh();
    const res = fitCourses(mesh, [baySkin(mesh)], { bound: BOUND });
    if (!res.ok) throw new Error(sentences(res.reason));
    fit = res;
}, 60_000);

describe('closing course', () => {
    it('ends the bay on its top outline in a course as wide as the others', () => {
        const last = fit.courses[fit.courses.length - 1];
        expect(last.report.maxDeviation).toBeLessThanOrEqual(BOUND);
        expect(last.report.overhang).toBeLessThanOrEqual(BOUND);
        // No sliver: the top course is at least half the median course's width.
        const widths = fit.courses.map((c) => c.report.width.min).sort((a, b) => a - b);
        expect(last.report.width.min).toBeGreaterThan(0.5 * widths[widths.length >> 1]);
        // Its far rail runs along the top outline (z = 16), within the lap.
        for (const s of last.stretches) {
            for (const p of s.chain.pieces) {
                for (let t = 0; t <= 4; t++) expect(Math.abs(pointOnBezier(p.strip.railB, t / 4).z - 16)).toBeLessThanOrEqual(BOUND);
            }
        }
    });

    it('cuts the twisted border rows into panels no shorter than half a meter', () => {
        // The bottom row runs along a straight line of the skin that twists:
        // 20 m in panels (86 of them before the drift share was chosen per course).
        const bottom = fit.courses[0];
        expect(20 / bottom.report.panels).toBeGreaterThan(0.5);
        for (const c of fit.courses) expect(c.report.maxDeviation).toBeLessThanOrEqual(BOUND);
    });
});
