/**
 * Plan 114 writer gap 4 — a `surface-trim` on a `uv-line` or `uv-arc` is
 * written as the exact curve it is where one exists: a ruling as a `LINE`,
 * a constant-height line on a cylinder as a `CIRCLE`, and a line or an arc
 * on a Bézier host as a rational B-spline through the host's own points.
 * A sloped line on a cylinder has no exact form and stays fitted.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '@commonplace-technologies/kernel/step-support';
import { mkdirSync, writeFileSync } from 'node:fs';
import type { HalfEdge, HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import { isSurfaceTrim, type SurfaceTrim } from '../../kernel/src/core/half-edge/EdgeCurve';
import { sketchDrawSegment } from '../../kernel/src/core/arrangement/ArrangementFaceSync';
import { retagEdgeAsSurfaceTrim } from '../../kernel/src/core/half-edge/MeshSurfaceTrimEdges';
import { sampleHalfEdgeAtParameters } from '../../kernel/src/core/half-edge/EdgeTessellation';
import { loadDevelopedArcEvaluator } from '../../kernel/src/core/half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../../kernel/src/core/half-edge/HostPatchCore';
import { WALL_FRAMES } from '../../kernel/src/core/half-edge/CurvedEdgeChord.testutil';
import { FRAMES, bezierSheet, chartPoint } from '../../kernel/src/core/half-edge/GeodesicCircle.testutil';
import { readStepFile } from '@commonplace-technologies/kernel/step-support';
import { exportPlacements, type StepExportResult } from './StepExporter';
import { evalNurbs } from '../../kernel/src/core/io/brep/StepNurbs';
import { exactTrimCurve } from '../../kernel/src/core/io/brep/StepTrimExact';
import { railPairPoint, type RailPairValue } from '../../kernel/src/core/math/RailPairEval';

const OUT = process.env.STEP_ORACLE_OUT;
const opts = { projectName: 'Test', author: '', timestamp: new Date('2026-11-28T00:00:00Z') };
const count = (text: string, type: string) => readStepFile(text).ofType(type).length;

function corpus(name: string, r: StepExportResult, points: Vector3[]): void {
    if (!OUT) return;
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}/${name}.step`, r.text);
    writeFileSync(`${OUT}/${name}.json`, JSON.stringify({ solids: r.summary.solids, sheets: r.summary.sheets, points: points.map((p) => [p.x, p.y, p.z]), tolerance: r.summary.tolerance }));
}

const trims = (mesh: HalfEdgeMesh): HalfEdge[] => {
    const seen = new Set<HalfEdge>();
    return [...mesh.halfEdges.values()].filter((h) => {
        if (!isSurfaceTrim(h.curve) || seen.has(h) || seen.has(h.twin!)) return false;
        seen.add(h);
        return true;
    });
};
const samples = (hs: HalfEdge[]) => hs.flatMap((h) => sampleHalfEdgeAtParameters(h, [0.2, 0.5, 0.8]));

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]);
});

describe('plan 114 gap 4: exact trims', () => {
    it.each(WALL_FRAMES)('a window on a cylinder wall (%s): its sill and head (trims at constant height) are CIRCLEs', (_, make) => {
        const { wall } = make();
        const ts = trims(wall.mesh);
        // The jambs run along rulings and are drawn as plain lines; the sill and head are the trims.
        expect(ts).toHaveLength(2);
        const r = exportPlacements([{ mesh: wall.mesh, world: new Matrix4() }], opts);
        expect(r.summary.edges).toMatchObject({ fitted: 0, sampled: 0 });
        // The wall's own rims are circles too, and its seam a line: no B-spline curve at all.
        expect(count(r.text, 'B_SPLINE_CURVE_WITH_KNOTS')).toBe(0);
        corpus(`trim-window-${_.replace(/[^a-z]+/g, '-')}`, r, samples(ts));
    });

    const sloped = (f: (typeof FRAMES)[number]) => {
        const w = bezierSheet(f);
        const a = w.mesh.addVertex(chartPoint(w.host, 0.15, 0.2));
        const b = w.mesh.addVertex(chartPoint(w.host, 0.8, 0.7));
        const segs = sketchDrawSegment(w.mesh, a, b);
        const host = w.mesh.faces.get(w.host.id)!;
        for (const s of segs) retagEdgeAsSurfaceTrim(w.mesh, s, host);
        return w;
    };

    it.each(FRAMES.map((f) => [f.name, f] as const))('a sloped line on a Bézier sheet (%s) is a polynomial B-spline, exact', (_, f) => {
        const w = sloped(f);
        const ts = trims(w.mesh);
        expect(ts.length).toBeGreaterThan(0);
        const r = exportPlacements([{ mesh: w.mesh, world: new Matrix4() }], opts);
        expect(r.summary.edges).toMatchObject({ fitted: 0, sampled: 0 });
        corpus(`trim-bezier-line-${f.k === 1 && f.offset.length() === 0 ? 'axis' : 'skew'}`, r, samples(ts));
    });

    it('an arc in the chart of a Bézier sheet is a rational B-spline through the host\'s points, in quarter turns', () => {
        const w = bezierSheet(FRAMES[1]);
        const { railA, railB } = w.host.surface as { railA: HalfEdge; railB: HalfEdge };
        const curve = (h: HalfEdge) => h.curve as RailPairValue['railA'];
        // The kernel's pairing on this sheet: rail B at 1 − u.
        const b = curve(railB) as { type: 'bezier-cubic'; controls: Vector3[] };
        const pair: RailPairValue = { railA: curve(railA), railB: { type: 'bezier-cubic', controls: [...b.controls].reverse() as never } };
        const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: w.host.id, uvCurve: { type: 'uv-arc', center: [0.5, 0.5], radius: 0.3, startAngle: 0.3, sweepAngle: 4.1 } };
        const ex = exactTrimCurve(trim, pair, null);
        expect(ex?.kind).toBe('nurbs');
        if (ex?.kind !== 'nurbs') return;
        // Two pieces of 120° or less would do; quarter turns: three pieces of 4.1/3 rad.
        expect(ex.nurbs.degree).toBe(8);
        expect(ex.nurbs.weights).not.toBeNull();
        const image = (a: number) => railPairPoint(pair, 0.5 + 0.3 * Math.cos(a), 0.5 + 0.3 * Math.sin(a));
        let worst = 0;
        for (let i = 0; i <= 100; i++) {
            const p = evalNurbs(ex.nurbs, i / 100);
            // The nearest point of the chart's own image: sampled, then refined by its angle.
            let lo = 0.3, hi = 4.4, best = lo;
            for (let j = 0, bd = Infinity; j <= 400; j++) {
                const a = 0.3 + (4.1 * j) / 400;
                const d = p.distanceTo(image(a));
                if (d < bd) { bd = d; best = a; }
            }
            lo = Math.max(0.3, best - 4.1 / 400); hi = Math.min(4.4, best + 4.1 / 400);
            for (let k = 0; k < 80; k++) {
                const m1 = lo + (hi - lo) / 3, m2 = hi - (hi - lo) / 3;
                if (p.distanceTo(image(m1)) < p.distanceTo(image(m2))) hi = m2; else lo = m1;
            }
            worst = Math.max(worst, p.distanceTo(image((lo + hi) / 2)));
        }
        expect(worst).toBeLessThan(1e-9);
        // Its ends are the chart's ends.
        expect(evalNurbs(ex.nurbs, 0).distanceTo(railPairPoint(pair, 0.5 + 0.3 * Math.cos(0.3), 0.5 + 0.3 * Math.sin(0.3)))).toBeLessThan(1e-9);
    });

    it('a sloped line on a cylinder has no exact form, and a nonzero offset stays fitted', () => {
        const { wall } = WALL_FRAMES[0][1]();
        const host = wall.host;
        const { railA, railB } = host.surface as { railA: HalfEdge; railB: HalfEdge };
        const pair = { railA: railA.curve, railB: railB.curve } as RailPairValue;
        const line: SurfaceTrim = { type: 'surface-trim', hostFaceId: host.id, uvCurve: { type: 'uv-line', start: [0.1, 0.2], end: [0.3, 0.6] } };
        expect(exactTrimCurve(line, pair, null)).toBeNull();
        const off: SurfaceTrim = { ...line, uvCurve: { type: 'uv-line', start: [0.1, 0.2], end: [0.1, 0.6] }, offset: 0.1 };
        expect(exactTrimCurve(off, pair, null)).toBeNull();
    });
});
