/**
 * Fit Courses against a sheet stock (plan 113 §3, the stock lane's
 * `SheetStock`): courses no wider than a sheet less its kerf, and a
 * refusal, naming the course, where a course bends tighter than the
 * stock takes.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { meshVerbContext } from '../commands/MeshHistory';
import { maxCourseSize } from '../analysis/SheetStock';
import { presetMaterial, presetStock } from '../analysis/Material.presets.testutil';
import { curvedWallSkin } from '../analysis/courses/CourseFit.skins.testutil';
import { fitCoursesVerb } from './fitCoursesVerb';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('Fit Courses with a sheet stock', () => {
    it('keeps every course within a sheet and reports its bend margin', async () => {
        // A wall of radius 10 m, upright: courses would run to the full 10 m height but for the sheet.
        const mesh = new HalfEdgeMesh();
        const skin = curvedWallSkin(mesh, 0, 10, 10, 0);
        const res = await fitCoursesVerb(meshVerbContext(mesh), { faceIds: [skin.id], bound: 0.01, stock: { ...presetMaterial('ply-birch-9') } });
        if (!res.ok) throw new Error(JSON.stringify(res.error));
        const sheet = maxCourseSize(presetStock('ply-birch-9'), 'along-course').width;
        expect(res.value!.courses.length).toBeGreaterThanOrEqual(Math.ceil(10 / sheet));
        for (const c of res.value!.courses) {
            expect(c.report.width.max).toBeLessThanOrEqual(sheet * (1 + 1e-9));
            expect(c.bend?.ok).toBe(true);
            // The wall's radius, 10 m (its cubic arcs within 2 %), against the
            // stock's radius about an axis across the grain: the rulings stand
            // across a course whose grain runs along it.
            expect(Math.abs(c.bend!.radius - 10)).toBeLessThan(0.2);
            expect(c.bend!.required).toBeCloseTo(presetStock('ply-birch-9').minBendRadius.axisAcrossGrain, 9);
        }
    }, 60_000);

    it('refuses, naming the course, where the stock cannot bend that tight', async () => {
        const mesh = new HalfEdgeMesh();
        // A 2 m radius wall; 18 mm birch takes 12 ft (3.7 m) at best, 20 ft across its grain.
        const skin = curvedWallSkin(mesh, 0, 2, 2, 0);
        const res = await fitCoursesVerb(meshVerbContext(mesh), { faceIds: [skin.id], bound: 0.01, stock: { ...presetMaterial('ply-birch-18') } });
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe('course-fit.stock');
        expect(res.error?.message).toMatch(/^Course 1 bends to a radius of 1\.9\d*, tighter than the 6\.096 that /);
        expect([...mesh.faces.keys()]).toEqual([skin.id]);
    }, 60_000);

    it('refuses a material that is not a sheet stock', async () => {
        const mesh = new HalfEdgeMesh();
        const skin = curvedWallSkin(mesh);
        const res = await fitCoursesVerb(meshVerbContext(mesh), { faceIds: [skin.id], bound: 0.01, stock: { ...presetMaterial('ply-birch-9'), stock: { form: 'roll', width: 1.2 } } });
        expect(res.ok).toBe(false);
        expect(res.error?.code).toBe('course-fit.stock');
    });
});
