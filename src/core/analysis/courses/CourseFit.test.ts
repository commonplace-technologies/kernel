/**
 * Course fitting slice 3 (plan 113 §3): a skin covered with
 * courses, each within the bound by measurement, lapped, or refused with a
 * reason.
 */
import { sentences } from '../../messages/say';
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import { fitCourses } from './CourseFit';
import { bulgeSkin, curvedWallSkin, saddleSkin } from './CourseFit.skins.testutil';

describe('fitCourses', () => {
    it('covers a bulging wall within 10 mm, courses lapped bottom to top', () => {
        const mesh = new HalfEdgeMesh();
        const face = bulgeSkin(mesh);
        const res = fitCourses(mesh, [face], { bound: 0.01 });
        if (!res.ok) throw new Error(sentences(res.reason));
        expect(res.courses.length).toBeGreaterThan(1);
        for (const c of res.courses) {
            expect(c.report.maxDeviation).toBeLessThanOrEqual(0.01);
            expect(c.report.width.min).toBeGreaterThan(0.01);
        }
        // Planes go up course by course.
        for (let i = 1; i < res.courses.length; i++) expect(res.courses[i].report.planeOffset).toBeGreaterThan(res.courses[i - 1].report.planeOffset);
    });

    it('fits a cylinder wall in one course of cylinders', () => {
        const mesh = new HalfEdgeMesh();
        const face = curvedWallSkin(mesh, 0, 10, 10, 0);
        const res = fitCourses(mesh, [face], { bound: 0.01 });
        if (!res.ok) throw new Error(sentences(res.reason));
        expect(res.courses).toHaveLength(1);
        expect(res.courses[0].report.pieces.cones).toBe(0);
    });

    it('fits a saddle', () => {
        const mesh = new HalfEdgeMesh();
        const face = saddleSkin(mesh);
        const res = fitCourses(mesh, [face], { bound: 0.01 });
        if (!res.ok) throw new Error(sentences(res.reason));
        for (const c of res.courses) expect(c.report.maxDeviation).toBeLessThanOrEqual(0.01);
    });

    it('refuses where the minimum width cannot be met', () => {
        const mesh = new HalfEdgeMesh();
        const face = bulgeSkin(mesh, 10, 8, 4);
        const res = fitCourses(mesh, [face], { bound: 0.001, minWidth: 1 });
        expect(res.ok).toBe(false);
        if (!res.ok) {
            expect(res.code).toBe('course-fit.too-curved');
            expect(res.at).toBeInstanceOf(Vector3);
        }
    });
});
