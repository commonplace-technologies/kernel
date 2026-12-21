/**
 * Area sweeps along alignment curves (`ifcAlignmentSweep.ts`): a 2 × 1 m
 * rectangle swept along a gradient curve, a segmented reference curve
 * and a plan arc, its corners worked out by hand. With a fixed reference
 * straight up, the rectangle's 2 m side stands square to the directrix
 * and its 1 m side lies across it, to the right of the tangent.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** An entity reference, `#n`. */
const ref = (n: number): string => `#${n}`;

/** An IFC 4.3 file in meters: the curve's entities `curve`, and one element whose body is entity 110 (`sweep`). */
function file(curve: string, sweep: string): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-13T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-06,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#40=IFCDIRECTION((0.,0.,1.));
#100=IFCBUILTELEMENT('1hOSvn6df7F8_7GcBWlRGQ',$,'B',$,$,#30,#101,$,$);
#101=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));
#102=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedSweptSolid',(#110));
#111=IFCRECTANGLEPROFILEDEF(.AREA.,$,#112,2.,1.);
#112=IFCAXIS2PLACEMENT2D(#12,$);
#200=IFCCARTESIANPOINT((0.,0.));
#201=IFCDIRECTION((1.,0.));
#202=IFCVECTOR(#201,1.);
#203=IFCLINE(#200,#202);
#204=IFCAXIS2PLACEMENT2D(#200,$);
#205=IFCCIRCLE(#204,50.);
${curve}
#110=${sweep};
ENDSEC;
END-ISO-10303-21;
`);
}

/** A curve segment `#n` placed at `at` heading `dir`, cutting `length` from `parent` from `start`. */
const segment = (n: number, at: string, dir: string, start: number, length: number, parent: number) =>
    `${ref(n)}=IFCCURVESEGMENT(.CONTINUOUS.,${ref(n + 1)},IFCLENGTHMEASURE(${start.toPrecision(17)}),IFCLENGTHMEASURE(${length.toPrecision(17)}),${ref(parent)});
${ref(n + 1)}=IFCAXIS2PLACEMENT2D(${ref(n + 2)},${ref(n + 3)});
${ref(n + 2)}=IFCCARTESIANPOINT((${at}));
${ref(n + 3)}=IFCDIRECTION((${dir}));`;

/** A straight plan 100 m along x. */
const plan = `${segment(220, '0.,0.', '1.,0.', 0, 100, 203)}
#240=IFCCOMPOSITECURVE((#220),.F.);`;

/** A fixed reference sweep of the rectangle along `#directrix` from `start` to `end`. */
const fixed = (directrix: number, start: number, end: number, reference = ref(40)) =>
    `IFCFIXEDREFERENCESWEPTAREASOLID(#111,$,${ref(directrix)},IFCNONNEGATIVELENGTHMEASURE(${start}.),IFCNONNEGATIVELENGTHMEASURE(${end}.),${reference})`;

async function read(bytes: Uint8Array) {
    const got = await readIfcBodies(bytes);
    if (!got.ok) throw new Error(got.error.message);
    expect(got.stats.refused).toEqual({});
    expect(got.stats.areaSweeps).toBe(1);
    const [el] = got.elements;
    expect(el.refused).toEqual([]);
    for (const b of el.bodies) expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    return el.bodies;
}

type Body = Awaited<ReturnType<typeof read>>[number];
const corners = (b: Body) => [...meshOf(b.model).vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z]);
/** Whether `want` is one of the body's corners, within `tol`. */
const hasCorner = (b: Body, want: number[], tol = 1e-9) =>
    expect(Math.min(...corners(b).map((p) => Math.hypot(p[0] - want[0], p[1] - want[1], p[2] - want[2])))).toBeLessThan(tol);
const volume = (b: Body) => computeMassProperties(meshOf(b.model)).volume!;

