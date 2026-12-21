/**
 * Grid placements (`ifcGridPlacement.ts`): an element at the crossing of
 * two grid axes, each point worked out by hand. A 300 mm square column
 * 1 m tall stands at each placement; its box's middle is the point, 0.5 m
 * up, and its sides say which way its x axis runs.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** An entity reference, `#n`. */
const ref = (n: number): string => `#${n}`;

/**
 * An IFC4 file in millimeters: a grid at `gridAt` (its placement turned by
 * `gridX`), its U axes `u` and V axes `v` (each `[curve, sameSense]`,
 * the curve's entity lines given in `curves`), and one column placed by
 * the grid placement `placement` (entity 300).
 */
function gridFile(curves: string, u: [string, string][], v: [string, string][], placement: string, gridAt = '0.,0.,0.', gridX = '1.,0.,0.'): Uint8Array {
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
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#31=IFCLOCALPLACEMENT($,#11);
#40=IFCDIRECTION((0.,0.,1.));
#50=IFCCARTESIANPOINT((${gridAt}));
#51=IFCDIRECTION((${gridX}));
#52=IFCAXIS2PLACEMENT3D(#50,#40,#51);
#53=IFCLOCALPLACEMENT(#31,#52);
${curves}
${u.map(([c, s], k) => `#${70 + k}=IFCGRIDAXIS('U${k}',${c},${s});`).join('\n')}
${v.map(([c, s], k) => `#${80 + k}=IFCGRIDAXIS('V${k}',${c},${s});`).join('\n')}
#90=IFCGRID('0fuUMCx0jFggWzjspLeC2b',$,$,$,$,#53,$,(${u.map((_, k) => `#${70 + k}`).join(',')}),(${v.map((_, k) => `#${80 + k}`).join(',')}),$,$);
#100=IFCCOLUMN('1hOSvn6df7F8_7GcBWlRGQ',$,'C',$,$,#300,#101,$,$);
#101=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));
#102=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#110));
#110=IFCEXTRUDEDAREASOLID(#111,$,#40,1000.);
#111=IFCRECTANGLEPROFILEDEF(.AREA.,$,#112,300.,100.);
#112=IFCAXIS2PLACEMENT2D(#12,$);
${placement}
ENDSEC;
END-ISO-10303-21;
`);
}

/** Lines from points: `#n=IFCPOLYLINE((a,b))` with its two points numbered n+1, n+2. */
const line = (n: number, a: string, b: string) => `#${n}=IFCPOLYLINE((#${n + 1},#${n + 2}));\n#${n + 1}=IFCCARTESIANPOINT((${a}));\n#${n + 2}=IFCCARTESIANPOINT((${b}));`;

/** The column's box in the world, in meters. */
async function box(bytes: Uint8Array): Promise<{ mid: number[]; size: number[] }> {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    const [e] = read.elements;
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const b of e.bodies) {
        const q = kernelQuery(meshOf(b.model));
        const m = b.matrix;
        for (const id of q.vertexIds()) {
            const [x, y, z] = q.position(id)!;
            for (let i = 0; i < 3; i++) {
                const w = m[i] * x + m[4 + i] * y + m[8 + i] * z + m[12 + i];
                lo[i] = Math.min(lo[i], w);
                hi[i] = Math.max(hi[i], w);
            }
        }
    }
    return { mid: lo.map((l, i) => (l + hi[i]) / 2), size: lo.map((l, i) => hi[i] - l) };
}

function near(got: number[], want: number[]): void {
    got.forEach((g, i) => expect(g).toBeCloseTo(want[i], 9));
}

// U axes run along x at y = 0 and y = 4 m; V axes along y at x = 0 and x = 6 m.
const STRAIGHT = [line(60, '0.,0.', '10000.,0.'), line(63, '0.,4000.', '10000.,4000.'), line(66, '0.,-1000.', '0.,9000.'), line(56, '6000.,-1000.', '6000.,9000.')].join('\n');
const U: [string, string][] = [[ref(60), '.T.'], [ref(63), '.T.']];
const V: [string, string][] = [[ref(66), '.T.'], [ref(56), '.T.']];

