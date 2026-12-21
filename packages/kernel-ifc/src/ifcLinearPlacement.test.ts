/**
 * Linear placements (`ifcLinearPlacement.ts`): an element placed along an
 * alignment's curve, each point and frame worked out by hand (a clothoid's
 * by the power series of its Fresnel integrals). A 0.4 × 0.2 m box 1 m
 * tall stands at each placement; its body's matrix is the placement.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { readIfcBodies } from './ifcBodies';

/** An entity reference, `#n`. */
const ref = (n: number): string => `#${n}`;

/**
 * An IFC 4.3 file in meters: the alignment curve's entities `curve`, and
 * one box placed by `placement` (entity 300).
 */
function file(curve: string, placement: string): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-10T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCDIRECTION((0.,0.,1.));
#100=IFCBUILTELEMENT('1hOSvn6df7F8_7GcBWlRGQ',$,'B',$,$,#300,#101,$,$);
#101=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));
#102=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#110));
#110=IFCEXTRUDEDAREASOLID(#111,$,#40,1.);
#111=IFCRECTANGLEPROFILEDEF(.AREA.,$,#112,0.4,0.2);
#112=IFCAXIS2PLACEMENT2D(#12,$);
#200=IFCCARTESIANPOINT((0.,0.));
#201=IFCDIRECTION((1.,0.));
#202=IFCVECTOR(#201,1.);
#203=IFCLINE(#200,#202);
#204=IFCAXIS2PLACEMENT2D(#200,$);
${curve}
${placement}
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

/** The placement (entity 300) at `along` on the curve `curve`, offset across, up and along; Axis and RefDirection as given. */
const placedAt = (curve: number, along: number, offsets = '0.,0.,0.', axes = '$,$') =>
    `#300=IFCLINEARPLACEMENT($,#301,$);
#301=IFCAXIS2PLACEMENTLINEAR(#302,${axes});
#302=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(${along.toPrecision(17)}),${offsets},${ref(curve)});`;

async function matrixOf(bytes: Uint8Array): Promise<readonly number[]> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    const [el] = read.elements;
    expect(el.refused).toEqual([]);
    return el.bodies[0].matrix;
}

async function refusalOf(bytes: Uint8Array): Promise<string> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    return Object.keys(read.stats.refused).join('; ');
}

const close = (got: readonly number[], want: readonly number[], tol = 1e-9) => want.forEach((w, i) => expect(Math.abs(got[i] - w)).toBeLessThan(tol));

/** A line 100 m north from (10, 5), then a quarter turn left of radius 50: the horizontal alignment. */
const lineThenArc = `#210=IFCCIRCLE(#204,50.);
${segment(220, '10.,5.', '0.,1.', 0, 100, 203)}
${segment(230, '10.,105.', '0.,1.', 0, 25 * Math.PI, 210)}
#240=IFCCOMPOSITECURVE((#220,#230),.F.);`;

