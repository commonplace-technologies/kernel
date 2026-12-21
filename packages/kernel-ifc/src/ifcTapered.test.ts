import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/**
 * Tapered extrusions (`IfcExtrudedAreaSolidTapered`) whose end profile is
 * the start one scaled about a point (an `IfcDerivedProfileDef`): the
 * solid is a frustum, its volume h/3 (A₀ + A₁ + √(A₀A₁)) with h the
 * height the extrusion rises above the profile's plane; straight sides are
 * flat and an arc's side is the ruled face between two parallel arcs.
 */
const NL = '\n';

/** One column whose body tapers `start` to `end` over `depth` along `direction`. */
function tapered(start: string, end: string, direction = '(0.,0.,1.)', depth = '4.'): Uint8Array {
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
#13=IFCCARTESIANPOINT((0.,0.));
#14=IFCAXIS2PLACEMENT2D(#13,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCCOLUMN('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedSweptSolid',(#80));
#70=${start};
#75=${end};
#78=IFCDIRECTION(${direction});
#80=IFCEXTRUDEDAREASOLIDTAPERED(#70,#11,#78,${depth},#75);
ENDSEC;
END-ISO-10303-21;
`);
}

/** The end profile: the start profile scaled by `k` about the profile point (x, y). */
const scaled = (k: number, x = 0, y = 0) => `IFCDERIVEDPROFILEDEF(.AREA.,$,#70,#76,$);${NL}#76=IFCCARTESIANTRANSFORMATIONOPERATOR2D($,$,#77,${k.toFixed(3)});${NL}#77=IFCCARTESIANPOINT((${x.toFixed(3)},${y.toFixed(3)}))`;

const frustum = (h: number, a0: number, k: number) => (h / 3) * (a0 + a0 * k * k + a0 * k);

async function volumeOf(bytes: Uint8Array): Promise<number> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    const [b] = read.elements[0].bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(meshOf(b.model)).volume!;
}

const closeTo = (v: number, want: number) => expect(Math.abs(v - want)).toBeLessThan(1e-9 * want);

describe('readIfcBodies: tapered extrusions, exact', () => {
    it('a rectangle halved about its center: a frustum of a pyramid', async () => {
        closeTo(await volumeOf(tapered('IFCRECTANGLEPROFILEDEF(.AREA.,$,#14,3.,2.)', scaled(0.5))), frustum(4, 6, 0.5));
    });

    it('a circle halved about a point off its center: part of an oblique cone', async () => {
        closeTo(await volumeOf(tapered('IFCCIRCLEPROFILEDEF(.AREA.,$,#14,1.5)', scaled(0.5, 1, -0.5))), frustum(4, Math.PI * 1.5 * 1.5, 0.5));
    });

    it('a hollow square whose inner fillets make a circle, as in an air terminal', async () => {
        const square = 'IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,#14,24.,24.,2.,10.,0.)';
        closeTo(await volumeOf(tapered(square, scaled(0.5))), frustum(4, 24 * 24 - Math.PI * 100, 0.5));
    });

    it('slanted: the height is the rise above the profile plane', async () => {
        const v = await volumeOf(tapered('IFCRECTANGLEPROFILEDEF(.AREA.,$,#14,3.,2.)', scaled(0.75, 0.25, 0), '(0.6,0.,0.8)', '5.'));
        closeTo(v, frustum(4, 6, 0.75));
    });

    it('refuses an end profile that is not the start one scaled, by name', async () => {
        const read = await readIfcBodies(tapered('IFCRECTANGLEPROFILEDEF(.AREA.,$,#14,3.,2.)', 'IFCCIRCLEPROFILEDEF(.AREA.,$,#14,1.)'));
        if (!read.ok) throw new Error(read.error.message);
        expect(Object.keys(read.stats.refused)).toEqual(['IfcExtrudedAreaSolidTapered: an end profile that is not the start profile scaled']);
    });
});
