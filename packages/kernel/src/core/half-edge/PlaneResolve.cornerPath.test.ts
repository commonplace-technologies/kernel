/**
 * ADR-101 Phase 6 amendment (2026-11-12) — corners that move on a curve:
 * a round wall meeting a flat whose plane misses its axis (a D-shaft),
 * in three frames.
 */
import { describe, expect, it } from 'vitest';
import type { Face, HalfEdgeMesh } from './HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from './MeshValidator';
import { PlaneResolveRejection, applyPlaneMove, offsetFaceSet, planPlaneMove, planeMoveSegments } from './PlaneResolve';
import { faceFrame } from './PlaneResolveFrames';
import { FRAMES, curvedWalls, dShaft, dShaftArea, halfRound, toLocal, type Frame } from './PlaneResolve.testutil';

const clean = (m: HalfEdgeMesh) => validateMesh(m, undefined, { checkCoplanarFold: true });
const refusal = (run: () => unknown): PlaneResolveRejection => {
    try { run(); } catch (err) { if (err instanceof PlaneResolveRejection) return err; throw err; }
    throw new Error('expected a refusal');
};
/** The flat face whose outward normal is local −y. */
const flatBack = (m: HalfEdgeMesh, f: Frame): Face => [...m.faces.values()].find((face) => {
    const frame = faceFrame(m, face);
    return frame?.kind === 'plane' && frame.normal.clone().transformDirection(f.m.clone().invert()).y < -0.99;
})!;
const local = (m: HalfEdgeMesh, f: Frame) => [...m.vertices.values()].map((v) => toLocal(f, v.position));
/**
 * The volume over that of the solid as built, against the ratio of the
 * sections' exact areas. The soups' chords follow each face's own size
 * (1e-3 of it), so a volume is a little under its exact value, and by
 * about the same fraction before and after.
 */
const ratio = (m: HalfEdgeMesh, before: number) => computeSignedVolume(m) / before;
const VOLUME_DIGITS = 3;

describe.each(FRAMES)('corners on curved paths — $name', (f) => {
    const H = 0.5;

    it('the D-shaft is a valid solid with the expected volume', () => {
        const m = dShaft(f, H);
        expect(clean(m)).toEqual([]);
        expect(computeSignedVolume(m) / f.s ** 3 / dShaftArea(1, H)).toBeCloseTo(1, 2);
    });

    describe.each([['in', -0.2], ['out', 0.3]] as const)('the round wall pushed %s', (_, d) => {
        it('slides the corners along the flat: radius changes, the flat holds its plane', () => {
            const m = dShaft(f, H);
            const before = computeSignedVolume(m);
            offsetFaceSet(m, curvedWalls(m), d * f.s);
            expect(clean(m)).toEqual([]);
            for (const p of local(m, f)) {
                expect(Math.hypot(p.x, p.y)).toBeCloseTo(1 + d, 9);
                expect(p.y).toBeCloseTo(-H, 9);
            }
            expect(ratio(m, before)).toBeCloseTo(dShaftArea(1 + d, H) / dShaftArea(1, H), VOLUME_DIGITS);
        });
    });

    it('the wall pushed in stops where the flat would become tangent', () => {
        const m = dShaft(f, H);
        const plan = planPlaneMove(m, new Map(curvedWalls(m).map((w) => [w.id, 1])));
        expect(plan.min?.reason).toBe('edge-collapses');
        expect(plan.min!.t / f.s).toBeCloseTo(-(1 - H), 5);
        const before = m.toJSON();
        expect(refusal(() => offsetFaceSet(m, curvedWalls(m), -0.6 * f.s)).reason).toBe('edge-collapses');
        expect(m.toJSON()).toEqual(before);
    });

    describe.each([['out', 0.2], ['in', -0.3]] as const)('the flat pushed %s', (_, d) => {
        it('moves; its corners slide round the wall', () => {
            const m = dShaft(f, H);
            const before = computeSignedVolume(m);
            offsetFaceSet(m, [flatBack(m, f)], d * f.s);
            expect(clean(m)).toEqual([]);
            for (const p of local(m, f)) {
                const onFlat = Math.abs(p.y + H + d) < 1e-9;
                expect(onFlat || Math.abs(Math.hypot(p.x, p.y) - 1) < 1e-9).toBe(true);
                if (onFlat) expect(Math.hypot(p.x, p.y)).toBeCloseTo(1, 9);
            }
            expect(ratio(m, before)).toBeCloseTo(dShaftArea(1, H + d) / dShaftArea(1, H), VOLUME_DIGITS);
        });
    });

    it('a half cylinder\'s flat back moves off the axis', () => {
        const m = halfRound(f);
        const before = computeSignedVolume(m);
        offsetFaceSet(m, [flatBack(m, f)], 0.2 * f.s);
        expect(clean(m)).toEqual([]);
        expect(ratio(m, before)).toBeCloseTo(dShaftArea(1, 0.2) / (Math.PI / 2), VOLUME_DIGITS);
    });

    it('a preview at zero restores the mesh exactly, and the segments follow the arc', () => {
        const m = dShaft(f, H);
        const before = m.toJSON();
        const plan = planPlaneMove(m, new Map(curvedWalls(m).map((w) => [w.id, 1])));
        applyPlaneMove(plan, -0.25 * f.s);
        expect(planeMoveSegments(m, plan, -0.25 * f.s).length).toBeGreaterThan(0);
        applyPlaneMove(plan, 0);
        expect(m.toJSON()).toEqual(before);
    });
});
