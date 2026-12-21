import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

const HEAD = `ISO-10303-21;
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
`;
const TAIL = `ENDSEC;
END-ISO-10303-21;
`;

/** A proxy element numbered `id`, whose one body item is entity `item`. */
const element = (id: number, guid: string, item: number) => `#${id}=IFCBUILDINGELEMENTPROXY('${guid}',$,'E${id}',$,$,#30,#${id + 1},$,$);
#${id + 1}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));
#${id + 2}=IFCSHAPEREPRESENTATION(#13,'Body','Tessellation',(#${item}));
`;

/** A closed unit cube as a polygonal face set numbered `id`, its corner 8 raised by `lift`, its top face in `top` order. */
const cube = (id: number, x: number, lift: number, top = '(5,6,8,7)') => `#${id}=IFCPOLYGONALFACESET(#${id + 1},.T.,(#${id + 2},#${id + 3},#${id + 4},#${id + 5},#${id + 6},#${id + 7}),$);
#${id + 1}=IFCCARTESIANPOINTLIST3D(((${x},0.,0.),(${x + 1},0.,0.),(${x},1.,0.),(${x + 1},1.,0.),(${x},0.,1.),(${x + 1},0.,1.),(${x},1.,1.),(${x + 1},1.,${1 + lift})),$);
#${id + 2}=IFCINDEXEDPOLYGONALFACE((1,3,4,2));
#${id + 3}=IFCINDEXEDPOLYGONALFACE(${top});
#${id + 4}=IFCINDEXEDPOLYGONALFACE((1,2,6,5));
#${id + 5}=IFCINDEXEDPOLYGONALFACE((2,4,8,6));
#${id + 6}=IFCINDEXEDPOLYGONALFACE((4,3,7,8));
#${id + 7}=IFCINDEXEDPOLYGONALFACE((3,1,5,7));
`;

const bytes = (data: string) => new TextEncoder().encode(HEAD + data + TAIL);

describe('readIfcBodies with faces that fail the import checks', () => {
    it('splits a polygon that is not flat into triangles, as a faceted face is (BRP003)', async () => {
        const r = await readIfcBodies(bytes(element(50, '1hOSvn6df7F8_7GcBWlRGQ', 100) + cube(100, 0, 0.1)));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements[0].refused).toEqual([]);
        const body = r.elements[0].bodies[0];
        expect(validateMesh(meshOf(body.model), '+1', { expectClosed: true })).toEqual([]);
        // Only the top is bent (corner 8 rises within the two side planes): two triangles for it.
        expect(meshOf(body.model).faces.size).toBe(7);
    });

    it('refuses a face set whose face crosses itself (TAS001), and reads the rest of the file', async () => {
        const r = await readIfcBodies(bytes(element(50, '1hOSvn6df7F8_7GcBWlRGQ', 100) + cube(100, 0, 0)
            + element(60, '2hOSvn6df7F8_7GcBWlRGQ', 200) + cube(200, 3, 0, '(5,6,7,8)')));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements.map((e) => e.bodies.length)).toEqual([1, 0]);
        expect(r.elements[1].refused.join(' ')).toContain('TAS001');
    });

    it('reads a face whose boundary only touches itself, and notes TAS001', async () => {
        // A corner (0.3, 0) resting on the bottom side: the loop bounds one area, pinched there.
        const r = await readIfcBodies(bytes(element(50, '1hOSvn6df7F8_7GcBWlRGQ', 100) + `#100=IFCPOLYGONALFACESET(#101,.F.,(#102),$);
#101=IFCCARTESIANPOINTLIST3D(((0.,1.,0.),(0.,0.,0.),(1.,0.,0.),(1.,1.,0.),(0.6,1.,0.),(0.6,0.5,0.),(0.3,0.,0.),(0.3,1.,0.)),$);
#102=IFCINDEXEDPOLYGONALFACE((1,2,3,4,5,6,7,8));
`));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements[0].refused).toEqual([]);
        expect(r.elements[0].bodies).toHaveLength(1);
        expect(Object.keys(r.stats.rules)).toContain('TAS001');
    });

    it('leaves out only the element whose face fails the import checks, and reads the rest of the file', async () => {
        // The second cube's top has a hole outside it.
        const r = await readIfcBodies(bytes(element(50, '1hOSvn6df7F8_7GcBWlRGQ', 100) + cube(100, 0, 0)
            + element(60, '2hOSvn6df7F8_7GcBWlRGQ', 200) + cube(200, 3, 0).replace('#203=IFCINDEXEDPOLYGONALFACE((5,6,8,7));', '#203=IFCINDEXEDPOLYGONALFACEWITHVOIDS((5,6,8,7),((9,11,10)));')
                .replace(',(4,1.,1)),$);', ',(4,1.,1),(9.,9.,1.),(10.,9.,1.),(9.,10.,1.)),$);')));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements).toHaveLength(2);
        const [good, bad] = r.elements;
        expect(good.bodies).toHaveLength(1);
        expect(bad.bodies).toEqual([]);
        expect(bad.refused.join(' ')).toContain('import checks');
    });
});
