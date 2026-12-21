import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { readIfc } from './ifcReader';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** A flat terrain: a 2 × 1 strip of two squares, each two triangles; `flags` per triangle. */
const terrain = (flags: string) => new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-12T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4X3_ADD2'));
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
#50=IFCGEOGRAPHICELEMENT('1hOSvn6df7F8_7GcBWlRGQ',$,'Ground',$,$,#30,#51,$,.TERRAIN.);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#13,'Body','Tessellation',(#100));
#100=IFCTRIANGULATEDIRREGULARNETWORK(#101,$,.F.,((1,2,5),(1,5,4),(2,3,6),(2,6,5)),$,${flags});
#101=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(2.,0.,0.),(0.,1.,0.),(1.,1.,0.),(2.,1.,0.)));
ENDSEC;
END-ISO-10303-21;
`);

describe('IfcTriangulatedIrregularNetwork flags', () => {
    it('merges a flat terrain with no breaklines into one face', async () => {
        const r = await readIfcBodies(terrain('(0,0,0,0)'));
        if (!r.ok) throw new Error(r.error.message);
        expect(meshOf(r.elements[0].bodies[0].model).faces.size).toBe(1);
    });

    it('keeps a breakline as an edge between coplanar triangles', async () => {
        // Edge 2 of the first triangle (2 to 5) is the line between the two squares.
        const r = await readIfcBodies(terrain('(2,0,0,0)'));
        if (!r.ok) throw new Error(r.error.message);
        const mesh = meshOf(r.elements[0].bodies[0].model);
        expect(mesh.faces.size).toBeGreaterThan(1);
        const onLine = [...mesh.edges.values()].some((e) => {
            const a = e.vertex.position, b = e.twin!.vertex.position;
            return [a, b].every((p) => Math.abs(p.x - 1) < 1e-9) && Math.abs(a.y - b.y) > 0.5;
        });
        expect(onLine).toBe(true);
        expect(readIfc(terrain('(2,0,0,0)')).stats.breaklines).toBe(1);
    });

    it('leaves out the triangles the file marks as holes or voids, and says so', async () => {
        const read = readIfc(terrain('(0,0,-1,-2)'));
        expect(read.stats.terrainHoles).toBe(2);
        expect(read.ir.ledger?.some((e) => e.subject.includes('holes or voids') && e.count === 2)).toBe(true);
        const r = await readIfcBodies(terrain('(0,0,-1,-2)'));
        if (!r.ok) throw new Error(r.error.message);
        expect(meshOf(r.elements[0].bodies[0].model).faces.size).toBe(1);
    });

    it('leaves out a triangle that names a point the list does not hold, keeps the flags in step, and says so', async () => {
        // The third triangle names point 9 of 6; the fourth is flagged a hole: one of each is left out.
        const bad = (flags: string) => new TextEncoder().encode(new TextDecoder().decode(terrain(flags)).replace('(2,3,6),', '(2,3,9),'));
        const read = readIfc(bad('(0,0,0,-1)'));
        expect(read.stats.trianglesMissingPoints).toBe(1);
        expect(read.stats.terrainHoles).toBe(1);
        expect(read.stats.refused).toEqual({});
        expect(read.ir.ledger?.some((e) => e.subject === 'triangles naming missing points' && e.count === 1)).toBe(true);
        const r = await readIfcBodies(bad('(0,0,0,-1)'));
        if (!r.ok) throw new Error(r.error.message);
        // The first square stands whole.
        expect(meshOf(r.elements[0].bodies[0].model).faces.size).toBe(1);
    });

    it('still refuses a surface every triangle of which names a missing point', () => {
        const all = new TextDecoder().decode(terrain('$')).replace('((1,2,5),(1,5,4),(2,3,6),(2,6,5))', '((7,8,9))');
        expect(Object.keys(readIfc(new TextEncoder().encode(all)).stats.refused).join()).toMatch(/index past the point list/);
    });
});
