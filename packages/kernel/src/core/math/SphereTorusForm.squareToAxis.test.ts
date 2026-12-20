/**
 * A plane square to a torus's axis cuts it in two parallels, read in
 * closed form, however the axis and the normal were computed: one ulp
 * of their cosine (0.9999999999999999 for two copies of one direction)
 * is no angle. The sine was √(1 − c²), which reads that ulp as 1.5e-8,
 * past the band on a torus of size 5, and the section fell to the march
 * in some frames only (OCCT `bopcommon_simple` ZL2–ZL5 turned and moved).
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from './linear';
import { sphereTorusPlaneCircles } from './SphereTorusForm';

describe('sphereTorusPlaneCircles: a plane square to the axis, its cosine an ulp under 1', () => {
    it('gives the two parallels', () => {
        const axis = new Vector3(0.7698739505662834, 0.24473853963256903, 0.589404061283922);
        const n = new Vector3(0.7698739505662833, 0.24473853963256903, 0.589404061283922);
        expect(n.dot(axis)).toBe(0.9999999999999999);
        const center = new Vector3(3, -2, 5);
        const h = 0.5;
        const sec = sphereTorusPlaneCircles({ center, axis, ring: 4, radius: 1 }, n, n.dot(center) + h, 1.7e-8);
        expect(sec).not.toBeNull();
        const radii = sec!.circles.map((c) => c.radius).sort((p, q) => p - q);
        const w = Math.sqrt(1 - h * h);
        expect(radii[0]).toBeCloseTo(4 - w, 12);
        expect(radii[1]).toBeCloseTo(4 + w, 12);
    });
});
