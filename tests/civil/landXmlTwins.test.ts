/**
 * A LandXML alignment and the IFC 4.3 alignment its program wrote beside
 * it (buildingSMART's infrastructure unit tests, CC BY 4.0): the LandXML
 * read and the IFC's design parameters, both through `alignmentFromDesign`,
 * agree in plan and height, and differ only by the origin the LandXML
 * reader took off.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import { alignmentFromDesign, loadKernel, readStepFile, type StepEntity, type StepValue } from '@commonplace-technologies/kernel/step-support';
import { IfcModel, ifcUnits, listOf, num, refId } from '../../packages/kernel-ifc/src/ifcModel';
import { readLandXml } from '../../packages/kernel-civil/src/landXmlApi';

const FIXTURES = join(__dirname, '../../test-models/import/landxml');

beforeAll(async () => { await loadKernel(); });

/** The first alignment of an IFC file, from its horizontal and vertical design segments. */
function ifcAlignment(path: string) {
    const file = readStepFile(readFileSync(path, 'latin1'), { keep: false });
    const { meters, radians } = ifcUnits(file);
    const model = new IfcModel(file, meters, radians, 1e-9);
    const nests = new Map<number, number[]>();
    for (const rel of file.ofType('IFCRELNESTS')) {
        const whole = refId(rel.args[4]);
        if (whole !== null) nests.set(whole, [...(nests.get(whole) ?? []), ...listOf(rel.args[5]).map(refId).filter((x): x is number => x !== null)]);
    }
    const nested = (id: number) => (nests.get(id) ?? []).map((n) => file.get(n)).filter((x): x is StepEntity => !!x);
    const n = (v: StepValue | undefined) => num(v) ?? 0;
    const kind = (v: StepValue | undefined) => (v?.k === 'enum' ? v.v : '');
    const [alignment] = file.ofType('IFCALIGNMENT');
    const layouts = nested(alignment.id);
    const segments = (type: string) => layouts.filter((l) => l.type === type).flatMap((l) => nested(l.id)).map((s) => model.maybe(s.args[7])).filter((x): x is StepEntity => !!x);
    const horizontal = segments('IFCALIGNMENTHORIZONTAL').map((s) => {
        const p = model.point(s.args[2]);
        return { kind: kind(s.args[8]), start: [p[0], p[1]] as const, startDirection: n(s.args[3]) * radians, startRadius: n(s.args[4]) * meters, endRadius: n(s.args[5]) * meters, length: n(s.args[6]) * meters };
    });
    const vertical = segments('IFCALIGNMENTVERTICAL').map((s) => ({
        kind: kind(s.args[8]), startDistAlong: n(s.args[2]) * meters, horizontalLength: n(s.args[3]) * meters, startHeight: n(s.args[4]) * meters,
        startGradient: n(s.args[5]), endGradient: n(s.args[6]), radiusOfCurvature: num(s.args[7]) ?? null,
    }));
    // The IFC's enumerations, as strings, are the kinds alignmentFromDesign names.
    return { design: alignmentFromDesign({ horizontal, ...(vertical.length ? { vertical } : {}) } as Parameters<typeof alignmentFromDesign>[0]), meters };
}

it.each([
    // [LandXML, IFC, plan, height]: the IFC files write fewer digits than the LandXML ones.
    ['UT-Alignment-Aplitop-1.xml', 'UT-Alignment-Aplitop-1.IFC', 2e-6, 5e-5],
    ['PR_Twin_Branch_section_alignment.xml', 'PR_Twin_Branch_section_alignment.ifc', 1e-6, 1e-9],
] as const)('%s agrees with its IFC twin', async (xml, ifc, planMiss, heightMiss) => {
    const r = await readLandXml(new Uint8Array(readFileSync(join(FIXTURES, xml))));
    if (!r.ok) throw new Error(r.error.message);
    const read = r.alignments[0].alignment!;
    const { design, meters } = ifcAlignment(join(FIXTURES, ifc));
    expect(read.length).toBeCloseTo(design.length, 6);
    // The IFC is in the file's own frame; the LandXML read is measured from its origin.
    const offset = [r.origin[0] * meters, r.origin[1] * meters];
    let plan = 0, height = 0, compared = 0;
    /** The height at `d`, or undefined where the profile does not reach. */
    const heightOf = (a: typeof read, d: number) => { try { return a.heightAt(d).height; } catch { return undefined; } };
    for (let k = 0; k <= 400; k++) {
        const d = (design.length * k) / 400;
        const p = read.at(d).point, q = design.at(d).point;
        plan = Math.max(plan, Math.hypot(q[0] - p[0] - offset[0], q[1] - p[1] - offset[1]));
        const zd = heightOf(design, d), zr = heightOf(read, d);
        if (zd !== undefined && zr !== undefined) { height = Math.max(height, Math.abs(zd - zr - r.origin[2] * meters)); compared++; }
    }
    expect(plan).toBeLessThan(planMiss);
    expect(height).toBeLessThan(heightMiss);
    expect(compared).toBeGreaterThan(100);
});
