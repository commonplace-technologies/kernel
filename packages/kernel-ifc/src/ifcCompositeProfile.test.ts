import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** A line break between entities in the files written below. */
const NL = '\n';

/**
 * Composite profiles (`IfcCompositeProfileDef`): several profiles that
 * are one area, extruded or revolved together. The volume must be the
 * sum of the pieces' areas times the depth; pieces that overlap are
 * refused by name.
 */
function file(profiles: string, solid = 'IFCEXTRUDEDAREASOLID(#90,#11,#13,2.)'): Uint8Array {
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
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCMEMBER('1hOSvn6df7F8_7GcBWlRGQ',$,'Member',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#99));
${profiles}
#99=${solid};
ENDSEC;
END-ISO-10303-21;
`);
}

/** A rectangle profile `w` by `h` centered at (x, y), as entity `#id` (its placement at `#id+1`, `#id+2`). */
const rect = (id: number, x: number, y: number, w: number, h: number) =>
    `#${id}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#${id + 1},${w.toFixed(3)},${h.toFixed(3)});${NL}#${id + 1}=IFCAXIS2PLACEMENT2D(#${id + 2},$);${NL}#${id + 2}=IFCCARTESIANPOINT((${x.toFixed(3)},${y.toFixed(3)}));`;

/** A hollow rectangle `w` by `h`, walls `t` thick, centered at (x, y). */
const hollow = (id: number, x: number, y: number, w: number, h: number, t: number) =>
    `#${id}=IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,#${id + 1},${w.toFixed(3)},${h.toFixed(3)},${t.toFixed(3)},$,$);${NL}#${id + 1}=IFCAXIS2PLACEMENT2D(#${id + 2},$);${NL}#${id + 2}=IFCCARTESIANPOINT((${x.toFixed(3)},${y.toFixed(3)}));`;

const composite = (ids: number[]) => `#90=IFCCOMPOSITEPROFILEDEF(.AREA.,'pair',(${ids.map((i) => `#${i}`).join(',')}),$);`;

async function volume(bytes: Uint8Array): Promise<number> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    const [el] = read.elements;
    expect(el.refused).toEqual([]);
    let v = 0;
    for (const b of el.bodies) {
        expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
        v += computeMassProperties(meshOf(b.model)).volume!;
    }
    return v;
}

describe('readIfcBodies: composite profiles', () => {
    it('two pieces apart (a pair of flats)', async () => {
        const v = await volume(file(`${rect(60, -2, 0, 1, 3)}\n${rect(70, 2, 0, 1, 3)}\n${composite([60, 70])}`));
        expect(Math.abs(v / (2 * 3 * 2) - 1)).toBeLessThan(1e-9);
    });

    it('two pieces back to back, touching along an edge', async () => {
        const v = await volume(file(`${rect(60, -0.5, 0, 1, 3)}\n${rect(70, 0.5, 0, 1, 2)}\n${composite([60, 70])}`));
        expect(Math.abs(v / ((3 + 2) * 2) - 1)).toBeLessThan(1e-9);
    });

    it('a piece inside the hollow of another, and composites nested', async () => {
        const v = await volume(file(`${hollow(60, 0, 0, 4, 4, 0.5)}\n${rect(70, 0, 0, 1, 1)}${NL}#80=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#70),$);\n${composite([60, 80])}`));
        expect(Math.abs(v / ((16 - 9 + 1) * 2) - 1)).toBeLessThan(1e-9);
    });

    it('revolved: each piece turned about the axis', async () => {
        const v = await volume(file(`${rect(60, 2.5, 0, 1, 1)}\n${rect(70, 4.5, 0, 1, 1)}\n${composite([60, 70])}${NL}#91=IFCAXIS1PLACEMENT(#12,#92);${NL}#92=IFCDIRECTION((0.,1.,0.));`,
            `IFCREVOLVEDAREASOLID(#90,#11,#91,${(2 * Math.PI).toFixed(15)})`));
        // The theorem of Pappus: each square's area times the circle its center runs round.
        expect(Math.abs(v / (2 * Math.PI * (2.5 + 4.5)) - 1)).toBeLessThan(1e-9);
    });

    it('refuses pieces that overlap, and two that are the same, by name', async () => {
        for (const profiles of [`${rect(60, 0, 0, 2, 2)}\n${rect(70, 0.5, 0.5, 2, 2)}`, `${rect(60, 0, 0, 2, 2)}\n${rect(70, 0, 0, 2, 2)}`, `${rect(60, 0, 0, 4, 4)}\n${rect(70, 0, 0, 1, 1)}`]) {
            const read = await readIfcBodies(file(`${profiles}\n${composite([60, 70])}`));
            if (!read.ok) throw new Error(read.error.message);
            expect(read.stats.refused).toEqual({ 'IfcCompositeProfileDef: profiles that overlap': 1 });
        }
    });
});