describe('readIfcBodies: linear placements', () => {
    it('on a line: the distance along it, offsets left, up and along', async () => {
        const m = await matrixOf(file(lineThenArc, placedAt(240, 40, '2.,3.,1.')));
        // North at (10, 45): left is west, so x 10 − 2; along adds 1 north.
        close(m.slice(12, 15), [8, 46, 3]);
        close(m.slice(0, 3), [0, 1, 0]);
        close(m.slice(8, 11), [0, 0, 1]);
    });

    it('on a circle\'s arc, its tangent turned with it', async () => {
        // A quarter turn into the arc about (−40, 105): at (−40, 155) heading west, left is south.
        const m = await matrixOf(file(lineThenArc, placedAt(240, 100 + 25 * Math.PI, '2.,0.,0.')));
        close(m.slice(12, 15), [-40, 153, 0]);
        close(m.slice(0, 3), [-1, 0, 0]);
        close(m.slice(4, 7), [0, -1, 0]);
    });

    it('where two segments meet: the tangent of the one before governs', async () => {
        const m = await matrixOf(file(lineThenArc, placedAt(240, 100)));
        close(m.slice(12, 15), [10, 105, 0]);
        close(m.slice(0, 3), [0, 1, 0]);
    });

    it('on a clothoid: its Fresnel integrals, against their power series', async () => {
        // A = 20 (the clothoid's constant), 30 m from where it is straight: the tangent has turned 30² / (2 · 20²).
        const a = 20, s = 30, c = 2 * a * a;
        let x = 0, y = 0, fact = 1;
        for (let n = 0; n < 40; n++) {
            // fact is (2n)! here, then (2n + 1)!.
            x += ((-1) ** n * s ** (4 * n + 1)) / ((4 * n + 1) * fact * c ** (2 * n));
            fact *= 2 * n + 1;
            y += ((-1) ** n * s ** (4 * n + 3)) / ((4 * n + 3) * fact * c ** (2 * n + 1));
            fact *= 2 * n + 2;
        }
        const curve = `#210=IFCCLOTHOID(#211,20.);
#211=IFCAXIS2PLACEMENT2D(#200,$);
${segment(220, '0.,0.', '1.,0.', 0, 40, 210)}
#240=IFCCOMPOSITECURVE((#220),.F.);`;
        const m = await matrixOf(file(curve, placedAt(240, s)));
        close(m.slice(12, 15), [x, y, 0]);
        const turn = (s * s) / c;
        close(m.slice(0, 3), [Math.cos(turn), Math.sin(turn), 0]);
    });

    it('on a gradient curve: its height, its tangent tilted with the grade, up square to it', async () => {
        // Level at 10 m for 400 m, then rising 3 in 100 to 700 m.
        const g = 0.03, n = Math.sqrt(1 + g * g);
        const curve = `${segment(220, '0.,0.', '1.,0.', 0, 1000, 203)}
#240=IFCCOMPOSITECURVE((#220),.F.);
${segment(250, '0.,10.', '1.,0.', 0, 400, 203)}
${segment(260, '400.,10.', `1.,${g}`, 0, 300 * n, 203)}
#270=IFCGRADIENTCURVE((#250,#260),.F.,#240,$);`;
        const m = await matrixOf(file(curve, placedAt(270, 500, '0.,1.,0.')));
        close(m.slice(12, 15), [500 - g / n, 0, 13 + 1 / n]);
        close(m.slice(0, 3), [1 / n, 0, g / n]);
        close(m.slice(8, 11), [-g / n, 0, 1 / n]);
    });

    it('with an Axis and a RefDirection: turned in the curve\'s own frame', async () => {
        const curve = `${segment(220, '0.,0.', '1.,0.', 0, 100, 203)}
#240=IFCCOMPOSITECURVE((#220),.F.);
#250=IFCDIRECTION((0.,1.,0.));`;
        const m = await matrixOf(file(curve, placedAt(240, 10, '0.,0.,0.', `${ref(40)},${ref(250)}`)));
        close(m.slice(12, 15), [10, 0, 0]);
        close(m.slice(0, 3), [0, 1, 0]);
        close(m.slice(4, 7), [-1, 0, 0]);
    });

    it('refuses by name what it does not read', async () => {
        const straight = `${segment(220, '0.,0.', '1.,0.', 0, 100, 203)}
#240=IFCCOMPOSITECURVE((#220),.F.);`;
        expect(await refusalOf(file(straight, placedAt(240, 1).replace('IFCLENGTHMEASURE(1.0000000000000000)', 'IFCPARAMETERVALUE(0.5)')))).toMatch(/parameter value/);
        expect(await refusalOf(file(straight, placedAt(240, 1).replace('IFCLINEARPLACEMENT($,#301,$)', 'IFCLINEARPLACEMENT($,$,$,#301,$)')))).toMatch(/pre-release/);
        expect(await refusalOf(file(straight, placedAt(240, 200)))).toMatch(/past the end/);
        const cant = `${straight}
#250=IFCSEGMENTEDREFERENCECURVE((#220),.F.,#240,$);`;
        expect(await refusalOf(file(cant, placedAt(250, 1)))).toMatch(/not over a gradient curve/);
    });

    it('segments measured by parameter value: a clothoid by its arc length, a circle by its angle', async () => {
        // The clothoid of A = 20 from its straight end for 30 m, then a circle of radius 20 on from it by a parameter of π/4.
        const byLength = `#210=IFCCLOTHOID(#211,20.);
#211=IFCAXIS2PLACEMENT2D(#200,$);
${segment(220, '0.,0.', '1.,0.', 0, 30, 210)}
#240=IFCCOMPOSITECURVE((#220),.F.);`;
        const byParameter = byLength.replace(/IFCLENGTHMEASURE\(30\.0+\)/, 'IFCPARAMETERVALUE(30.)');
        expect(byParameter).not.toEqual(byLength);
        close(await matrixOf(file(byParameter, placedAt(240, 25))), await matrixOf(file(byLength, placedAt(240, 25))));
        const arc = `#210=IFCCIRCLE(#211,20.);
#211=IFCAXIS2PLACEMENT2D(#200,$);
#220=IFCCURVESEGMENT(.CONTINUOUS.,#221,IFCPARAMETERVALUE(0.),IFCPARAMETERVALUE(${(Math.PI / 4).toPrecision(17)}),#210);
#221=IFCAXIS2PLACEMENT2D(#200,$);
#240=IFCCOMPOSITECURVE((#220),.F.);`;
        // The circle's start (20, 0) is put on the origin heading east: its end is 20·π/4 along, turned π/4.
        const m = await matrixOf(file(arc, placedAt(240, 5 * Math.PI)));
        close(m.slice(12, 15), [20 * Math.sin(Math.PI / 4), 20 - 20 * Math.cos(Math.PI / 4), 0]);
        close(m.slice(0, 3), [Math.cos(Math.PI / 4), Math.sin(Math.PI / 4), 0]);
    });

    it('a clothoid whose start is left out starts where its curvature meets the segment before', async () => {
        // An arc of radius 50 for 30 m, then a clothoid of constant 20 (curvature s / 400) on the same curvature: it starts at s = 8.
        const t = 30 / 50, end = `${50 * Math.sin(t)},${50 * (1 - Math.cos(t))}`, dir = `${Math.cos(t)},${Math.sin(t)}`;
        const curve = (start: string) => `#210=IFCCIRCLE(#211,50.);
#211=IFCAXIS2PLACEMENT2D(#200,$);
#212=IFCCLOTHOID(#211,20.);
${segment(220, '0.,0.', '1.,0.', 0, 30, 210).replace('.CONTINUOUS.', '.CONTSAMEGRADIENTSAMECURVATURE.')}
${segment(230, end, dir, 8, 20, 212).replace('IFCLENGTHMEASURE(8.0000000000000000)', start)}
#240=IFCCOMPOSITECURVE((#220,#230),.F.);`;
        const inferred = file(curve('$'), placedAt(240, 45));
        close(await matrixOf(inferred), await matrixOf(file(curve('IFCLENGTHMEASURE(8.)'), placedAt(240, 45))));
        const read = await readIfcBodies(inferred);
        if (!read.ok) throw new Error(read.error.message);
        expect(read.stats.inferredSegmentStarts).toBe(1);
        expect(read.ledger.some((l) => l.subject === 'alignment segment starts inferred')).toBe(true);
        // Only where the segment before declares the same curvature on.
        expect(await refusalOf(file(curve('$').replace('.CONTSAMEGRADIENTSAMECURVATURE.', '.CONTINUOUS.'), placedAt(240, 45)))).toMatch(/without a start/);
    });

    it('a third-order polynomial spiral with only its linear term is the clothoid of that constant', async () => {
        const clothoid = `#210=IFCCLOTHOID(#211,20.);
#211=IFCAXIS2PLACEMENT2D(#200,$);
${segment(220, '0.,0.', '1.,0.', 0, 40, 210)}
#240=IFCCOMPOSITECURVE((#220),.F.);`;
        const spiral = clothoid.replace('IFCCLOTHOID(#211,20.)', 'IFCTHIRDORDERPOLYNOMIALSPIRAL(#211,$,$,20.,$)');
        close(await matrixOf(file(spiral, placedAt(240, 33))), await matrixOf(file(clothoid, placedAt(240, 33))));
    });

    it('on a segmented reference curve: raised by its elevation, rolled by its cross slope', async () => {
        // Level ground at 0; the cant holds the axis 0.05 up and rolls the frame 0.02 rad, the left side up, all the way.
        const r = 0.02;
        const curve = `${segment(220, '0.,0.', '1.,0.', 0, 100, 203)}
#240=IFCCOMPOSITECURVE((#220),.F.);
${segment(250, '0.,0.', '1.,0.', 0, 100, 203)}
#270=IFCGRADIENTCURVE((#250),.F.,#240,$);
#280=IFCCURVESEGMENT(.CONTINUOUS.,#281,IFCLENGTHMEASURE(0.),IFCLENGTHMEASURE(100.),#203);
#281=IFCAXIS2PLACEMENT3D(#282,#283,#284);
#282=IFCCARTESIANPOINT((0.,0.05,0.));
#283=IFCDIRECTION((0.,${-Math.sin(r)},${Math.cos(r)}));
#284=IFCDIRECTION((1.,0.,0.));
#285=IFCAXIS2PLACEMENT3D(#286,#283,#284);
#286=IFCCARTESIANPOINT((100.,0.05,0.));
#290=IFCSEGMENTEDREFERENCECURVE((#280),.F.,#270,#285);`;
        const m = await matrixOf(file(curve, placedAt(290, 40)));
        close(m.slice(12, 15), [40, 0, 0.05]);
        close(m.slice(0, 3), [1, 0, 0]);
        close(m.slice(4, 7), [0, Math.cos(r), Math.sin(r)]);
        close(m.slice(8, 11), [0, -Math.sin(r), Math.cos(r)]);
    });
});
