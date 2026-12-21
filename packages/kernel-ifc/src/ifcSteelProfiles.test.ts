import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/**
 * The parameterized sections (I, L, T, U, C, Z, trapezium), each with
 * its root fillets and toe roundings, extruded 1 m from a turned and
 * shifted position: the volume must equal the section's area in closed
 * form, the roundings being exact arcs. The same sections were checked
 * against IfcOpenShell offline, which agrees to its chord tolerance, and
 * places each section's box the same.
 */
function extruded(profile: string): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-09T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#40=IFCDIRECTION((0.,0.,1.));
#50=IFCBEAM('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#71));
#60=IFCCARTESIANPOINT((15.,-7.));
#61=IFCDIRECTION((0.6,0.8));
#62=IFCAXIS2PLACEMENT2D(#60,#61);
#63=IFCPOLYLINE((#64,#65,#72));
#64=IFCCARTESIANPOINT((0.,0.));
#65=IFCCARTESIANPOINT((1000.,0.));
#72=IFCCARTESIANPOINT((1000.,1000.));
#66=IFCCOMPOSITECURVE((#67,#68),.F.);
#67=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#73);
#68=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#74);
#73=IFCPOLYLINE((#64,#65));
#74=IFCTRIMMEDCURVE(#75,(IFCPARAMETERVALUE(${(1.5 * Math.PI).toPrecision(17)})),(IFCPARAMETERVALUE(${(2 * Math.PI).toPrecision(17)})),.T.,.PARAMETER.);
#75=IFCCIRCLE(#76,500.);
#76=IFCAXIS2PLACEMENT2D(#77,$);
#77=IFCCARTESIANPOINT((1000.,500.));
#78=IFCPOLYLINE((#64,#65,#72,#79,#64));
#79=IFCCARTESIANPOINT((0.,1000.));
#70=${profile};
#71=IFCEXTRUDEDAREASOLID(#70,$,#40,1000.);
ENDSEC;
END-ISO-10303-21;
`);
}

/** What a quarter-circle rounding of radius `r` takes from a square corner (or adds in a concave one), in mm². */
const k = (r: number) => r * r * (1 - Math.PI / 4);

const cases: [string, string, number][] = [
    ['I, plain', 'IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,16.,$,$,$)', 2 * 200 * 16 + 368 * 10],
    ['I, root fillets', 'IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,16.,21.,$,$)', 2 * 200 * 16 + 368 * 10 + 4 * k(21)],
    ['I, root fillets and flange toes', 'IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,16.,21.,4.,$)', 2 * 200 * 16 + 368 * 10 + 4 * k(21) - 4 * k(4)],
    ['asymmetric I, plain', 'IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,#62,300.,500.,12.,20.,$,200.,15.,$,$,$,$,$)', 300 * 20 + 200 * 15 + 465 * 12],
    ['asymmetric I, root fillets and toes', 'IFCASYMMETRICISHAPEPROFILEDEF(.AREA.,$,#62,300.,500.,12.,20.,18.,200.,15.,10.,5.,$,3.,$)', 300 * 20 + 200 * 15 + 465 * 12 + 2 * k(18) + 2 * k(10) - 2 * k(5) - 2 * k(3)],
    // A center line of 2000 mm in two legs at a right angle, 100 thick, its corner mitered: exactly its length times its thickness.
    ['center line, two legs mitered', 'IFCCENTERLINEPROFILEDEF(.AREA.,$,#63,100.)', 2000 * 100],
    // A straight leg and a quarter arc of radius 500 tangent to it: (1000 + 250π) mm of center line, 100 thick.
    ['center line, a leg and an arc', 'IFCCENTERLINEPROFILEDEF(.AREA.,$,#66,100.)', (1000 + 250 * Math.PI) * 100],
    // A closed square center line of side 1000, 100 thick: a ring, 1100² less 900² (its length times its thickness).
    ['center line, closed: a ring', 'IFCCENTERLINEPROFILEDEF(.AREA.,$,#78,100.)', 1100 * 1100 - 900 * 900],
    ['L, unequal legs', 'IFCLSHAPEPROFILEDEF(.AREA.,$,#62,150.,100.,12.,13.,6.5,$)', 150 * 12 + 88 * 12 + k(13) - 2 * k(6.5)],
    ['L, equal legs (width not given)', 'IFCLSHAPEPROFILEDEF(.AREA.,$,#62,100.,$,10.,12.,$,$)', 100 * 10 + 90 * 10 + k(12)],
    ['T', 'IFCTSHAPEPROFILEDEF(.AREA.,$,#62,120.,120.,13.,13.,10.,5.,5.,$,$)', 120 * 13 + 107 * 13 + 2 * k(10) - 2 * k(5) - 2 * k(5)],
    ['U', 'IFCUSHAPEPROFILEDEF(.AREA.,$,#62,200.,80.,8.5,13.5,13.,6.5,$)', 2 * 80 * 13.5 + 173 * 8.5 + 2 * k(13) - 2 * k(6.5)],
    ['C, lipped and rounded', 'IFCCSHAPEPROFILEDEF(.AREA.,$,#62,200.,75.,2.,20.,3.)', 2 * 75 * 2 + 196 * 2 + 2 * 18 * 2 - 4 * (k(5) - k(3))],
    ['C, sharp', 'IFCCSHAPEPROFILEDEF(.AREA.,$,#62,200.,75.,2.,20.,$)', 2 * 75 * 2 + 196 * 2 + 2 * 18 * 2],
    ['Z', 'IFCZSHAPEPROFILEDEF(.AREA.,$,#62,200.,80.,8.,12.,10.,5.)', 2 * 84 * 12 + 176 * 8 + 2 * k(10) - 2 * k(5)],
    // A sloped flange, thickness 13.5 on the y axis (40 from the web's back), thickening toward the web by tan 0.08 a mm.
    ['U, sloped flanges', 'IFCUSHAPEPROFILEDEF(.AREA.,$,#62,200.,80.,8.5,13.5,$,$,0.08)', 200 * 8.5 + 2 * (13.5 * 71.5 - Math.tan(0.08) * (40 * 40 - 31.5 * 31.5) / 2)],
    ['trapezium', 'IFCTRAPEZIUMPROFILEDEF(.AREA.,$,#62,300.,120.,200.,40.)', (300 + 120) / 2 * 200],
];

describe('readIfcBodies: parameterized steel sections, exact', () => {
    for (const [name, profile, areaMm2] of cases) {
        it(name, async () => {
            const read = await readIfcBodies(extruded(profile));
            if (!read.ok) throw new Error(read.error.message);
            expect(read.stats.refused).toEqual({});
            const [e] = read.elements;
            const [b] = e.bodies;
            expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
            const volume = computeMassProperties(meshOf(b.model)).volume!;
            expect(Math.abs(volume - areaMm2 * 1e-6) / (areaMm2 * 1e-6)).toBeLessThan(1e-9);
        });
    }

    // Sloped I, L and T sections as IfcOpenShell reads them (the standard does not say where the thickness is measured).
    const t = Math.tan(0.1);
    const sloped: [string, string, number][] = [
        // I: FlangeThickness at the tips, thickening toward the web; the inner faces meet the web 95 in from the tips.
        ['I, sloped flanges', 'IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,20.,$,$,0.1)',
            2 * 200 * 20 + 4 * (95 * 95 * t) / 2 + 2 * 10 * 95 * t + 10 * (400 - 2 * (20 + 95 * t))],
        // L: Thickness on the profile's axes; the area as IfcOpenShell measured it (4,737.855 mm²).
        ['L, sloped legs', 'IFCLSHAPEPROFILEDEF(.AREA.,$,#62,200.,150.,15.,$,$,0.1)', 4737.855353327719],
        // T: the flange FlangeThickness halfway out along each side, thickening toward the web.
        ['T, sloped flange', 'IFCTSHAPEPROFILEDEF(.AREA.,$,#62,300.,200.,12.,20.,$,$,$,$,0.1)',
            4 * 6 * 150 + 2 * (20 * 94 + t * (50 * 94 - (100 * 100 - 6 * 6) / 2))],
    ];
    for (const [name, profile, areaMm2] of sloped) {
        it(name, async () => {
            const read = await readIfcBodies(extruded(profile));
            if (!read.ok) throw new Error(read.error.message);
            expect(read.stats.refused).toEqual({});
            const [b] = read.elements[0].bodies;
            expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
            expect(Math.abs(computeMassProperties(meshOf(b.model)).volume! - areaMm2 * 1e-6) / (areaMm2 * 1e-6)).toBeLessThan(1e-9);
        });
    }

    it('a T section with a sloped web too: the web WebThickness thick at mid-depth, thickening toward the flange', async () => {
        const read = await readIfcBodies(extruded('IFCTSHAPEPROFILEDEF(.AREA.,$,#62,300.,200.,12.,20.,$,$,$,0.02,0.1)'));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.stats.refused).toEqual({});
        const [b] = read.elements[0].bodies;
        expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    });

    it('a U section with sloped flanges and its roundings: closed, and between the sharp section and the sharp one less its toes', async () => {
        const read = await readIfcBodies(extruded('IFCUSHAPEPROFILEDEF(.AREA.,$,#62,200.,80.,8.5,13.5,13.,6.5,0.08)'));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.stats.refused).toEqual({});
        const [b] = read.elements[0].bodies;
        expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
        const sharp = (200 * 8.5 + 2 * (13.5 * 71.5 - Math.tan(0.08) * (40 * 40 - 31.5 * 31.5) / 2)) * 1e-6;
        const v = computeMassProperties(meshOf(b.model)).volume!;
        expect(v).toBeGreaterThan(sharp - 2 * k(6.5) * 1e-6);
        expect(v).toBeLessThan(sharp + 2 * k(13) * 1e-6);
    });

    it('refuses roundings larger than the side between them', async () => {
        const read = await readIfcBodies(extruded('IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,16.,100.,$,$)'));
        if (!read.ok) throw new Error(read.error.message);
        expect(Object.keys(read.stats.refused)).toEqual(['IfcIShapeProfileDef: roundings larger than the side between them']);
    });
});
