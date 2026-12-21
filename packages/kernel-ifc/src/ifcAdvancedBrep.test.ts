import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { apply } from './ifcModel';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** An entity reference, `#n`. */
const ref = (n: number): string => `#${n}`;

/**
 * Advanced B-reps (`IfcAdvancedBrep`) read by the STEP reader's B-rep
 * code: a cylinder of radius 1 and height 2 written as a STEP writer
 * writes one (two planar caps, a cylindrical side with a seam), its rims
 * as circles or as indexed polycurves of arcs, placed directly or mapped.
 * Its volume must be 2π times the map's scale cubed, its walls exact.
 */
const NL = '\n';

/** The rims: circles, or indexed polycurves of two half arcs each. */
const CIRCLES = [
    '#40=IFCCIRCLE(#11,1.);',
    '#41=IFCCIRCLE(#42,1.);',
].join(NL);
const POLYCURVES = [
    '#40=IFCINDEXEDPOLYCURVE(#44,(IFCARCINDEX((1,2,3)),IFCARCINDEX((3,4,1))),.F.);',
    '#41=IFCINDEXEDPOLYCURVE(#45,(IFCARCINDEX((1,2,3)),IFCARCINDEX((3,4,1))),.F.);',
    '#44=IFCCARTESIANPOINTLIST3D(((1.,0.,0.),(0.,1.,0.),(-1.,0.,0.),(0.,-1.,0.)));',
    '#45=IFCCARTESIANPOINTLIST3D(((1.,0.,2.),(0.,1.,2.),(-1.,0.,2.),(0.,-1.,2.)));',
].join(NL);

function cylinder(rims: string, operator?: string, seam = ref(66)): Uint8Array {
    const body = operator
        ? '#72=IFCREPRESENTATIONMAP(#11,#73);' + NL + "#73=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedBrep',(#99));" + NL
            + `#74=${operator};` + NL + '#75=IFCMAPPEDITEM(#72,#74);' + NL + "#52=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#75));"
        : "#52=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedBrep',(#99));";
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
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
${body}
${rims}
#60=IFCCARTESIANPOINT((1.,0.,0.));
#61=IFCCARTESIANPOINT((1.,0.,2.));
#62=IFCVERTEXPOINT(#60);
#63=IFCVERTEXPOINT(#61);
#64=IFCDIRECTION((0.,0.,1.));
#65=IFCVECTOR(#64,1.);
#66=IFCLINE(#60,#65);
#67=IFCEDGECURVE(#62,#62,#40,.T.);
#68=IFCEDGECURVE(#63,#63,#41,.T.);
#69=IFCEDGECURVE(#62,#63,${seam},.T.);
#81=IFCORIENTEDEDGE(*,*,#67,.F.);
#82=IFCEDGELOOP((#81));
#83=IFCFACEOUTERBOUND(#82,.T.);
#84=IFCPLANE(#11);
#85=IFCADVANCEDFACE((#83),#84,.F.);
#86=IFCORIENTEDEDGE(*,*,#68,.T.);
#87=IFCEDGELOOP((#86));
#88=IFCFACEOUTERBOUND(#87,.T.);
#89=IFCPLANE(#42);
#90=IFCADVANCEDFACE((#88),#89,.T.);
#91=IFCORIENTEDEDGE(*,*,#67,.T.);
#92=IFCORIENTEDEDGE(*,*,#69,.T.);
#93=IFCORIENTEDEDGE(*,*,#68,.F.);
#94=IFCORIENTEDEDGE(*,*,#69,.F.);
#95=IFCEDGELOOP((#91,#92,#93,#94));
#96=IFCFACEOUTERBOUND(#95,.T.);
#97=IFCCYLINDRICALSURFACE(#11,1.);
#98=IFCADVANCEDFACE((#96),#97,.T.);
#100=IFCCLOSEDSHELL((#85,#90,#98));
#99=IFCADVANCEDBREP(#100);
#42=IFCAXIS2PLACEMENT3D(#43,$,$);
#43=IFCCARTESIANPOINT((0.,0.,2.));
ENDSEC;
END-ISO-10303-21;
`);
}

async function readOne(bytes: Uint8Array) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.advancedBreps).toBe(1);
    const [b] = read.elements[0].bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    const points = [...meshOf(b.model).vertices.values()].map((v) => apply(b.matrix, [v.position.x, v.position.y, v.position.z]));
    return { volume: computeMassProperties(meshOf(b.model)).volume!, points };
}

const closeTo = (v: number, want: number) => expect(Math.abs(v - want)).toBeLessThan(1e-9 * want);
const holds = (points: number[][], p: number[]) => points.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-9);

describe('readIfcBodies: advanced B-reps, exact', () => {
    it('a cylinder, its rims circles', async () => {
        const r = await readOne(cylinder(CIRCLES));
        closeTo(r.volume, 2 * Math.PI);
        expect(holds(r.points, [1, 0, 2])).toBe(true);
    });

    it('a cylinder, its rims indexed polycurves of arcs', async () => {
        closeTo((await readOne(cylinder(POLYCURVES))).volume, 2 * Math.PI);
    });

    it('a cylinder mapped turned, moved and doubled', async () => {
        // Axis1 = y and Axis2 = -x turn x to y about z; the origin moves to (3, 4, 5); the scale is 2.
        const op = 'IFCCARTESIANTRANSFORMATIONOPERATOR3D(#76,#77,#78,2.,$);' + NL + '#76=IFCDIRECTION((0.,1.,0.));' + NL
            + '#77=IFCDIRECTION((-1.,0.,0.));' + NL + '#78=IFCCARTESIANPOINT((3.,4.,5.))';
        const r = await readOne(cylinder(CIRCLES, op));
        closeTo(r.volume, 16 * Math.PI);
        // The seam's top end, (1, 0, 2), turned to (0, 1, 2), doubled and moved.
        expect(holds(r.points, [3, 6, 9])).toBe(true);
    });

    it('an edge whose pcurve is its master, read by its 3D curve and checked on its faces', async () => {
        // The seam named as a surface curve whose pcurve is master, its pcurve written in other units (as files do).
        const seam = ['#46=IFCSURFACECURVE(#66,(#47),.PCURVE_S1.);', '#47=IFCPCURVE(#97,#48);', '#48=IFCPOLYLINE((#49,#58));',
            '#49=IFCCARTESIANPOINT((0.,0.));', '#58=IFCCARTESIANPOINT((0.,0.0002));'].join(NL);
        closeTo((await readOne(cylinder(`${CIRCLES}${NL}${seam}`, undefined, ref(46)))).volume, 2 * Math.PI);
    });

    it('refuses a mirrored one by name', async () => {
        const op = 'IFCCARTESIANTRANSFORMATIONOPERATOR3D(#76,#77,#12,$,$);' + NL + '#76=IFCDIRECTION((1.,0.,0.));' + NL + '#77=IFCDIRECTION((0.,-1.,0.))';
        const read = await readIfcBodies(cylinder(CIRCLES, op));
        if (!read.ok) throw new Error(read.error.message);
        expect(Object.keys(read.stats.refused)).toEqual(['IfcAdvancedBrep: a mirrored advanced B-rep is not read yet']);
    });
});