describe('readIfcBodies: area sweeps along alignment curves', () => {
    it('along a steady grade, from StartParam to EndParam: a prism, square to the slope', async () => {
        const g = 0.03, n = Math.sqrt(1 + g * g);
        const curve = `${plan}
${segment(250, '0.,10.', `1.,${g}`, 0, 100 * n, 203)}
#270=IFCGRADIENTCURVE((#250),.F.,#240,$);`;
        const [b] = await read(file(curve, fixed(270, 10, 90)));
        expect(Math.abs(volume(b) / (2 * 80 * n) - 1)).toBeLessThan(1e-9);
        // At 90 m: the axis at height 10 + 2.7; the 2 m side along up tilted back by the grade, the 1 m side to the right.
        const up = [-g / n, 0, 1 / n];
        for (const [px, py] of [[1, 0.5], [-1, -0.5]]) hasCorner(b, [90 + px * up[0], -py, 10 + 90 * g + px * up[2]]);
    });

    it('where the grade turns without a vertical curve, one solid either side', async () => {
        const g = 0.04, n = Math.sqrt(1 + g * g);
        const curve = `${plan}
${segment(250, '0.,0.', '1.,0.', 0, 50, 203)}
${segment(260, '50.,0.', `1.,${g}`, 0, 50 * n, 203)}
#270=IFCGRADIENTCURVE((#250,#260),.F.,#240,$);`;
        const bodies = await read(file(curve, fixed(270, 20, 80)));
        // Each ends square to its own tangent at the turn: eight corners at 50 m, not four.
        const at50 = bodies.flatMap(corners).filter((p) => Math.abs(p[0] - 50) < 0.1);
        expect(new Set(at50.map((p) => p.map((x) => x.toFixed(6)).join())).size).toBe(8);
        const total = bodies.reduce((s, b) => s + volume(b), 0);
        expect(Math.abs(total / (2 * (30 + 30 * n)) - 1)).toBeLessThan(1e-9);
    });

    it('along a plan arc: the area times the arc, within the fit of its edges', async () => {
        // A quarter circle of radius 50, turning left; the rectangle centered on it.
        const curve = `${segment(220, '0.,0.', '1.,0.', 0, 25 * Math.PI, 205)}
#240=IFCCOMPOSITECURVE((#220),.F.);`;
        const [b] = await read(file(curve, fixed(240, 0, 50)));
        expect(Math.abs(volume(b) / (2 * 50) - 1)).toBeLessThan(1e-6);
        const turn = 50 / 50;
        hasCorner(b, [50 * Math.sin(turn) + 0.5 * Math.sin(turn), 50 - 50 * Math.cos(turn) - 0.5 * Math.cos(turn), 1], 1e-6);
    });

    it('a directrix-derived reference turns with the cant since the directrix starts', async () => {
        // The cant rolls the left side up from 0 at the start to r at 50 m, then holds r.
        const r = 0.05;
        const cant = (roll: number) => `(0.,${-Math.sin(roll)},${Math.cos(roll)})`;
        const curve = `${plan}
${segment(250, '0.,0.', '1.,0.', 0, 100, 203)}
#270=IFCGRADIENTCURVE((#250),.F.,#240,$);
#280=IFCCURVESEGMENT(.CONTINUOUS.,#281,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(50.),#203);
#281=IFCAXIS2PLACEMENT3D(#12,#283,#284);
#283=IFCDIRECTION(${cant(0)});
#284=IFCDIRECTION((1.,0.,0.));
#285=IFCCURVESEGMENT(.CONTINUOUS.,#286,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(50.),#203);
#286=IFCAXIS2PLACEMENT3D(#287,#288,#284);
#287=IFCCARTESIANPOINT((50.,0.,0.));
#288=IFCDIRECTION(${cant(r)});
#289=IFCAXIS2PLACEMENT3D(#291,#288,#284);
#291=IFCCARTESIANPOINT((100.,0.,0.));
#290=IFCSEGMENTEDREFERENCECURVE((#280,#285),.F.,#270,#289);`;
        const derived = fixed(290, 10, 90).replace('IFCFIXEDREFERENCESWEPTAREASOLID', 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID');
        const bodies = await read(file(curve, derived));
        // The profile's x (up, unrolled) turned by the roll about the tangent: (0, -sin, cos); its y = t × x.
        const [b] = bodies;
        for (const [u, roll] of [[10, r / 5], [90, r]]) {
            const x = [0, -Math.sin(roll), Math.cos(roll)], y = [0, -Math.cos(roll), -Math.sin(roll)];
            for (const [px, py] of [[1, 0.5], [-1, 0.5]]) hasCorner(b, [u, px * x[1] + py * y[1], px * x[2] + py * y[2]]);
        }
        // A fixed reference does not turn.
        const plain = await read(file(curve, fixed(290, 10, 90)));
        hasCorner(plain[0], [90, -0.5, 1]);
    });

    it('refuses a reference along the directrix and an EndParam past its end', async () => {
        const curve = `${plan}
${segment(250, '0.,0.', '1.,0.', 0, 100, 203)}
#270=IFCGRADIENTCURVE((#250),.F.,#240,$);
#41=IFCDIRECTION((1.,0.,0.));`;
        const refused = async (sweep: string) => {
            const got = await readIfcBodies(file(curve, sweep));
            if (!got.ok) throw new Error(got.error.message);
            return Object.keys(got.stats.refused).join('; ');
        };
        expect(await refused(fixed(270, 0, 50, ref(41)))).toMatch(/fixed reference along the directrix/);
        expect(await refused(fixed(270, 0, 150))).toMatch(/past the end/);
    });
});
