import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** A line break between entities in the files written below. */
const NL = '\n';

/**
 * Areas swept along a directrix (`IfcFixedReferenceSweptAreaSolid`,
 * `IfcSurfaceCurveSweptAreaSolid`), carried by the kernel's path sweep
 * without rolling. The volume must be the area times the length its
 * centroid travels (the theorem of Pappus, piece by piece).
 */
function file(items: string, body: string): Uint8Array {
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
#13=IFCDIRECTION((0.,0.,1.));
#14=IFCDIRECTION((1.,0.,0.));
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCMEMBER('1hOSvn6df7F8_7GcBWlRGQ',$,'Rail',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedSweptSolid',(#99));
#60=IFCCARTESIANPOINT((0.,0.3));
#61=IFCAXIS2PLACEMENT2D(#60,$);
#62=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,0.2,0.1);
${items}
#99=${body};
ENDSEC;
END-ISO-10303-21;
`);
}

async function volumeOf(bytes: Uint8Array): Promise<number> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.areaSweeps).toBe(1);
    const [el] = read.elements;
    expect(el.refused).toEqual([]);
    const [b] = el.bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(meshOf(b.model)).volume!;
}

const area = 0.2 * 0.1;
const near = (got: number, want: number, rel = 1e-9) => expect(Math.abs(got / want - 1)).toBeLessThan(rel);

/** A quarter of the circle of radius 2 about z, from (2, 0, 0) counter-clockwise. */
const quarter = `#80=IFCCARTESIANPOINTLIST3D(((2.,0.,0.),(${Math.SQRT2},${Math.SQRT2},0.),(0.,2.,0.)));
#81=IFCINDEXEDPOLYCURVE(#80,(IFCARCINDEX((1,2,3))),$);`;

describe('readIfcBodies: areas swept along a directrix', () => {
    it('along a straight line: an extrusion', async () => {
        const items = `#80=IFCPOLYLINE((#12,#82));${NL}#82=IFCCARTESIANPOINT((0.,0.,3.));`;
        near(await volumeOf(file(items, 'IFCFIXEDREFERENCESWEPTAREASOLID(#62,$,#80,$,$,#14)')), area * 3);
    });

    it('along an arc, the fixed reference its axis: the profile y runs outward', async () => {
        // At the start the tangent is +y and x is +z, so the profile's y (z × x) is +x: its centroid at radius 2.3.
        near(await volumeOf(file(quarter, 'IFCFIXEDREFERENCESWEPTAREASOLID(#62,$,#81,$,$,#13)')), area * (Math.PI / 2) * 2.3);
    });

    it('a directrix-derived reference along an arc: as a fixed one, the directrix carrying no tangent plane', async () => {
        near(await volumeOf(file(quarter, 'IFCDIRECTRIXDERIVEDREFERENCESWEPTAREASOLID(#62,$,#81,$,$,#13)')), area * (Math.PI / 2) * 2.3);
    });

    it('around a whole circle: swept as two halves joined', async () => {
        const items = `#80=IFCAXIS2PLACEMENT3D(#12,$,$);${NL}#81=IFCCIRCLE(#80,2.);`;
        near(await volumeOf(file(items, 'IFCFIXEDREFERENCESWEPTAREASOLID(#62,$,#81,$,$,#13)')), area * 2 * Math.PI * 2.3);
    });

    it('a surface curve on a plane, with a corner: mitered by the path sweep', async () => {
        // An L in the xy plane, legs 2 and 3; the profile's x is the plane's normal and its y in the plane, so the
        // centroid runs 0.3 inside or outside the corner: the two legs trade what the miter gives and takes.
        const items = `#80=IFCPOLYLINE((#12,#82,#83));${NL}#82=IFCCARTESIANPOINT((2.,0.,0.));${NL}#83=IFCCARTESIANPOINT((2.,3.,0.));${NL}#84=IFCPLANE(#11);`;
        const v = await volumeOf(file(items, 'IFCSURFACECURVESWEPTAREASOLID(#62,$,#80,$,$,#84)'));
        // y = z × x = T × n: along +x with n = +z it is −y, so the centroid is 0.3 outside the corner (on the −y side).
        near(v, area * (2 + 0.3 + 3 + 0.3));
    });

    it('a hollow profile along an arc: the hole swept too and cut out', async () => {
        // A 0.2 × 0.1 rectangle with walls 0.02 thick, its centroid at radius 2.3.
        const hollow = quarter.replace('#81=', '#63=IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,#61,0.2,0.1,0.02,$,$);' + NL + '#81=');
        const ring = 0.2 * 0.1 - 0.16 * 0.06;
        near(await volumeOf(file(hollow, 'IFCFIXEDREFERENCESWEPTAREASOLID(#63,$,#81,$,$,#13)')), ring * (Math.PI / 2) * 2.3);
    });

    it('in a file in millimeters: built in meters', async () => {
        const mm = new TextDecoder().decode(file(quarter.replace(/2\.,0\.,0\./, '2000.,0.,0.').replace(`${Math.SQRT2},${Math.SQRT2}`, `${1000 * Math.SQRT2},${1000 * Math.SQRT2}`).replace('(0.,2.,0.)', '(0.,2000.,0.)'), 'IFCFIXEDREFERENCESWEPTAREASOLID(#62,$,#81,$,$,#13)'))
            .replace('$,.METRE.', '.MILLI.,.METRE.').replace('((0.,0.3))', '((0.,300.))').replace('0.2,0.1);', '200.,100.);');
        for (const has of ['.MILLI.', '(2000.,0.,0.)', '(0.,2000.,0.)', '((0.,300.))', '200.,100.);']) expect(mm).toContain(has);
        near(await volumeOf(new TextEncoder().encode(mm)), area * (Math.PI / 2) * 2.3);
    });

    it('refuses a fixed reference the directrix turns against, by name', async () => {
        const items = `#80=IFCPOLYLINE((#12,#82,#83));${NL}#82=IFCCARTESIANPOINT((0.,2.,0.));${NL}#83=IFCCARTESIANPOINT((2.,2.,0.));`;
        const read = await readIfcBodies(file(items, 'IFCFIXEDREFERENCESWEPTAREASOLID(#62,$,#80,$,$,#14)'));
        if (!read.ok) throw new Error(read.error.message);
        expect(Object.keys(read.stats.refused)).toEqual(['IfcFixedReferenceSweptAreaSolid: a profile that would roll against the directrix']);
    });
});
