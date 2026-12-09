/**
 * ADR-101 Phase 6 — the plane move on flat faces with arc edges and on
 * right cylinders and cones, in three frames.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { isArc, type ArcCurve } from './EdgeCurve';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { normalAt } from './RuledSurface';
import { pointOnArc } from '../math/ArcMath';
import {
    PlaneResolveRejection,
    applyPlaneMove,
    offsetFaceSet,
    planPlaneMove,
    planeMoveSegments,
} from './PlaneResolve';
import { faceFrame, frameNormalAt } from './PlaneResolveFrames';
import { FRAMES, Z, curvedWalls, flatAt, halfRound, round, toLocal, type Frame } from './PlaneResolve.testutil';

const clean = (m: HalfEdgeMesh) => validateMesh(m, undefined, { checkCoplanarFold: true });
const arcsOf = (m: HalfEdgeMesh): ArcCurve[] => {
    const out = new Set<ArcCurve>();
    for (const he of m.halfEdges.values()) if (isArc(he.curve)) out.add(he.curve);
    return [...out];
};
/** Local radius and height of every vertex. */
const cyl = (m: HalfEdgeMesh, f: Frame) => [...m.vertices.values()].map((v) => {
    const l = toLocal(f, v.position);
    return { r: Math.hypot(l.x, l.y), z: l.z };
});
const refusal = (run: () => unknown): PlaneResolveRejection => {
    try { run(); } catch (err) { if (err instanceof PlaneResolveRejection) return err; throw err; }
    throw new Error('expected a refusal');
};
const rates = (faces: readonly Face[]) => new Map(faces.map((face) => [face.id, 1]));

