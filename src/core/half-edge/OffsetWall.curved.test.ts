/**
 * ADR-101 Phase 6 — the wall on flat faces with arc edges and on right
 * cylinders and cones, in three frames.
 */
import { describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { computeEulerPoincareCounts, computeSignedVolume, validateMesh } from './MeshValidator';
import { PlaneResolveRejection, offsetFaceSet, planPlaneMove } from './PlaneResolve';
import { faceFrame } from './PlaneResolveFrames';
import { offsetWall, offsetWallSegments, planOffsetWall } from './OffsetWall';
import { FRAMES, P, X, Z, box, curvedWalls, dShaft, dShaftArea, flatAt, halfRound, pick, round, toLocal } from './PlaneResolve.testutil';
import { imprintMonogon } from './ImprintMonogon';

const clean = (m: HalfEdgeMesh) => validateMesh(m, undefined, { checkCoplanarFold: true });
const refusal = (run: () => unknown): PlaneResolveRejection => {
    try { run(); } catch (err) { if (err instanceof PlaneResolveRejection) return err; throw err; }
    throw new Error('expected a refusal');
};
/** The area of the circle of radius `r` beyond a chord at distance `h` from its center. */
const segment = (r: number, h: number) => r * r * Math.acos(h / r) - h * Math.sqrt(r * r - h * h);
const frustumVolume = (r1: number, r2: number, h: number) => Math.PI * h * (r1 * r1 + r1 * r2 + r2 * r2) / 3;

describe.each(FRAMES)('wall on curved solids — $name', (f) => {
    /** The built wall is a valid, right-side-out solid of the expected volume (in local units). */
    const expectSolid = (m: HalfEdgeMesh, volume: number) => {
        expect(clean(m)).toEqual([]);
        const v = computeSignedVolume(m) / f.s ** 3;
        // Curved volumes are measured on facets: within a few percent.
        expect(v / volume).toBeGreaterThan(0.97);
        expect(v / volume).toBeLessThan(1.03);
    };

    describe.each([['one full circle', true], ['two half circles', false]] as const)('a cylinder drawn as %s', (_, circle) => {
        it.each([[-0.25, Math.PI * (1 - 0.75 ** 2)], [0.25, Math.PI * (1.25 ** 2 - 1)]])(
            'its wall alone, at %s: a tube, open at both ends',
            (d, volume) => {
                const m = round(f, circle);
                const walls = curvedWalls(m);
                const ids = walls.map((w) => w.id);
                const result = offsetWall(m, walls, d * f.s);
                expectSolid(m, volume);
                expect(result.copies).toHaveLength(walls.length);
                expect(walls.every((w, i) => m.faces.get(ids[i]) === w)).toBe(true);
                // One tunnel through it.
                const counts = computeEulerPoincareCounts(m);
                expect(counts.V - counts.E + counts.F - counts.H).toBe(0);
                // A full circle ends in a ring with a hole; half circles in ring sectors.
                expect(result.rims.filter((r) => r.innerLoops.length === 1)).toHaveLength(circle ? 2 : 0);
                expect(result.rims).toHaveLength(circle ? 2 : 4);
                const radii = [...m.vertices.values()].map((v) => Math.hypot(toLocal(f, v.position).x, toLocal(f, v.position).y));
                expect(Math.min(...radii)).toBeCloseTo(Math.min(1, 1 + d), 9);
                expect(Math.max(...radii)).toBeCloseTo(Math.max(1, 1 + d), 9);
            },
        );

        it.each([[-0.25], [0.25]])('one cap alone, at %s: a disc with a curved edge', (d) => {
            const m = round(f, circle);
            offsetWall(m, [flatAt(m, f, 1)], d * f.s);
            expectSolid(m, Math.PI * 0.25);
            const zs = [...m.vertices.values()].map((v) => toLocal(f, v.position).z);
            expect(Math.min(...zs)).toBeCloseTo(Math.min(1, 1 + d), 9);
            expect(Math.max(...zs)).toBeCloseTo(Math.max(1, 1 + d), 9);
        });

        it.each([
            [-0.25, Math.PI * (1 - 0.75 ** 2 * 0.75)],
            [0.25, Math.PI * (1.25 ** 2 * 1.25 - 1)],
        ])('its wall and its bottom, at %s: a cup', (d, volume) => {
            const m = round(f, circle);
            offsetWall(m, [...curvedWalls(m), flatAt(m, f, 0)], d * f.s);
            expectSolid(m, volume);
            const counts = computeEulerPoincareCounts(m);
            expect(counts.V - counts.E + counts.F - counts.H).toBe(2);
        });

        it('the preview follows the arcs', () => {
            const m = round(f, circle);
            const plan = planOffsetWall(m, curvedWalls(m));
            expect(plan.arcs.length).toBeGreaterThan(0);
            expect(plan.rings).toHaveLength(circle ? 2 : 0);
            const before = m.toJSON();
            const pairs = offsetWallSegments(m, plan, -0.25 * f.s);
            expect(m.toJSON()).toEqual(before);
            const radii = pairs.map((p) => Math.hypot(toLocal(f, p).x, toLocal(f, p).y));
            // The copy's circles, its rulings, and (half circles only) the seams across the rim.
            for (const r of radii) expect(r).toBeGreaterThan(0.75 - 1e-9);
            expect(radii.filter((r) => Math.abs(r - 0.75) < 1e-9).length).toBeGreaterThan(16);
        });

        it('the tube cannot be thicker than the radius', () => {
            const m = round(f, circle);
            const plan = planOffsetWall(m, curvedWalls(m));
            expect(plan.min!.reason).toBe('edge-collapses');
            expect(plan.min!.t / f.s).toBeCloseTo(-1, 5);
            const before = m.toJSON();
            expect(refusal(() => offsetWall(m, curvedWalls(m), -1.5 * f.s)).reason).toBe('edge-collapses');
            expect(m.toJSON()).toEqual(before);
        });
    });

    describe.each([['one full circle', true], ['two half circles', false]] as const)('a cylinder drawn as %s', (_, circle) => {
        it.each([
            [-0.25, Math.PI * (1 - 0.75 ** 2 * 0.5)],
            [0.25, Math.PI * (1.25 ** 2 * 1.5 - 1)],
        ])('every face, at %s: the sealed hollow', (d, volume) => {
            const m = round(f, circle);
            const ids = [...m.faces.keys()];
            const result = offsetWall(m, [...m.faces.values()], d * f.s);
            expectSolid(m, volume);
            expect(computeEulerPoincareCounts(m).C).toBe(2);
            expect(ids.every((id) => m.faces.has(id))).toBe(true);
            // A wall drawn round one circle is built in two halves on the cavity side.
            expect(result.copies).toHaveLength(circle ? 3 : 4);
            expect(result.halves).toHaveLength(circle ? 1 : 0);
        });
    });

    it('a cylinder under a cone, each drawn as one full circle: sealed, and as a cup', () => {
        const stacked = () => {
            const m = round(f, true);
            m.extrudeFace(flatAt(m, f, 1), f.s, undefined, 0.5);
            return m;
        };
        // Radius 1 from z = 0 to 1, then narrowing to 0.5 at z = 2.
        const outer = Math.PI + frustumVolume(1, 0.5, 1);
        {
            const m = stacked();
            expect(clean(m)).toEqual([]);
            expect(computeSignedVolume(m) / f.s ** 3 / outer).toBeCloseTo(1, 1);
            offsetWall(m, [...m.faces.values()], -0.1 * f.s);
            expect(clean(m)).toEqual([]);
            const v = computeSignedVolume(m) / f.s ** 3;
            expect(v).toBeGreaterThan(0);
            expect(v).toBeLessThan(outer * 0.6);
            expect(computeEulerPoincareCounts(m).C).toBe(2);
        }
        {
            // Open at the top: the lower wall's far circle is read neither
            // from a hole nor through one wall, and its wall cannot be
            // halved at one end only.
            const m = stacked();
            const before = m.toJSON();
            const err = refusal(() => offsetWall(m, [...curvedWalls(m), flatAt(m, f, 0)], -0.1 * f.s));
            expect(err.reason).toBe('full-circle');
            expect(m.toJSON()).toEqual(before);
        }
    });

    describe.each([['one full circle', true], ['two half circles', false]] as const)('a tube from a cylinder drawn as %s', (_, circle) => {
        it('its inner wall faces the axis: offset in place, the bore narrows', () => {
            const m = round(f, circle);
            const { copies } = offsetWall(m, curvedWalls(m), -0.25 * f.s);
            for (const inner of copies) expect(faceFrame(m, inner)).toMatchObject({ kind: 'cone', front: -1 });
            offsetFaceSet(m, copies, 0.25 * f.s);
            expectSolid(m, Math.PI * (1 - 0.5 ** 2));
            const radii = [...m.vertices.values()].map((v) => Math.hypot(toLocal(f, v.position).x, toLocal(f, v.position).y));
            expect(Math.min(...radii)).toBeCloseTo(0.5, 9);
        });

        it('given walls again, it stops where its two walls would meet inside it', () => {
            const m = round(f, circle);
            offsetWall(m, curvedWalls(m), -0.25 * f.s);
            // 0.25 thick: a wall on every face can be at most half that.
            const all = [...m.faces.values()];
            expect(planOffsetWall(m, all).min!.t / f.s).toBeCloseTo(-0.125, 5);
            expect(planPlaneMove(m, new Map(all.map((x) => [x.id, 1]))).min!.t / f.s).toBeCloseTo(-0.125, 5);
            const before = m.toJSON();
            expect(refusal(() => offsetWall(m, all, -0.2 * f.s)).reason).toBe('edge-collapses');
            expect(m.toJSON()).toEqual(before);
            offsetWall(m, all, -0.05 * f.s);
            expectSolid(m, Math.PI * (1 - 0.75 ** 2) - Math.PI * (0.95 ** 2 - 0.8 ** 2) * 0.9);
        });

        it('survives save and load', () => {
            const m = round(f, circle);
            offsetWall(m, [...m.faces.values()], -0.25 * f.s);
            const volume = computeSignedVolume(m);
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
            expect(clean(loaded)).toEqual([]);
            expect(computeSignedVolume(loaded) / volume).toBeCloseTo(1, 9);
        });
    });

    describe('a block with a circle drawn on its top', () => {
        // The 2 × 2 × 1 block; a circle of radius 0.5 in the middle of the top.
        const drawn = () => {
            const m = box(f);
            const top = pick(m, f, Z);
            const normal = Z.clone().transformDirection(f.m);
            const refAxis = X.clone().transformDirection(f.m);
            const made = imprintMonogon(m, top, P(f, 0.5, 0, 1), {
                type: 'arc', center: P(f, 0, 0, 1), normal, radius: 0.5 * f.s,
                startAngle: 0, sweepAngle: 2 * Math.PI, refAxis,
            }, { kind: 'planar' });
            return { m, top, disc: made.disc };
        };

        it.each([[-0.2, 4 - 1.6 * 1.6 * 0.6], [0.2, 2.4 * 2.4 * 1.4 - 4]])(
            'every face, at %s: the sealed hollow, the circle carried on both sides',
            (d, volume) => {
                const { m } = drawn();
                expect(clean(m)).toEqual([]);
                offsetWall(m, [...m.faces.values()], d * f.s);
                expectSolid(m, volume);
                expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
            },
        );

        it.each([[-0.2], [0.2]])('every face but the disc, at %s: a round hole through the wall', (d) => {
            const { m, disc } = drawn();
            offsetWall(m, [...m.faces.values()].filter((x) => x !== disc), d * f.s);
            const sealed = d < 0 ? 4 - 1.6 * 1.6 * 0.6 : 2.4 * 2.4 * 1.4 - 4;
            expectSolid(m, sealed - Math.PI * 0.25 * 0.2);
            const counts = computeEulerPoincareCounts(m);
            expect(counts.C).toBe(1);
        });
    });

    it('a block with a round pocket: every face, the hollow follows the pocket', () => {
        const m = box(f);
        const normal = Z.clone().transformDirection(f.m);
        const { disc } = imprintMonogon(m, pick(m, f, Z), P(f, 0.5, 0, 1), {
            type: 'arc', center: P(f, 0, 0, 1), normal, radius: 0.5 * f.s,
            startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: X.clone().transformDirection(f.m),
        }, { kind: 'planar' });
        m.extrudeFace(disc, -0.4 * f.s);
        expect(clean(m)).toEqual([]);
        const outer = 4 - Math.PI * 0.25 * 0.4;
        expect(computeSignedVolume(m) / f.s ** 3 / outer).toBeCloseTo(1, 1);
        offsetWall(m, [...m.faces.values()], -0.1 * f.s);
        // The cavity is the block's inside less a boss round the pocket.
        expectSolid(m, outer - (1.8 * 1.8 * 0.8 - Math.PI * 0.36 * 0.4));
        expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
        expect(computeEulerPoincareCounts(m).C).toBe(2);
    });

    it('both caps of a cylinder: two discs, and they stop where they would meet', () => {
        const m = round(f, true);
        const caps = [flatAt(m, f, 0), flatAt(m, f, 1)];
        const plan = planOffsetWall(m, caps);
        expect(plan.min!.reason).toBe('walls-meet');
        expect(plan.min!.t / f.s).toBeCloseTo(-0.5, 5);
        offsetWall(m, caps, -0.2 * f.s);
        expectSolid(m, Math.PI * 0.4);
        // Curve sense: the copied discs' circles store their direction.
        expect([...m.halfEdges.values()].filter((h) => h.twin!.vertex === h.vertex && h.curveForward === undefined)).toEqual([]);
        expect(computeEulerPoincareCounts(m).C).toBe(2);
    });

    describe.each([['one full circle', true], ['two half circles', false]] as const)('a cone frustum drawn as %s', (_, circle) => {
        it.each([[-0.2], [0.2]])('its wall alone, at %s: a conical tube, its ends flat', (d) => {
            const m = round(f, circle, 0.5);
            offsetWall(m, curvedWalls(m), d * f.s);
            // Each circle moves d / cos α in its own plane.
            const grow = d * Math.hypot(1, 0.5);
            expectSolid(m, Math.abs(frustumVolume(1 + grow, 0.5 + grow, 1) - frustumVolume(1, 0.5, 1)));
            for (const v of m.vertices.values()) {
                const l = toLocal(f, v.position);
                expect(Math.min(Math.abs(l.z), Math.abs(l.z - 1))).toBeLessThan(1e-9);
            }
        });

        it('its small cap alone: the rim lies on the cone', () => {
            const m = round(f, circle, 0.5);
            offsetWall(m, [flatAt(m, f, 1)], -0.5 * f.s);
            // The frustum between z = 0.5 (radius 0.75) and z = 1 (radius 0.5).
            expectSolid(m, frustumVolume(0.75, 0.5, 0.5));
        });
    });

    describe('half a cylinder', () => {
        it.each([[-0.25, Math.PI / 2 * (1 - 0.75 ** 2)], [0.25, Math.PI / 2 * (1.25 ** 2 - 1)]])(
            'its curved wall alone, at %s: half a tube',
            (d, volume) => {
                const m = halfRound(f);
                const result = offsetWall(m, curvedWalls(m), d * f.s);
                expectSolid(m, volume);
                expect(result.rims).toHaveLength(4);
                const counts = computeEulerPoincareCounts(m);
                expect(counts.V - counts.E + counts.F - counts.H).toBe(2);
            },
        );

        it('a cap alone: a half disc', () => {
            const m = halfRound(f);
            offsetWall(m, [flatAt(m, f, 1)], -0.25 * f.s);
            expectSolid(m, Math.PI / 2 * 0.25);
        });

        it('every face, inward: the sealed hollow (the copy\'s corners slide along the back)', () => {
            const m = halfRound(f);
            offsetWall(m, [...m.faces.values()], -0.25 * f.s);
            // The cavity: radius 0.75, beyond the back's copy at y = 0.25, z ∈ [0.25, 0.75].
            expectSolid(m, Math.PI / 2 - 0.5 * segment(0.75, 0.25));
        });
    });

    describe('a D-shaft (its flat misses the axis)', () => {
        it('every face, inward: the sealed hollow', () => {
            const m = dShaft(f, 0.5);
            offsetWall(m, [...m.faces.values()], -0.2 * f.s);
            // The cavity: radius 0.8, the flat's copy at y = −0.3, z ∈ [0.2, 0.8].
            expectSolid(m, dShaftArea(1, 0.5) - 0.6 * dShaftArea(0.8, 0.3));
        });
    });
});
