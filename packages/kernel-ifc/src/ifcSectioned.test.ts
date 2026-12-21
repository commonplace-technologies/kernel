import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/**
 * Sectioned solids and surfaces (`IfcSectionedSolidHorizontal`,
 * `IfcSectionedSurface`): sections at distances along a directrix,
 * interpolated linearly between them. Straight directrices give closed
 * forms exactly (a prism, a wedge of linearly changing width); along an
 * arc the volume is the area times the length its centroid travels (the
 * theorem of Pappus), within the fit of the rails.
 */
function file(items: string, body: string): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-12T00:00:00',(''),(''),'','','');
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
#50=IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'Deck',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedSweptSolid',(#99));
#61=IFCAXIS2PLACEMENT2D(#62,$);
#62=IFCCARTESIANPOINT((0.,0.));
#63=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,2.,1.);
#64=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,4.,1.);
#65=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,0.2,0.1);
#70=IFCPOLYLINE((#12,#71));
#71=IFCCARTESIANPOINT((10.,0.,0.));
#72=IFCCARTESIANPOINTLIST3D(((2.,0.,0.),(${Math.SQRT2},${Math.SQRT2},0.),(0.,2.,0.)));
#73=IFCINDEXEDPOLYCURVE(#72,(IFCARCINDEX((1,2,3))),$);
${items}
#99=${body};
ENDSEC;
END-ISO-10303-21;
`);
}

/** A section placement at `d` along curve `#c`, offset `lat`/`vert`. */
const at = (id: number, c: number, d: number, lat = '$', vert = '$') =>
    `#${id}=IFCAXIS2PLACEMENTLINEAR(#${id + 1},$,$);\n #${id + 1}=IFCPOINTBYDISTANCEEXPRESSION(IFCLENGTHMEASURE(${d.toFixed(12)}),${lat},${vert},$,#${c});`;

async function body(bytes: Uint8Array, closed: boolean) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.sectioned).toBe(1);
    const [el] = read.elements;
    expect(el.refused).toEqual([]);
    const [b] = el.bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: closed })).toEqual([]);
    return computeMassProperties(meshOf(b.model));
}

async function refusal(bytes: Uint8Array): Promise<string[]> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    return Object.keys(read.stats.refused);
}

const near = (got: number, want: number, rel = 1e-9) => expect(Math.abs(got / want - 1)).toBeLessThan(rel);

describe('readIfcBodies: sectioned solids and surfaces', () => {
    it('one section at both ends of a straight line: a prism', async () => {
        const items = `${at(80, 70, 0)}\n${at(82, 70, 10)}`;
        near((await body(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63,#63),(#80,#82))'), true)).volume!, 2 * 1 * 10);
    });

    it('a section widening from 2 to 4: a wedge, the mean area times the length', async () => {
        const items = `${at(80, 70, 0)}\n${at(82, 70, 10)}`;
        near((await body(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63,#64),(#80,#82))'), true)).volume!, 3 * 1 * 10);
    });

    it('sections given out of order are taken in order along the directrix', async () => {
        const items = `${at(80, 70, 10)}\n${at(82, 70, 0)}\n${at(84, 70, 4)}`;
        near((await body(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63,#63,#63),(#80,#82,#84))'), true)).volume!, 2 * 1 * 10);
    });

    it('a lateral and vertical offset moves the section, not its size', async () => {
        const items = `${at(80, 70, 0, 'IFCLENGTHMEASURE(3.)', 'IFCLENGTHMEASURE(1.)')}\n${at(82, 70, 10, 'IFCLENGTHMEASURE(3.)', 'IFCLENGTHMEASURE(1.)')}`;
        const m = await body(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63,#63),(#80,#82))'), true);
        near(m.volume!, 20);
        // Left of a directrix along +x is +y: the section's center at y = 3, z = 1.
        expect(m.centroid![1]).toBeCloseTo(3, 9);
        expect(m.centroid![2]).toBeCloseTo(1, 9);
    });

    it('along an arc: the area times the length of the arc its centroid follows', async () => {
        const quarter = (Math.PI / 2) * 2;
        const items = `${at(80, 73, 0)}\n${at(82, 73, quarter)}`;
        near((await body(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#73,(#65,#65),(#80,#82))'), true)).volume!, 0.2 * 0.1 * quarter, 1e-6);
    });

    it('a surface of an open cross profile: its area the profile\'s length times the directrix\'s', async () => {
        // Two widths of 2 m: one level, one falling 3:4 (its length 2 as given, not level).
        const items = `${at(80, 70, 0)}\n${at(82, 70, 10)}\n #90=IFCOPENCROSSPROFILEDEF(.CURVE.,$,.F.,(2.,2.),(0.,-0.643501108793284),$,$);`;
        near((await body(file(items, 'IFCSECTIONEDSURFACE(#70,(#80,#82),(#90,#90))'), false)).area, 4 * 10);
    });

    it('a surface of horizontal widths: a slope rises by the width times its tangent', async () => {
        const items = `${at(80, 70, 0)}\n${at(82, 70, 10)}\n #90=IFCOPENCROSSPROFILEDEF(.CURVE.,$,.T.,(3.),(0.927295218001612),$,$);`;
        // 3 across at a slope of 4:3 rises 4: the piece is 5 long.
        near((await body(file(items, 'IFCSECTIONEDSURFACE(#70,(#80,#82),(#90,#90))'), false)).area, 5 * 10);
    });

    it('a surface of an arbitrary open profile', async () => {
        const items = `${at(80, 70, 0)}\n${at(82, 70, 10)}\n #90=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#91);\n #91=IFCPOLYLINE((#92,#93,#94));\n #92=IFCCARTESIANPOINT((0.,0.));\n #93=IFCCARTESIANPOINT((3.,4.));\n #94=IFCCARTESIANPOINT((6.,4.));`;
        near((await body(file(items, 'IFCSECTIONEDSURFACE(#70,(#80,#82),(#90,#90))'), false)).area, 8 * 10);
    });

    it('refuses one section, and sections that do not match point for point', async () => {
        expect(await refusal(file(at(80, 70, 0), 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63),(#80))'))).toEqual(['IfcSectionedSolidHorizontal: fewer than two sections']);
        const items = `${at(80, 70, 0)}\n${at(82, 70, 10)}\n #66=IFCCIRCLEPROFILEDEF(.AREA.,$,#61,1.);`;
        expect((await refusal(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63,#66),(#80,#82))')))[0]).toMatch(/curved section edge|point for point/);
    });

    it('refuses a section past the end of its directrix', async () => {
        const items = `${at(80, 70, 0)}\n${at(82, 70, 12)}`;
        expect(await refusal(file(items, 'IFCSECTIONEDSOLIDHORIZONTAL(#70,(#63,#63),(#80,#82))'))).toEqual(['IfcSectionedSolidHorizontal: a section past the end of its directrix']);
    });
});