describe.each(FRAMES)('plane move on curved solids — $name', (f) => {
    describe.each([['one full circle', true], ['two half circles', false]] as const)('a cylinder drawn as %s', (_, circle) => {
        it('classifies its caps as planes and its walls as cylinders facing out', () => {
            const m = round(f, circle);
            expect(clean(m)).toEqual([]);
            expect(computeSignedVolume(m)).toBeGreaterThan(0);
            for (const cap of [flatAt(m, f, 0), flatAt(m, f, 1)]) expect(faceFrame(m, cap)?.kind).toBe('plane');
            const walls = curvedWalls(m);
            expect(walls).toHaveLength(circle ? 1 : 2);
            for (const wall of walls) {
                const frame = faceFrame(m, wall)!;
                expect(frame.kind).toBe('cone');
                const v = m.getFaceVertices(wall, 'outer')[0].position;
                const l = toLocal(f, v);
                const radial = new Vector3(l.x, l.y, 0).normalize().transformDirection(f.m);
                expect(frameNormalAt(frame, v)!.dot(radial)).toBeCloseTo(1, 9);
                // The kernel's own surface normal agrees, half way along rail A.
                const rail = (wall.surface as { railA: { curve: ArcCurve } }).railA.curve;
                expect(normalAt(m, wall, 0.5, 0).dot(frameNormalAt(frame, pointOnArc(rail, 0.5))!)).toBeCloseTo(1, 6);
            }
            expect(faceFrame(m, flatAt(m, f, 1))!.kind === 'plane'
                && (faceFrame(m, flatAt(m, f, 1)) as { normal: Vector3 }).normal.dot(Z.clone().transformDirection(f.m))).toBeCloseTo(1, 9);
        });

        it('a cap moves along the axis: the wall grows, the circle rides', () => {
            const m = round(f, circle);
            const before = computeSignedVolume(m);
            const d = 0.4 * f.s;
            offsetFaceSet(m, [flatAt(m, f, 1)], d);
            expect(clean(m)).toEqual([]);
            for (const p of cyl(m, f)) {
                expect(p.r).toBeCloseTo(1, 9);
                expect(Math.min(Math.abs(p.z), Math.abs(p.z - 1.4))).toBeLessThan(1e-9);
            }
            const tops = arcsOf(m).filter((a) => Math.abs(toLocal(f, a.center).z - 1.4) < 1e-9);
            expect(tops).toHaveLength(circle ? 1 : 2);
            for (const a of arcsOf(m)) expect(a.radius).toBeCloseTo(f.s, 9);
            expect(computeSignedVolume(m) / before).toBeCloseTo(1.4, 5);
        });

        it('both caps move: taller at both ends', () => {
            const m = round(f, circle);
            const before = computeSignedVolume(m);
            offsetFaceSet(m, [flatAt(m, f, 0), flatAt(m, f, 1)], 0.25 * f.s);
            expect(clean(m)).toEqual([]);
            const zs = cyl(m, f).map((p) => p.z);
            expect(Math.min(...zs)).toBeCloseTo(-0.25, 9);
            expect(Math.max(...zs)).toBeCloseTo(1.25, 9);
            expect(computeSignedVolume(m) / before).toBeCloseTo(1.5, 5);
        });

        it('the wall moves: the radius changes, the caps stay in their planes', () => {
            const m = round(f, circle);
            const before = computeSignedVolume(m);
            offsetFaceSet(m, curvedWalls(m), 0.5 * f.s);
            expect(clean(m)).toEqual([]);
            for (const p of cyl(m, f)) {
                expect(p.r).toBeCloseTo(1.5, 9);
                expect(Math.min(Math.abs(p.z), Math.abs(p.z - 1))).toBeLessThan(1e-9);
            }
            for (const a of arcsOf(m)) {
                expect(a.radius).toBeCloseTo(1.5 * f.s, 9);
                const c = toLocal(f, a.center);
                expect(Math.hypot(c.x, c.y)).toBeLessThan(1e-9);
            }
            expect(computeSignedVolume(m) / before).toBeCloseTo(2.25, 1);
        });

        it('every face moves: the radius and both ends grow by the distance', () => {
            const m = round(f, circle);
            offsetFaceSet(m, [...m.faces.values()], 0.2 * f.s);
            expect(clean(m)).toEqual([]);
            for (const p of cyl(m, f)) {
                expect(p.r).toBeCloseTo(1.2, 9);
                expect(Math.min(Math.abs(p.z + 0.2), Math.abs(p.z - 1.2))).toBeLessThan(1e-9);
            }
        });

        it('the wall moving inward stops where the radius reaches nothing', () => {
            const m = round(f, circle);
            const plan = planPlaneMove(m, rates(curvedWalls(m)));
            expect(plan.min!.reason).toBe('edge-collapses');
            expect(plan.min!.t / f.s).toBeCloseTo(-1, 5);
            const err = refusal(() => offsetFaceSet(m, curvedWalls(m), -1.2 * f.s));
            expect(err.reason).toBe('edge-collapses');
            expect(clean(m)).toEqual([]);
        });

        it('a preview at zero restores the very same arcs', () => {
            const m = round(f, circle);
            const arcs = arcsOf(m);
            const plan = planPlaneMove(m, rates(curvedWalls(m)));
            expect(plan.arcs).toHaveLength(arcs.length);
            applyPlaneMove(plan, 0.3 * f.s);
            expect(arcsOf(m).some((a) => arcs.includes(a))).toBe(false);
            applyPlaneMove(plan, 0);
            expect(arcsOf(m).sort()).toEqual(arcs.sort());
            for (const a of arcsOf(m)) expect(arcs.includes(a)).toBe(true);
            // The preview lines follow the arcs, not their chords.
            const segments = planeMoveSegments(m, plan, 0.3 * f.s);
            for (const p of segments) {
                const l = toLocal(f, p);
                expect(Math.hypot(l.x, l.y)).toBeCloseTo(1.3, 9);
            }
        });
    });

    describe.each([['one full circle', true], ['two half circles', false]] as const)('a cone frustum drawn as %s', (_, circle) => {
        // Radius 1 at z = 0, 0.5 at z = 1: the apex is at z = 2.
        const radiusAt = (z: number) => 1 - 0.5 * z;

        it('its wall is a cone facing out', () => {
            const m = round(f, circle, 0.5);
            for (const wall of curvedWalls(m)) {
                const frame = faceFrame(m, wall)!;
                expect(frame.kind).toBe('cone');
                const v = m.getFaceVertices(wall, 'outer')[0].position;
                const l = toLocal(f, v);
                const out = new Vector3(l.x, l.y, 0).normalize().multiplyScalar(2).add(new Vector3(0, 0, 1))
                    .normalize().transformDirection(f.m);
                expect(frameNormalAt(frame, v)!.dot(out)).toBeCloseTo(1, 9);
            }
        });

        it('the small cap moves along the axis and stays on the cone', () => {
            const m = round(f, circle, 0.5);
            offsetFaceSet(m, [flatAt(m, f, 1)], 0.5 * f.s);
            expect(clean(m)).toEqual([]);
            for (const p of cyl(m, f)) expect(p.r).toBeCloseTo(radiusAt(p.z), 9);
            expect(Math.max(...cyl(m, f).map((p) => p.z))).toBeCloseTo(1.5, 9);
            const top = arcsOf(m).filter((a) => Math.abs(toLocal(f, a.center).z - 1.5) < 1e-9);
            expect(top.length).toBeGreaterThan(0);
            for (const a of top) expect(a.radius / f.s).toBeCloseTo(0.25, 9);
        });

        it('the small cap stops at the apex', () => {
            const m = round(f, circle, 0.5);
            const plan = planPlaneMove(m, rates([flatAt(m, f, 1)]));
            expect(plan.max!.reason).toBe('edge-collapses');
            expect(plan.max!.t / f.s).toBeCloseTo(1, 5);
        });

        it('the wall moves: a coaxial cone the distance away', () => {
            const m = round(f, circle, 0.5);
            const d = 0.3;
            offsetFaceSet(m, curvedWalls(m), d * f.s);
            expect(clean(m)).toEqual([]);
            // The offset of a cone along its normal moves each circle out by d / cos α.
            const grow = d * Math.hypot(1, 0.5);
            for (const p of cyl(m, f)) {
                expect(Math.min(Math.abs(p.z), Math.abs(p.z - 1))).toBeLessThan(1e-9);
                expect(p.r).toBeCloseTo(radiusAt(p.z) + grow, 9);
            }
        });
    });

    describe('half a cylinder', () => {
        it('a cap moves; the curved wall and the flat back both follow', () => {
            const m = halfRound(f);
            expect(clean(m)).toEqual([]);
            expect(computeSignedVolume(m)).toBeGreaterThan(0);
            const before = computeSignedVolume(m);
            offsetFaceSet(m, [flatAt(m, f, 1)], 0.5 * f.s);
            expect(clean(m)).toEqual([]);
            // The soups' chords follow each face's own size (1e-3 of it), and
            // the taller wall is a larger face: the ratio holds to 1e-4.
            expect(computeSignedVolume(m) / before).toBeCloseTo(1.5, 4);
        });

        it('the curved wall moves: the half disc grows about its center', () => {
            const m = halfRound(f);
            offsetFaceSet(m, curvedWalls(m), 0.5 * f.s);
            expect(clean(m)).toEqual([]);
            for (const p of cyl(m, f)) expect(p.r).toBeCloseTo(1.5, 9);
            for (const v of m.vertices.values()) expect(Math.abs(toLocal(f, v.position).y)).toBeLessThan(1e-9);
        });

        it('the flat back moves off the axis only as far as the wall (corners on curved paths)', () => {
            const m = halfRound(f);
            const back = [...m.faces.values()].find((face) => {
                const frame = faceFrame(m, face);
                return frame?.kind === 'plane' && Math.abs(frame.normal.clone().transformDirection(f.m.clone().invert()).y) > 0.99;
            })!;
            const plan = planPlaneMove(m, rates([back]));
            expect(plan.max!.t / f.s).toBeCloseTo(1, 5);
            expect(plan.min!.t / f.s).toBeCloseTo(-1, 5);
            const before = m.toJSON();
            const err = refusal(() => offsetFaceSet(m, [back], 1.2 * f.s));
            expect(err.reason).toBe('edge-collapses');
            expect(m.toJSON()).toEqual(before);
        });
    });
});
