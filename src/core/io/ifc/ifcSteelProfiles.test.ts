import { describe, expect, it } from 'vitest';
import '../../kernel';
import { computeMassProperties } from '../../half-edge/MassProperties';
import { validateMesh } from '../../half-edge/MeshValidator';
import { readIfcBodies } from './ifcBodies';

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
            if (!read.ok) throw new Error(read.message);
            expect(read.stats.refused).toEqual({});
            const [e] = read.elements;
            const [b] = e.bodies;
            expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
            const volume = computeMassProperties(b.mesh).volume!;
            expect(Math.abs(volume - areaMm2 * 1e-6) / (areaMm2 * 1e-6)).toBeLessThan(1e-9);
        });
    }

    it('refuses a sloped flange by name', async () => {
        const read = await readIfcBodies(extruded('IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,16.,21.,4.,0.14)'));
        if (!read.ok) throw new Error(read.message);
        expect(read.stats.refused).toEqual({ 'IfcIShapeProfileDef: a sloped flange (where its thickness is measured is not fixed by the standard)': 1 });
    });

    it('a U section with sloped flanges and its roundings: closed, and between the sharp section and the sharp one less its toes', async () => {
        const read = await readIfcBodies(extruded('IFCUSHAPEPROFILEDEF(.AREA.,$,#62,200.,80.,8.5,13.5,13.,6.5,0.08)'));
        if (!read.ok) throw new Error(read.message);
        expect(read.stats.refused).toEqual({});
        const [b] = read.elements[0].bodies;
        expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
        const sharp = (200 * 8.5 + 2 * (13.5 * 71.5 - Math.tan(0.08) * (40 * 40 - 31.5 * 31.5) / 2)) * 1e-6;
        const v = computeMassProperties(b.mesh).volume!;
        expect(v).toBeGreaterThan(sharp - 2 * k(6.5) * 1e-6);
        expect(v).toBeLessThan(sharp + 2 * k(13) * 1e-6);
    });

    it('refuses roundings larger than the side between them', async () => {
        const read = await readIfcBodies(extruded('IFCISHAPEPROFILEDEF(.AREA.,$,#62,200.,400.,10.,16.,100.,$,$)'));
        if (!read.ok) throw new Error(read.message);
        expect(Object.keys(read.stats.refused)).toEqual(['IfcIShapeProfileDef: roundings larger than the side between them']);
    });
});
