import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/**
 * Profiles bounded by curves that are not circles (ellipses, B-splines,
 * Bézier curves) and arcs under an uneven scale, extruded 1 m: each is
 * read as rational Bézier spans, its sides as ruled NURBS faces, so the
 * volume must equal the area in closed form (an ellipse's πab, a
 * rational B-spline circle's πr²) to the kernel's measure of curved
 * faces.
 */
function extruded(profile: string, extra = '', direction = '0.,0.,1.', operator?: string): Uint8Array {
    const body = operator
        ? `#52=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#75));\n #72=IFCREPRESENTATIONMAP(#11,#73);\n #73=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#71));\n #74=${operator};\n #75=IFCMAPPEDITEM(#72,#74);`
        : "#52=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#71));";
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-10T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21,#22));
#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#22=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#30=IFCLOCALPLACEMENT($,#11);
#40=IFCDIRECTION((${direction}));
#50=IFCBEAM('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
${body}
#60=IFCCARTESIANPOINT((15.,-7.));
#61=IFCDIRECTION((0.6,0.8));
#62=IFCAXIS2PLACEMENT2D(#60,#61);
#70=${profile};
#71=IFCEXTRUDEDAREASOLID(#70,$,#40,1000.);
${extra}
ENDSEC;
END-ISO-10303-21;`);
}

async function volumeOf(profile: string, extra = '', direction?: string, operator?: string): Promise<number> {
    const read = await readIfcBodies(extruded(profile, extra, direction, operator));
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    const [b] = read.elements[0].bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(meshOf(b.model)).volume!;
}

const near = (got: number, want: number, rel = 1e-10) => expect(Math.abs(got - want) / want).toBeLessThan(rel);
const h = Math.SQRT1_2;

describe('IFC profiles curved other than as circles', () => {
    it('an ellipse profile', async () => {
        near(await volumeOf('IFCELLIPSEPROFILEDEF(.AREA.,$,#62,300.,100.)'), Math.PI * 0.3 * 0.1);
    });

    it('a closed curve that is an ellipse', async () => {
        near(await volumeOf('IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#80)', '#80=IFCELLIPSE(#62,250.,120.);'), Math.PI * 0.25 * 0.12);
    });

    it('a rational B-spline circle (nine controls, degree 2)', async () => {
        const r = 200;
        const pts = [[r, 0], [r, r], [0, r], [-r, r], [-r, 0], [-r, -r], [0, -r], [r, -r], [r, 0]];
        const lines = pts.map((p, i) => `#${90 + i}=IFCCARTESIANPOINT((${p[0]}.,${p[1]}.));`).join('\n');
        const refs = pts.map((_, i) => `#${90 + i}`).join(',');
        const curve = `#80=IFCRATIONALBSPLINECURVEWITHKNOTS(2,(${refs}),.CIRCULAR_ARC.,.T.,.F.,(3,2,2,2,3),(0.,0.25,0.5,0.75,1.),.UNSPECIFIED.,(1.,${h},1.,${h},1.,${h},1.,${h},1.));`;
        near(await volumeOf('IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#80)', `${curve}\n${lines}`), Math.PI * 0.2 * 0.2);
    });

    it('half an ellipse and its diameter, as a composite curve', async () => {
        const extra = `#80=IFCCOMPOSITECURVE((#81,#82),.F.);
#81=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#83);
#82=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#84);
#83=IFCTRIMMEDCURVE(#85,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(${Math.PI})),.T.,.PARAMETER.);
#84=IFCPOLYLINE((#86,#87));
#85=IFCELLIPSE(#88,400.,150.);
#86=IFCCARTESIANPOINT((-400.,0.));
#87=IFCCARTESIANPOINT((400.,0.));
#88=IFCAXIS2PLACEMENT2D(#12,$);`;
        near(await volumeOf('IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#80)', extra), Math.PI * 0.4 * 0.15 / 2);
    });

    it('a composite curve segment given its own parameter length: the same piece of curve', async () => {
        const extra = `#80=IFCCOMPOSITECURVE((#81,#82),.F.);
#81=IFCREPARAMETRISEDCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#83,7.5);
#82=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#84);
#83=IFCTRIMMEDCURVE(#85,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(${Math.PI})),.T.,.PARAMETER.);
#84=IFCPOLYLINE((#86,#87));
#85=IFCELLIPSE(#88,400.,150.);
#86=IFCCARTESIANPOINT((-400.,0.));
#87=IFCCARTESIANPOINT((400.,0.));
#88=IFCAXIS2PLACEMENT2D(#12,$);`;
        near(await volumeOf('IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#80)', extra), Math.PI * 0.4 * 0.15 / 2);
    });

    it('a circle under an uneven profile operator is an ellipse', async () => {
        const extra = `#80=IFCCIRCLEPROFILEDEF(.AREA.,$,$,100.);
#81=IFCCARTESIANTRANSFORMATIONOPERATOR2DNONUNIFORM($,$,#12,3.,0.5);`;
        near(await volumeOf('IFCDERIVEDPROFILEDEF(.AREA.,$,#80,#81,$)', extra), Math.PI * 0.3 * 0.05);
    });

    it('an ellipse extruded downward, and obliquely', async () => {
        near(await volumeOf('IFCELLIPSEPROFILEDEF(.AREA.,$,#62,300.,100.)', '', '0.,0.,-1.'), Math.PI * 0.3 * 0.1);
        near(await volumeOf('IFCELLIPSEPROFILEDEF(.AREA.,$,#62,300.,100.)', '', '0.6,0.,0.8'), Math.PI * 0.3 * 0.1 * 0.8);
    });

    it('a rectangle with an elliptic hole', async () => {
        const extra = `#80=IFCPOLYLINE((#81,#82,#83,#84,#81));
#81=IFCCARTESIANPOINT((-500.,-300.));
#82=IFCCARTESIANPOINT((500.,-300.));
#83=IFCCARTESIANPOINT((500.,300.));
#84=IFCCARTESIANPOINT((-500.,300.));
#85=IFCELLIPSE(#62,200.,100.);`;
        near(await volumeOf('IFCARBITRARYPROFILEDEFWITHVOIDS(.AREA.,$,#80,(#85))', extra), 0.6 - Math.PI * 0.2 * 0.1);
    });

    it('a circle extruded under an uneven map is an elliptic cylinder', async () => {
        const uneven = 'IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#12,2.,$,0.5,1.5)';
        near(await volumeOf('IFCCIRCLEPROFILEDEF(.AREA.,$,#62,100.)', '', undefined, uneven), Math.PI * 0.01 * 2 * 0.5 * 1.5);
    });

    // Eight controls on a square, the first `degree` repeated at the end, uniform knots: a closed smooth curve.
    for (const degree of [3, 5]) {
        it(`a uniform (unclamped) B-spline of degree ${degree} closed on itself${degree > 3 ? ' (held with its trims)' : ''}`, async () => {
            const ring = [[300, 0], [300, 300], [0, 300], [-300, 300], [-300, 0], [-300, -300], [0, -300], [300, -300]];
            const pts = [...ring, ...ring.slice(0, degree)];
            const lines = pts.map((p, i) => `#${90 + i}=IFCCARTESIANPOINT((${p[0]}.,${p[1]}.));`).join('\n');
            const refs = pts.map((_, i) => `#${90 + i}`).join(',');
            const count = pts.length + degree + 1;
            const knots = [...Array(count).keys()].map((k) => `${k}.`).join(',');
            const curve = `#80=IFCBSPLINECURVEWITHKNOTS(${degree},(${refs}),.UNSPECIFIED.,.T.,.F.,(${Array(count).fill(1).join(',')}),(${knots}),.UNIFORM_KNOTS.);`;
            // The area by the shoelace formula over the curve evaluated densely here (de Boor's algorithm).
            const at = (t: number): number[] => {
                const i = Math.min(pts.length - 1, Math.floor(t));
                const d = pts.slice(i - degree, i + 1).map((p) => [...p]);
                for (let r = 1; r <= degree; r++) {
                    for (let j = degree; j >= r; j--) {
                        const a = (t - (j + i - degree)) / (j + 1 + i - r - (j + i - degree));
                        d[j] = [0, 1].map((e) => (1 - a) * d[j - 1][e] + a * d[j][e]);
                    }
                }
                return d[degree];
            };
            let area = 0;
            const n = 200000;
            for (let k = 0; k < n; k++) { const p = at(degree + (8 * k) / n), q = at(degree + (8 * (k + 1)) / n); area += (p[0] * q[1] - q[0] * p[1]) / 2; }
            near(await volumeOf('IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#80)', `${curve}\n${lines}`), Math.abs(area) * 1e-6, 1e-6);
        });
    }
});

