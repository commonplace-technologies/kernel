/**
 * Found by the tolerance-straddling soak (2026-12-07): Booleans of solids a
 * few tolerances from coincidence.
 *
 * - Two coaxial cylinders, the shorter one 3e-6 to 1e-4 wider, united. The
 *   imprint cuts the wider one's cap along the narrower one's wall: a circle
 *   a few millionths inside the cap's rim. Validator rule 8e read the two
 *   circles through their chords, which cross wherever the sag is wider than
 *   the gap, so the exact engine refused the imprint (`imprint:invalid`) and
 *   the BSP fallback, its re-fit failing the same rule, committed 64-sided
 *   walls: a union 0.16% smaller than its larger operand. Two arcs in one
 *   plane are now read off their circles (`arcArcCrossing`).
 * - A box beside another turned 1e-6 rad against it, intersected. The exact
 *   sew made the wedge they share, a sliver thinner than the tolerance whose
 *   two walls coincide (rule 36), and refused it as invalid; the BSP soup did
 *   not close (`numerical-failure`). A result no thicker than the weld is
 *   now nothing kept (`empty-result`), as for the box turned the other way.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext, MeshHistory } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeMassProperties } from '../half-edge/MassProperties';
import { validateMesh } from '../half-edge/MeshValidator';
import { arcArcCrossing } from '../half-edge/ConicLoopContainment';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { loadKernel } from '../kernelLoad';
import { cuboid } from './cuboidVerb';
import { intersect, unite } from './combineVerb';

type P = [number, number, number];

async function cylinder(cm: MeshHistory, z0: number, radius: number, height: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const center: P = [1, 1, z0];
    const r = await cuboid(meshVerbContext(mesh, cm), {
        base: { shape: 'sector', center, rim: [1 + radius, 1, z0], normal: [0, 0, 1], sweep: 2 * Math.PI },
        height,
    });
    expect(r.ok).toBe(true);
    return mesh;
}

async function box(cm: MeshHistory, origin: [number, number], turn: number): Promise<HalfEdgeMesh> {
    const mesh = new HalfEdgeMesh();
    const [ox, oy] = origin;
    const ax = [2 * Math.cos(turn), 2 * Math.sin(turn)];
    const ay = [-2 * Math.sin(turn), 2 * Math.cos(turn)];
    const r = await cuboid(meshVerbContext(mesh, cm), {
        base: {
            shape: 'rectangle',
            corners: [[ox, oy, 0], [ox + ax[0], oy + ax[1], 0], [ox + ax[0] + ay[0], oy + ax[1] + ay[1], 0], [ox + ay[0], oy + ay[1], 0]],
        },
        height: 2,
    });
    expect(r.ok).toBe(true);
    return mesh;
}

const volume = (m: HalfEdgeMesh) => computeMassProperties(m).volume ?? NaN;

describe('Booleans a few tolerances from coincidence (tolerance-straddling soak)', () => {
    it.each([3e-6, 1e-5, 3e-5, 1e-4])('unites coaxial cylinders, the inner one %s wider, exactly', async (grow) => {
        await loadKernel();
        const cm = new MeshHistory();
        const outer = await cylinder(cm, 0, 1, 2);
        const inner = await cylinder(cm, 0.5, 1 + grow, 1);
        const result = await unite(meshVerbContext(outer, cm), { other: inner });
        expect(result.error?.code ?? 'ok').toBe('ok');
        expect(result.value).toEqual({ engine: 'exact', faceted: 0 });
        expect(validateMesh(outer, '+1')).toEqual([]);
        const want = 2 * Math.PI + Math.PI * ((1 + grow) ** 2 - 1);
        expect(Math.abs(volume(outer) - want) / want).toBeLessThan(1e-9);
    });

    it.each([1e-6, 3e-6])('intersects a box turned %s rad against its neighbor: nothing kept', async (turn) => {
        await loadKernel();
        const cm = new MeshHistory();
        const a = await box(cm, [0, 0], 0);
        const b = await box(cm, [2, 0.5], turn);
        const before = JSON.stringify(a.toJSON());
        const result = await intersect(meshVerbContext(a, cm), { other: b });
        expect(result.error?.code).toBe('empty-result');
        expect(JSON.stringify(a.toJSON())).toBe(before);
    });

    it('keeps the wedge once it is thicker than the tolerance', async () => {
        await loadKernel();
        const cm = new MeshHistory();
        const a = await box(cm, [0, 0], 0);
        const b = await box(cm, [2, 0.5], 1e-5);
        const result = await intersect(meshVerbContext(a, cm), { other: b });
        expect(result.error?.code ?? 'ok').toBe('ok');
        // A wedge 1.5 long, 1.5e-5 thick at its wide end, 2 high.
        expect(volume(a) / (0.5 * 1.5 * 1.5e-5 * 2)).toBeCloseTo(1, 6);
    });
});

describe('arcArcCrossing (validator rule 8e, two arcs in one plane)', () => {
    const arc = (cx: number, r: number): ArcCurve => ({
        type: 'arc', center: new Vector3(cx, 0, 0), normal: new Vector3(0, 0, 1), radius: r,
        startAngle: 0, sweepAngle: 2 * Math.PI, refAxis: new Vector3(1, 0, 0),
    });
    /** `n` chords round the circle, starting at `phase`: coarser than the gap they leave. */
    const ring = (c: ArcCurve, n: number, phase: number) => Array.from({ length: n + 1 }, (_, i) => {
        const t = phase + (2 * Math.PI * i) / n;
        return c.center.clone().add(new Vector3(c.radius * Math.cos(t), c.radius * Math.sin(t), 0));
    });

    it('two concentric circles 1e-5 apart do not cross, though their chords do', () => {
        const a = arc(0, 1);
        const b = arc(0, 1 + 1e-5);
        expect(arcArcCrossing(a, ring(a, 64, 0.01), b, ring(b, 64, 0.03))).toBeNull();
    });

    it('two circles that do cross are reported where they cross', () => {
        const a = arc(0, 1);
        const b = arc(1, 1);
        const hit = arcArcCrossing(a, ring(a, 64, 0), b, ring(b, 64, 0));
        expect(hit).not.toBeNull();
        expect(hit!.x).toBeCloseTo(0.5, 9);
        expect(Math.abs(hit!.y)).toBeCloseTo(Math.sqrt(3) / 2, 9);
    });

    it('leaves one circle drawn twice to the chord reading', () => {
        const a = arc(0, 1);
        expect(arcArcCrossing(a, ring(a, 64, 0), arc(0, 1), ring(a, 64, 0))).toBeUndefined();
    });
});
