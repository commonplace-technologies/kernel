import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { apply } from './ifcModel';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/**
 * CSG primitives (`IfcCsgSolid` over a block, a pyramid, a cylinder, a
 * cone or a sphere), placed by a tilted `Position`, mapped mirrored and
 * scaled: each volume must equal its formula, and the points the standard
 * fixes (a corner, an apex, a pole) must land where it fixes them.
 */
const NL = '\n';

/** A file holding one column whose body is `IFCCSGSOLID(#71)`, `#71` being `primitive`, mapped through `operator` when given. */
function csg(primitive: string, operator?: string): Uint8Array {
    const body = operator
        ? '#72=IFCREPRESENTATIONMAP(#11,#73);' + NL + "#73=IFCSHAPEREPRESENTATION(#10,'Body','CSG',(#70));" + NL
            + `#74=${operator};` + NL + '#75=IFCMAPPEDITEM(#72,#74);' + NL + "#52=IFCSHAPEREPRESENTATION(#10,'Body','MappedRepresentation',(#75));"
        : "#52=IFCSHAPEREPRESENTATION(#10,'Body','CSG',(#70));";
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
#50=IFCCOLUMN('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
${body}
#63=IFCAXIS2PLACEMENT3D(#64,#65,#66);
#64=IFCCARTESIANPOINT((5.,-2.,1.));
#65=IFCDIRECTION((0.,0.6,0.8));
#66=IFCDIRECTION((1.,0.,0.));
#70=IFCCSGSOLID(#71);
#71=${primitive};
ENDSEC;
END-ISO-10303-21;
`);
}

/** The tilted frame of the position: origin (5, -2, 1), z (0, 0.6, 0.8), x (1, 0, 0), so y = z × x = (0, 0.8, -0.6). */
const at = (x: number, y: number, z: number): [number, number, number] => [5 + x, -2 + 0.8 * y + 0.6 * z, 1 - 0.6 * y + 0.8 * z];

async function readOne(bytes: Uint8Array) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.csgPrimitives).toBe(1);
    const [b] = read.elements[0].bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    const points = [...meshOf(b.model).vertices.values()].map((v) => apply(b.matrix, [v.position.x, v.position.y, v.position.z]));
    return { volume: computeMassProperties(meshOf(b.model)).volume!, points, mesh: meshOf(b.model) };
}

/** Whether `p` is one of `points`. */
const holds = (points: number[][], p: number[]) => points.some((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) < 1e-9);

const closeTo = (v: number, want: number) => expect(Math.abs(v - want)).toBeLessThan(1e-9 * want);

describe('readIfcBodies: CSG primitives, exact', () => {
    it('a block: its corner at Position, along its +x, +y and +z', async () => {
        const r = await readOne(csg('IFCBLOCK(#63,2.,3.,4.)'));
        closeTo(r.volume, 24);
        for (const c of [[0, 0, 0], [2, 3, 4], [2, 0, 4]]) expect(holds(r.points, at(c[0], c[1], c[2]))).toBe(true);
    });

    it('a rectangular pyramid: its apex above the middle of its base', async () => {
        const r = await readOne(csg('IFCRECTANGULARPYRAMID(#63,2.,3.,4.)'));
        closeTo(r.volume, (2 * 3 * 4) / 3);
        expect(holds(r.points, at(1, 1.5, 4))).toBe(true);
        expect(holds(r.points, at(2, 3, 0))).toBe(true);
    });

    it('a right circular cylinder: its base centered at Position, its walls a circle extruded', async () => {
        const r = await readOne(csg('IFCRIGHTCIRCULARCYLINDER(#63,4.,1.5)'));
        closeTo(r.volume, Math.PI * 1.5 * 1.5 * 4);
        expect(holds(r.points, at(1.5, 0, 4))).toBe(true);
    });

    it('a right circular cone: its base centered at Position, its apex on +z', async () => {
        const r = await readOne(csg('IFCRIGHTCIRCULARCONE(#63,4.,1.5)'));
        closeTo(r.volume, (Math.PI * 1.5 * 1.5 * 4) / 3);
        expect(holds(r.points, at(0, 0, 4))).toBe(true);
        expect(holds(r.points, at(0, 0, 0))).toBe(true);
    });

    it('a sphere: centered at Position, its poles on its z', async () => {
        const r = await readOne(csg('IFCSPHERE(#63,1.5)'));
        closeTo(r.volume, (4 / 3) * Math.PI * 1.5 ** 3);
        expect(holds(r.points, at(0, 0, 1.5))).toBe(true);
        expect(holds(r.points, at(0, 0, -1.5))).toBe(true);
    });

    // A mapped item whose operator mirrors (Axis2 against z × Axis1) and doubles: volumes eight times, still closed and wound outward.
    const mirrored = 'IFCCARTESIANTRANSFORMATIONOPERATOR3D(#76,#77,#12,2.,$);' + NL + '#76=IFCDIRECTION((1.,0.,0.));' + NL + '#77=IFCDIRECTION((0.,-1.,0.))';
    for (const [name, primitive, volume] of [
        ['a cone', 'IFCRIGHTCIRCULARCONE(#63,4.,1.5)', (Math.PI * 1.5 * 1.5 * 4) / 3],
        ['a sphere', 'IFCSPHERE(#63,1.5)', (4 / 3) * Math.PI * 1.5 ** 3],
        ['a pyramid', 'IFCRECTANGULARPYRAMID(#63,2.,3.,4.)', 8],
    ] as const) {
        it(`${name} mapped mirrored and doubled`, async () => {
            const r = await readOne(csg(primitive, mirrored));
            closeTo(r.volume, 8 * volume);
        });
    }

    it('a block less a cylinder (a Boolean tree in the CSG solid)', async () => {
        const bytes = csg('IFCBOOLEANRESULT(.DIFFERENCE.,#77,#78);' + NL + '#77=IFCBLOCK(#11,4.,4.,2.);' + NL
            + '#78=IFCRIGHTCIRCULARCYLINDER(#79,2.,1.);' + NL + '#79=IFCAXIS2PLACEMENT3D(#80,$,$);' + NL + '#80=IFCCARTESIANPOINT((2.,2.,0.))');
        const read = await readIfcBodies(bytes);
        if (!read.ok) throw new Error(read.error.message);
        expect(read.stats.refused).toEqual({});
        expect(read.elements[0].cuts).toEqual({ made: 1, refused: 0 });
        closeTo(computeMassProperties(meshOf(read.elements[0].bodies[0].model)).volume!, 32 - 2 * Math.PI);
    });

    it('a block less a Boolean (a block less a cylinder): the inner Boolean made first, then cut', async () => {
        // 4 x 4 x 2 less (a 2 x 2 x 2 block in its middle, less the unit cylinder 2 tall through it): 32 - (8 - 2 pi).
        const bytes = csg('IFCBOOLEANRESULT(.DIFFERENCE.,#77,#81);' + NL + '#77=IFCBLOCK(#11,4.,4.,2.);' + NL
            + '#81=IFCBOOLEANRESULT(.DIFFERENCE.,#82,#78);' + NL + '#82=IFCBLOCK(#83,2.,2.,2.);' + NL + '#83=IFCAXIS2PLACEMENT3D(#84,$,$);' + NL + '#84=IFCCARTESIANPOINT((1.,1.,0.));' + NL
            + '#78=IFCRIGHTCIRCULARCYLINDER(#79,2.,1.);' + NL + '#79=IFCAXIS2PLACEMENT3D(#80,$,$);' + NL + '#80=IFCCARTESIANPOINT((2.,2.,0.))');
        const read = await readIfcBodies(bytes);
        if (!read.ok) throw new Error(read.error.message);
        expect(read.stats.refused).toEqual({});
        expect(read.elements[0].bodies).toHaveLength(1);
        closeTo(computeMassProperties(meshOf(read.elements[0].bodies[0].model)).volume!, 32 - (8 - 2 * Math.PI));
    });

    it('refuses a sphere under a nonuniform map, by name', async () => {
        const uneven = 'IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#12,1.,$,2.,1.)';
        const read = await readIfcBodies(csg('IFCSPHERE(#63,1.5)', uneven));
        if (!read.ok) throw new Error(read.error.message);
        expect(Object.keys(read.stats.refused)).toEqual(['IfcSphere: a primitive under a nonuniform map']);
    });
});