/**
 * `IfcOffsetCurve2D`: a positive distance moves the curve to its left
 * (inward on an counterclockwise circle); a convex counterclockwise outline
 * moved outward by d gains its perimeter times d and a circle of radius d.
 */
describe('IFC offset curves as profile outlines', () => {
    const profile = '#70=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#80)'.slice(4);
    const circle = (d: number) => `#80=IFCOFFSETCURVE2D(#81,${d.toFixed(1)},.F.);\n #81=IFCCIRCLE(#62,1000.);`;
    it('moves a circle inward by a positive distance and outward by a negative one', async () => {
        near(await volumeOf(profile, circle(100)), Math.PI * 0.9 * 0.9);
        near(await volumeOf(profile, circle(-100)), Math.PI * 1.1 * 1.1);
    });
    it('moves a stadium of lines and tangent arcs outward exactly', async () => {
        const stadium = "#80=IFCOFFSETCURVE2D(#81,-100.,.F.);\n #81=IFCINDEXEDPOLYCURVE(#82,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5)),IFCARCINDEX((5,6,1))),.F.);\n #82=IFCCARTESIANPOINTLIST2D(((0.,-500.),(2000.,-500.),(2500.,0.),(2000.,500.),(0.,500.),(-500.,0.)));";
        const area = 2000 * 1000 + Math.PI * 500 * 500, perimeter = 4000 + Math.PI * 1000;
        near(await volumeOf(profile, stadium), (area + perimeter * 100 + Math.PI * 100 * 100) / 1e6);
    });
    it('refuses an offset of a curve with a corner', async () => {
        const square = "#80=IFCOFFSETCURVE2D(#81,100.,.F.);\n #81=IFCPOLYLINE((#82,#83,#84,#85,#82));\n #82=IFCCARTESIANPOINT((0.,0.));\n #83=IFCCARTESIANPOINT((1000.,0.));\n #84=IFCCARTESIANPOINT((1000.,1000.));\n #85=IFCCARTESIANPOINT((0.,1000.));";
        const read = await readIfcBodies(extruded(profile, square));
        if (!read.ok) throw new Error(read.error.message);
        expect(Object.keys(read.stats.refused).join()).toMatch(/IFCOFFSETCURVE2D|IfcOffsetCurve2D/);
    });
});
