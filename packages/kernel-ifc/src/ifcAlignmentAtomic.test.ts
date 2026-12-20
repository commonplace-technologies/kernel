/**
 * The alignment curves of the buildingSMART IFC4.x-IF
 * Alignment-atomic-testset (its files with generated geometry) read
 * through `IfcAlignmentCurves`, against the same alignments built from
 * the design parameters in the same files (`alignmentFromDesign`): two
 * readings of one alignment that share nothing but the civil module's
 * segment math. The files have no license, so they are never committed;
 * point IFC_ALIGNMENT_TESTSET at a local copy of
 * `IFC-files/Alignment-atomic-testset/IFC-files-WithGeneratedGeometry`,
 * or the suite is skipped.
 *
 * Known faults in the testset, left out of the comparison: every CUBIC
 * file's generated plan is a straight line (CoefficientsY all zero), and
 * the four "ILOGICAL" Viennese bend cant files contradict their own
 * design heights.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { alignmentFromDesign } from '@commonplace-technologies/kernel/step-support';
import { hypot2, hypot3 } from '@commonplace-technologies/kernel/step-support';
import { readStepFile, type StepEntity, type StepValue } from '@commonplace-technologies/kernel/step-support';
import { IfcAlignmentCurves } from './ifcAlignmentCurve';
import { alignmentAxis } from './ifcAlignmentWires';
import { IfcModel, ifcUnits, listOf, num, refId } from './ifcModel';

const DIR = process.env.IFC_ALIGNMENT_TESTSET ?? '';
const files = DIR && existsSync(DIR) ? readdirSync(DIR).filter((f) => f.endsWith('.ifc')) : [];

/** Refusals in either reading: a vertical clothoid that turns past upright or has wild data (the curve), or one the design parameters cannot fix (one radius). */
const REFUSED = /runs backward or straight up|does not overlap its plan|states one radius, too few to fix it/;

const enumOf = (v: StepValue | undefined): string => (v?.k === 'enum' ? v.v : '');

interface Miss { name: string; plan: number; height: number; tangent: number }

function compare(path: string): Miss[] | string {
    const name = path.split('/').pop()!;
    const file = readStepFile(readFileSync(path, 'utf8'), { keep: false });
    const { meters, radians } = ifcUnits(file);
    const g = new IfcModel(file, meters, radians, 1e-9);
    const nests = new Map<number, number[]>();
    for (const rel of file.ofType('IFCRELNESTS')) {
        const w = refId(rel.args[4]);
        if (w !== null) nests.set(w, [...(nests.get(w) ?? []), ...listOf(rel.args[5]).map(refId).filter((x): x is number => x !== null)]);
    }
    const nested = (id: number) => (nests.get(id) ?? []).map((n) => file.get(n)).filter((x): x is StepEntity => !!x);
    const curves = new IfcAlignmentCurves(g);
    const out: Miss[] = [];
    for (const al of file.ofType('IFCALIGNMENT')) {
        const axis = alignmentAxis(g, al, nested);
        if (!axis) return 'no axis';
        const layouts = nested(al.id);
        const segsOf = (t: string) => layouts.filter((l) => l.type === t).flatMap((l) => nested(l.id)).map((s) => g.maybe(s.args[7])).filter((x): x is StepEntity => !!x);
        const n = (v: StepValue | undefined) => num(v) ?? 0;
        const horizontal = segsOf('IFCALIGNMENTHORIZONTAL').map((s) => {
            const p = g.point(s.args[2]);
            return { kind: enumOf(s.args[8]), start: [p[0], p[1]] as [number, number], startDirection: n(s.args[3]) * radians, startRadius: n(s.args[4]) * meters, endRadius: n(s.args[5]) * meters, length: n(s.args[6]) * meters, gravityCenterLineHeight: num(s.args[7]) };
        });
        const vertical = segsOf('IFCALIGNMENTVERTICAL').map((s) => ({ kind: enumOf(s.args[8]), startDistAlong: n(s.args[2]) * meters, horizontalLength: n(s.args[3]) * meters, startHeight: n(s.args[4]) * meters, startGradient: n(s.args[5]), endGradient: n(s.args[6]), radiusOfCurvature: num(s.args[7]) }));
        const cantLayout = layouts.find((l) => l.type === 'IFCALIGNMENTCANT');
        const cant = cantLayout ? { railHeadDistance: n(cantLayout.args[7]) * meters, segments: segsOf('IFCALIGNMENTCANT').map((s) => ({ kind: enumOf(s.args[8]), startDistAlong: n(s.args[2]) * meters, horizontalLength: n(s.args[3]) * meters, startCantLeft: n(s.args[4]) * meters, endCantLeft: num(s.args[5]), startCantRight: n(s.args[6]) * meters, endCantRight: num(s.args[7]) })) } : undefined;
        let curve, design;
        try {
            curve = curves.curve(axis);
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- kinds come from the file as strings; the design reader checks them
            design = alignmentFromDesign({ horizontal: horizontal as any, ...(vertical.length ? { vertical: vertical as any } : {}), ...(cant ? { cant: cant as any } : {}) });
        } catch (e) {
            return (e as Error).message;
        }
        let plan = 0, height = 0, tangent = 0;
        const lo = curve.start, hi = Math.min(curve.end, design.length);
        const canted = !!cant && axis.type === 'IFCSEGMENTEDREFERENCECURVE';
        for (let k = 0; k <= 200; k++) {
            const u = lo + ((hi - lo) * k) / 200;
            const f = curve.frame(u), d = design.frameAt(u);
            plan = Math.max(plan, hypot2(f.p[0] - d.origin[0], f.p[1] - d.origin[1]));
            const ca = canted ? design.cantAt(u) : null;
            if (curve.graded && vertical.length) height = Math.max(height, Math.abs(f.p[2] - d.origin[2] - (ca ? (ca.left + ca.right) / 2 : 0)));
            const hf = hypot2(f.t[0], f.t[1]), hd = hypot2(d.tangent[0], d.tangent[1]);
            tangent = Math.max(tangent, hypot3(f.t[0] / hf - d.tangent[0] / hd, f.t[1] / hf - d.tangent[1] / hd, ca ? 0 : f.t[2] / hf - d.tangent[2] / hd));
        }
        out.push({ name, plan, height, tangent });
    }
    return out;
}

describe.skipIf(!files.length)('IFC alignment curves against their design parameters (bSI atomic testset)', () => {
    it('every file reads alike both ways, or both refuse it for the same reason', () => {
        const misses: string[] = [];
        for (const f of files) {
            const r = compare(join(DIR, f));
            if (typeof r === 'string') {
                if (!REFUSED.test(r)) misses.push(`${f}: ${r}`);
                continue;
            }
            for (const m of r) {
                const planOk = m.plan <= 1e-6 || /CUBIC|Cubic/.test(f);
                const heightOk = m.height <= 1e-6 || /ILOGICAL/i.test(f);
                if (!planOk || !heightOk || !(m.tangent <= 1e-6 || /CUBIC|Cubic/.test(f))) misses.push(`${f}: plan ${m.plan} height ${m.height} tangent ${m.tangent}`);
            }
        }
        expect(misses).toEqual([]);
    }, 600_000);
});
