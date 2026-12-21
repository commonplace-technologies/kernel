import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** An entity reference, `#n`. */
const ref = (n: number): string => `#${n}`;

/**
 * Revolved profiles (`IfcRevolvedAreaSolid`), whole turns and part turns,
 * either side of the axis: the volume must equal the theorem of Pappus's
 * (the angle times the profile's area times its centroid's distance from
 * the axis), the walls being exact cylinders, cones and flat rings.
 */
function revolved(points: [number, number][], angle: string, opts: { axis?: string; position?: string; angleUnit?: string; profile?: string; lengthUnit?: string } = {}): Uint8Array {
    const pts = points.map(([x, y], i) => `#${80 + i}=IFCCARTESIANPOINT((${x.toFixed(3)},${y.toFixed(3)}));`).join('\n');
    const refs = [...points.keys(), 0].map((i) => `#${80 + i}`).join(',');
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
#20=IFCUNITASSIGNMENT((#21${opts.angleUnit ? ',#22' : ''}));
#21=${opts.lengthUnit ?? 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)'};
${opts.angleUnit ?? ''}
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCCOLUMN('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','SweptSolid',(#71));
${pts}
#78=IFCPOLYLINE((${refs}));
#70=${opts.profile ?? 'IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#78)'};
#60=IFCCARTESIANPOINT((0.,0.,0.));
#61=IFCDIRECTION((0.,1.,0.));
#62=IFCAXIS1PLACEMENT(#60,#61);
#63=${opts.position ?? 'IFCAXIS2PLACEMENT3D(#12,$,$)'};
#64=IFCCARTESIANPOINT((5.,-2.,1.));
#65=IFCDIRECTION((0.,0.6,0.8));
#66=IFCDIRECTION((1.,0.,0.));
#71=IFCREVOLVEDAREASOLID(#70,#63,${opts.axis ?? ref(62)},${angle});
ENDSEC;
END-ISO-10303-21;
`);
}

/** The area and the centroid's distance from the y axis of a polygon in the xy plane. */
function pappus(points: [number, number][]): { area: number; x: number } {
    let a = 0, cx = 0;
    for (let i = 0; i < points.length; i++) {
        const [x0, y0] = points[i], [x1, y1] = points[(i + 1) % points.length];
        const c = x0 * y1 - x1 * y0;
        a += c / 2;
        cx += (x0 + x1) * c / 6;
    }
    return { area: Math.abs(a), x: Math.abs(cx / a) };
}

async function volumeOf(bytes: Uint8Array) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.revolutions).toBe(1);
    const [b] = read.elements[0].bodies;
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
    return computeMassProperties(meshOf(b.model)).volume!;
}

const tube: [number, number][] = [[2, 0], [3, 0], [3, 1], [2, 1]];
const cone: [number, number][] = [[2, 0], [3, 0], [4, 1.5], [2, 1]];
const stepped: [number, number][] = [[1, 0], [3, 0], [3, 0.5], [2, 0.5], [2, 2], [1, 2.5]];

describe('readIfcBodies: revolved profiles, exact', () => {
    const cases: [string, [number, number][], number, object?][] = [
        ['a tube, a whole turn', tube, 2 * Math.PI],
        ['a tube, a quarter turn', tube, Math.PI / 2],
        ['a cone frustum ring, a whole turn', cone, 2 * Math.PI],
        ['a cone frustum ring, two thirds of a turn', cone, (4 * Math.PI) / 3],
        ['a stepped section, a whole turn', stepped, 2 * Math.PI],
        ['a stepped section, a part turn', stepped, 1.2],
        ['a diamond, no piece square to the axis, a whole turn', [[2, 0], [3, 1], [2, 2], [1, 1]], 2 * Math.PI],
        ['the profile wound the other way', [...tube].reverse(), 2 * Math.PI],
        ['the profile on the other side of the axis', tube.map(([x, y]) => [-x, y] as [number, number]), 2.5],
        ['in a turned and moved position', cone, 2, { position: 'IFCAXIS2PLACEMENT3D(#64,#65,#66)' }],
    ];
    for (const [name, pts, angle, opts] of cases) {
        it(name, async () => {
            const { area, x } = pappus(pts);
            const v = await volumeOf(revolved(pts, angle.toPrecision(17), opts));
            expect(Math.abs(v - angle * area * x) / (angle * area * x)).toBeLessThan(1e-9);
        });
    }

    it('reads the angle in the file\'s plane angle unit (degrees)', async () => {
        const unit = [
            "#22=IFCCONVERSIONBASEDUNIT(#23,.PLANEANGLEUNIT.,'DEGREE',#24);",
            '#23=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);',
            '#24=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.0174532925199433),#25);',
            '#25=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);',
        ].join('\n');
        const { area, x } = pappus(tube);
        const v = await volumeOf(revolved(tube, '90.', { angleUnit: unit }));
        expect(Math.abs(v - (Math.PI / 2) * area * x) / ((Math.PI / 2) * area * x)).toBeLessThan(1e-9);
    });

    it('a profile that reaches the axis: a solid cylinder', async () => {
        const v = await volumeOf(revolved([[0, 0], [1, 0], [1, 1], [0, 1]], '6.283185307179586'));
        expect(Math.abs(v / Math.PI - 1)).toBeLessThan(1e-9);
    });

    // A circle of radius 0.5 about (2, 0.5): turned about the y axis, a torus.
    const disk = "IFCCIRCLEPROFILEDEF(.AREA.,$,#90,0.5);\n #90=IFCAXIS2PLACEMENT2D(#91,$);\n #91=IFCCARTESIANPOINT((2.,0.5))";
    const torus = (angle: number) => angle * Math.PI * 0.25 * 2;

    it('a circle turned a whole turn: a torus, by the kernel\'s revolve', async () => {
        const v = await volumeOf(revolved([], (2 * Math.PI).toPrecision(17), { profile: disk }));
        expect(Math.abs(v / torus(2 * Math.PI) - 1)).toBeLessThan(1e-9);
    }, 60_000);

    it('a circle turned part of a turn, in a turned and moved position', async () => {
        const v = await volumeOf(revolved([], '2.', { profile: disk, position: 'IFCAXIS2PLACEMENT3D(#64,#65,#66)' }));
        expect(Math.abs(v / torus(2) - 1)).toBeLessThan(1e-9);
    }, 60_000);

    it('a circle turned in a file in millimeters: built in meters, as the rest of the body', async () => {
        const mm = "IFCCIRCLEPROFILEDEF(.AREA.,$,#90,500.);\n #90=IFCAXIS2PLACEMENT2D(#91,$);\n #91=IFCCARTESIANPOINT((2000.,500.))";
        const v = await volumeOf(revolved([], '2.', { profile: mm, lengthUnit: 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)' }));
        expect(Math.abs(v / torus(2) - 1)).toBeLessThan(1e-9);
    }, 60_000);

    it('a ring turned a whole turn: a hollow torus, its hole cut exactly', async () => {
        const ring = "IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,#90,0.5,0.2);\n #90=IFCAXIS2PLACEMENT2D(#91,$);\n #91=IFCCARTESIANPOINT((2.,0.5))";
        const v = await volumeOf(revolved([], (2 * Math.PI).toPrecision(17), { profile: ring }));
        const want = 2 * Math.PI * Math.PI * (0.25 - 0.09) * 2;
        expect(Math.abs(v / want - 1)).toBeLessThan(1e-9);
    }, 60_000);
});
