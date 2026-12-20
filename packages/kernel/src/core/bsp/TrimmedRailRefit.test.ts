/**
 * ADR-026 §G — the general re-fit of trimmed curved faces after a BSP
 * Boolean (`refitCurvedFaces`). The measures are the fixtures' closed
 * forms (`TrimmedRailRefit.testutil.ts`), never a face descriptor.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { selfLoopArcForward } from '../half-edge/EdgeTessellation';
import { meshDifference } from './MeshBoolean';
import {
    type RefitHost,
    monogonHost, digonHost, localBox, curvedFaces, cylinderAreaInBox, refit, expectOnSurface,
} from './TrimmedRailRefit.testutil';

const T = 120_000;
beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const TILT = new Vector3(0.31, -0.52, 0.79).normalize();
const HOSTS: Array<() => RefitHost> = [
    () => monogonHost('cylinder', { radius: 5, height: 8 }),
    () => monogonHost('cylinder, tilted + off-origin', { radius: 5, height: 8, axis: TILT, center: new Vector3(31, -17, 9) }),
    () => monogonHost('cylinder, building scale (R 50), tilted + off-origin',
        { radius: 50, height: 80, axis: TILT, center: new Vector3(250, -130, 12) }),
    () => monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }),
    () => monogonHost('oblique cylinder', { radius: 5, height: 8, shear: new Vector3(2, 0.7, 0) }),
    () => digonHost(5, 8),
];

/** Local cuboids, in units of the host's radius R (x, y) and height H (z). */
const CUTS: Record<string, { min: [number, number, number]; max: [number, number, number]; genus: number }> = {
    'a notch clear of the seam': { min: [-0.3, 0.6, 0.25], max: [0.3, 1.4, 0.75], genus: 0 },
    'a notch across the seam': { min: [0.6, -0.3, 0.25], max: [1.4, 0.3, 0.75], genus: 0 },
    'a through-cut': { min: [-0.3, -1.4, 0.25], max: [0.3, 1.4, 0.75], genus: 1 },
    'a through-cut across the seam': { min: [-1.4, -0.3, 0.25], max: [1.4, 0.3, 0.75], genus: 1 },
    'a notch through the top rim': { min: [-0.3, 0.6, 0.6], max: [0.3, 1.4, 1.3], genus: 0 },
    'a notch through the top rim, across the seam': { min: [0.6, -0.3, 0.6], max: [1.4, 0.3, 1.3], genus: 0 },
};

function cut(host: RefitHost, name: keyof typeof CUTS, tilt?: Matrix4) {
    const c = CUTS[name];
    const min = new Vector3(c.min[0] * host.radius, c.min[1] * host.radius, c.min[2] * host.height);
    const max = new Vector3(c.max[0] * host.radius, c.max[1] * host.radius, c.max[2] * host.height);
    return { box: localBox(host, min, max, tilt), min, max, genus: c.genus };
}

describe('ADR-026 §G — re-fit of trimmed curved faces after a Boolean', () => {
    for (const makeHost of HOSTS) {
        const label = makeHost().name;
        for (const name of Object.keys(CUTS) as Array<keyof typeof CUTS>) {
            it(`${label}: ${name} leaves the wall on its surface`, () => {
                const host = makeHost();
                const { box, genus } = cut(host, name);
                const { mesh, faceted, report } = refit(host, box);
                expect(report.bailed).toEqual([]);
                expect(report.refitted.length).toBeGreaterThan(0);
                expectOnSurface(host, mesh, faceted, genus, report);
                // The faceted result has an order of magnitude more faces.
                expect(mesh.faces.size * 4).toBeLessThan(faceted.faces.size);
            }, T);
        }
    }

    it('a mid-wall notch on a full cylinder gives the wall back as ONE ruled face with a hole', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { box, min, max } = cut(host, 'a notch clear of the seam');
        const { mesh, report } = refit(host, box);
        expect(report.refitted.map((r) => r.kind)).toEqual(['ruled']);
        const wall = mesh.faces.get(report.refitted[0].faceId)!;
        expect(wall.surface.kind).toBe('ruled');
        expect(wall.innerLoops.length).toBe(1);
        // 2 caps + the wall + the notch's five faces.
        expect(mesh.faces.size).toBe(8);
        // The notch's rim is two rulings and two arcs, not chords.
        const rim = mesh.getFaceHalfEdges(wall, 0).map((h) => h.curve.type).sort();
        expect(rim).toEqual(['arc', 'arc', 'line', 'line']);
        const exact = 2 * Math.PI * 5 * 8 - cylinderAreaInBox(host, min, max);
        expect(Math.abs(computeFaceSurfaceArea(mesh, wall) - exact) / exact).toBeLessThan(1e-5);
        // Curve sense: the rims, rebuilt as whole circles, store their direction.
        const rims = [...mesh.halfEdges.values()].filter((h) => h.twin!.vertex === h.vertex && h.curve.type === 'arc');
        expect(rims.length).toBe(4);
        for (const h of rims) expect([h.curveForward, h.twin!.curveForward]).toEqual([selfLoopArcForward(h), !selfLoopArcForward(h)]);
    }, T);

    it('a notch through the rim gives a trimmed-rail face whose area is the closed form', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { box, min, max } = cut(host, 'a notch through the top rim');
        const { mesh, report } = refit(host, box);
        expect(report.refitted.map((r) => r.kind)).toEqual(['trimmed-rail']);
        const wall = mesh.faces.get(report.refitted[0].faceId)!;
        expect(wall.surface.kind).toBe('trimmed-rail');
        const exact = 2 * Math.PI * 5 * 8 - cylinderAreaInBox(host, min, max);
        expect(Math.abs(computeFaceSurfaceArea(mesh, wall) - exact) / exact).toBeLessThan(1e-5);
    }, T);

    it('the default is off: without the option the result is the faceted band', () => {
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { box } = cut(host, 'a notch clear of the seam');
        const plain = meshDifference(host.mesh, box);
        if (!plain.ok) throw new Error('Boolean failed');
        expect(plain.mesh.faces.size).toBeGreaterThan(50);
        expect([...plain.mesh.faces.values()].some((f) => f.surface.kind === 'trimmed-rail')).toBe(false);
        expect(curvedFaces(plain.mesh)).toEqual([]);
    }, T);
});

describe('ADR-128 D2 — a re-fitted curved face keeps its source\'s tags', () => {
    it('the cylinder wall a notch trims comes back as one face, tagged as the wall was', async () => {
        const { internTagSet } = await import('../tags/TagSet');
        const host = monogonHost('cylinder', { radius: 5, height: 8 });
        const { box } = cut(host, 'a notch clear of the seam');
        for (const f of host.mesh.faces.values()) f.tags = internTagSet(['host']);
        for (const f of box.faces.values()) f.tags = internTagSet(['cutter']);
        const { mesh, report } = refit(host, box);
        expect(report.refitted.length).toBe(1);
        const wall = mesh.faces.get(report.refitted[0].faceId)!;
        expect(wall.tags).toEqual(['host']);
        expect([...mesh.faces.values()].filter((f) => !f.tags)).toEqual([]);
    }, T);
});