describe('IfcGridPlacement', () => {
    it('places an element where two axes cross, the grid\'s own placement moving it', async () => {
        const b = await box(gridFile(STRAIGHT, U, V, '#300=IFCGRIDPLACEMENT(#301,$);\n #301=IFCVIRTUALGRIDINTERSECTION((#71,#81),(0.,0.,0.));', '1000.,2000.,500.'));
        near(b.mid, [7, 6, 1]);
        near(b.size, [0.3, 0.1, 1]);
    });

    it('moves each axis to its left by its offset, and lifts the point by the third', async () => {
        // U1 (running +x) moved 500 to its left is y = 4.5 m; V1 (running +y) moved 250 to its left is x = 5.75 m.
        const b = await box(gridFile(STRAIGHT, U, V, '#300=IFCGRIDPLACEMENT(#301,$);\n #301=IFCVIRTUALGRIDINTERSECTION((#71,#81),(500.,250.,200.));'));
        near(b.mid, [5.75, 4.5, 0.7]);
    });

    it('takes an axis whose SameSense is false as running the other way, so its left is the other side', async () => {
        const b = await box(gridFile(STRAIGHT, [[ref(60), '.T.'], [ref(63), '.F.']], V, '#300=IFCGRIDPLACEMENT(#301,$);\n #301=IFCVIRTUALGRIDINTERSECTION((#71,#81),(500.,0.,0.));'));
        near(b.mid, [6, 3.5, 0.5]);
    });

    it('turns the element toward a second intersection', async () => {
        // From U0 × V1 (6, 0) toward U1 × V1 (6, 4): the x axis is +y, so the 300 mm side runs along y.
        const b = await box(gridFile(STRAIGHT, U, V, '#300=IFCGRIDPLACEMENT(#301,#302);\n #301=IFCVIRTUALGRIDINTERSECTION((#70,#81),(0.,0.,0.));\n #302=IFCVIRTUALGRIDINTERSECTION((#71,#81),(0.,0.,0.));'));
        near(b.mid, [6, 0, 0.5]);
        near(b.size, [0.1, 0.3, 1]);
    });

    it('turns the element to a direction given in the grid\'s coordinates, the grid itself turned', async () => {
        // The grid's x is the world's y, so the grid's (1, 1) is the world's (-1, 1) and its point (6, 4) the world's (-4, 6).
        const b = await box(gridFile(STRAIGHT, U, V, '#300=IFCGRIDPLACEMENT(#301,#302);\n #301=IFCVIRTUALGRIDINTERSECTION((#71,#81),(0.,0.,0.));\n #302=IFCDIRECTION((1.,1.));', '0.,0.,0.', '0.,1.,0.'));
        near(b.mid, [-4, 6, 0.5]);
        // A 300 × 100 rectangle turned 135°: its box is (300 + 100)/√2 each way.
        near(b.size, [0.4 / Math.SQRT2, 0.4 / Math.SQRT2, 1]);
    });

    it('crosses a straight axis with an arc axis exactly', async () => {
        // A quarter circle of radius 5 m about the origin, from +x to +y, crossing the U axis y = 4 m at x = 3 m.
        const curves = `${STRAIGHT}
#150=IFCTRIMMEDCURVE(#151,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);
#151=IFCCIRCLE(#152,5000.);
#152=IFCAXIS2PLACEMENT2D(#12,$);`;
        const b = await box(gridFile(curves, U, [[ref(150), '.T.']], '#300=IFCGRIDPLACEMENT(#301,$);\n #301=IFCVIRTUALGRIDINTERSECTION((#71,#80),(0.,0.,0.));'));
        near(b.mid, [3, 4, 0.5]);
    });

    it('crosses two arc axes, an offset arc smaller on its left', async () => {
        // Radius 5 m about the origin run counter-clockwise, moved 1 m left (inward): radius 4 m. Against radius 4 m
        // about (4, 0): they cross at (2, ±√12); the quarter arc keeps (2, √12).
        const curves = `${STRAIGHT}
#150=IFCTRIMMEDCURVE(#151,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(90.)),.T.,.PARAMETER.);
#151=IFCCIRCLE(#152,5000.);
#152=IFCAXIS2PLACEMENT2D(#12,$);
#160=IFCTRIMMEDCURVE(#161,(IFCPARAMETERVALUE(90.)),(IFCPARAMETERVALUE(180.)),.T.,.PARAMETER.);
#161=IFCCIRCLE(#162,4000.);
#162=IFCAXIS2PLACEMENT2D(#163,$);
#163=IFCCARTESIANPOINT((4000.,0.));`;
        const b = await box(gridFile(curves, [[ref(160), '.T.']], [[ref(150), '.T.']], '#300=IFCGRIDPLACEMENT(#301,$);\n #301=IFCVIRTUALGRIDINTERSECTION((#70,#80),(0.,1000.,0.));', '0.,0.,0.', '1.,0.,0.'));
        near(b.mid, [2, Math.sqrt(12), 0.5]);
    });

    it('refuses two axes that do not cross', async () => {
        const read = await readIfcBodies(gridFile(STRAIGHT, U, V, '#300=IFCGRIDPLACEMENT(#301,$);\n #301=IFCVIRTUALGRIDINTERSECTION((#70,#71),(0.,0.,0.));'));
        if (!read.ok) throw new Error(read.error.message);
        expect(read.elements[0].refused).toEqual(['IfcVirtualGridIntersection: two axes that do not cross']);
    });
});
