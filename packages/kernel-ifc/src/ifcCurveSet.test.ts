import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfc } from './ifcReader';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** Entity references, by number. */
const refs = (...n: number[]) => n.map((k) => `#${k}`).join(',');

/** An element whose Body is the geometric set numbered 100, its members (`refs`) given in `data`. */
const file = (members: string, data: string) => new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-12T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'Contours',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#13,'Body','GeometricSet',(#100));
#100=IFCGEOMETRICSET((${members}));
${data}ENDSEC;
END-ISO-10303-21;
`);

// A closed contour at z 2 (a square), a half circle of radius 1 at z 3, and a survey point.
const square = `#110=IFCPOLYLINE((#111,#112,#113,#114,#111));
#111=IFCCARTESIANPOINT((0.,0.,2.));
#112=IFCCARTESIANPOINT((4.,0.,2.));
#113=IFCCARTESIANPOINT((4.,4.,2.));
#114=IFCCARTESIANPOINT((0.,4.,2.));
`;
const arc = `#120=IFCTRIMMEDCURVE(#121,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(180.)),.T.,.PARAMETER.);
#121=IFCCIRCLE(#122,1.);
#122=IFCAXIS2PLACEMENT3D(#123,$,$);
#123=IFCCARTESIANPOINT((10.,0.,3.));
`;
const point = `#130=IFCCARTESIANPOINT((7.,7.,1.5));
`;

describe('IfcGeometricSet', () => {
    it('reads curves as detached wires, a closed flat one left unfilled, and points as point marks, each tagged with its entity', async () => {
        const r = await readIfcBodies(file(refs(110, 120, 130), square + arc + point));
        if (!r.ok) throw new Error(r.error.message);
        const [el] = r.elements;
        expect(el.refused).toEqual([]);
        expect(el.bodies).toHaveLength(1);
        const body = el.bodies[0];
        expect(body.open).toBe(true);
        expect(meshOf(body.model).faces.size).toBe(0);
        expect(validateMesh(meshOf(body.model), '+1', { expectClosed: false })).toEqual([]);
        const tags = Object.values(body.sources ?? {});
        // Four sides of the square, both halves each; the arc's halves; the point.
        expect(tags.filter((t) => t === 110)).toHaveLength(8);
        expect(tags.filter((t) => t === 120).length).toBeGreaterThan(0);
        expect(tags.filter((t) => t === 130)).toHaveLength(1);
        const marks = [...meshOf(body.model).vertices.values()].filter((v) => v.isPoint);
        expect(marks.map((v) => [v.position.x, v.position.y, v.position.z])).toEqual([[7, 7, 1.5]]);
        expect(readIfc(file(refs(110, 120, 130), square + arc + point)).stats.curveSets).toBe(1);
    });

    it('keeps the members it reads when one is not a curve or point it reads, and says which', async () => {
        const plane = `#140=IFCPLANE(#122);
`;
        const r = await readIfcBodies(file(refs(110, 140), square + arc + plane));
        if (!r.ok) throw new Error(r.error.message);
        const [el] = r.elements;
        expect(el.bodies).toHaveLength(1);
        expect(el.refused.join(' ')).toContain('IfcPlane');
    });
});

describe('buildCurveSets', () => {
    it('draws a cubic Bézier piece as one curved wire, tagged', async () => {
        const { buildCurveSets } = await import('./ifcCurveSetBuild');
        const made = await buildCurveSets([{ what: 'curves', points: [], wires: [{ entity: 7, path: [{ from: [0, 0, 0], to: [3, 0, 0], bezier: [[1, 1, 0], [2, 1, 0]] }] }] }]);
        expect(made.refused).toEqual([]);
        const halves = [...made.mesh!.halfEdges.values()];
        expect(halves).toHaveLength(2);
        expect(halves.every((h) => made.sources[h.id] === 7)).toBe(true);
        expect(halves.some((h) => h.curve.type !== 'line')).toBe(true);
    });
});
