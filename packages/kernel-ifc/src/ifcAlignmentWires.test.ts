/**
 * An alignment's axis as a wire body: lines and circular arcs in plan
 * come back exactly (one straight edge, one arc edge), and a spiral as
 * cubic pieces fitted within the file's precision, counted and said in
 * the ledger.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

function file(segments: string, items: string): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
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
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Axis','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#30=IFCLOCALPLACEMENT($,#11);
#50=IFCALIGNMENT('1hOSvn6df7F8_7GcBWlRGQ',$,'A',$,$,#30,#51,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#13,'Axis','Curve2D',(#60));
#60=IFCCOMPOSITECURVE((${segments}),.F.);
#200=IFCCARTESIANPOINT((0.,0.));
#201=IFCDIRECTION((1.,0.));
#202=IFCVECTOR(#201,1.);
#203=IFCLINE(#200,#202);
#204=IFCAXIS2PLACEMENT2D(#200,$);
#205=IFCCIRCLE(#204,10.);
#206=IFCCLOTHOID(#204,50.);
${items}
ENDSEC;
END-ISO-10303-21;
`);
}

/** An entity reference, `#n`. */
const ref = (n: number): string => `#${n}`;

/** A curve segment `#n` at `at` heading `dir`, `length` of `parent` from `start`. */
const segment = (n: number, at: string, dir: string, start: number, length: number, parent: number) =>
    `#${n}=IFCCURVESEGMENT(.CONTINUOUS.,#${n + 1},IFCLENGTHMEASURE(${start.toPrecision(17)}),IFCLENGTHMEASURE(${length.toPrecision(17)}),#${parent});
#${n + 1}=IFCAXIS2PLACEMENT2D(#${n + 2},#${n + 3});
#${n + 2}=IFCCARTESIANPOINT((${at}));
#${n + 3}=IFCDIRECTION((${dir}));`;

async function wire(bytes: Uint8Array) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.error.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.alignments).toBe(1);
    const el = read.elements.find((e) => e.ifcClass === 'IfcAlignment')!;
    const [b] = el.bodies;
    expect(b.open).toBe(true);
    const ends = [...meshOf(b.model).vertices.values()].map((v) => [v.position.x, v.position.y, v.position.z]);
    return { read, edges: meshOf(b.model).halfEdges.size / 2, ends };
}

describe('readIfc: alignment axes as wires', () => {
    it('a line then a quarter circle: one straight edge and one arc, nothing fitted', async () => {
        // 10 m east, then a left turn of radius 10 through a quarter: it ends at (20, 10) heading north.
        const r = await wire(file(`${ref(70)},${ref(80)}`, `${segment(70, '0.,0.', '1.,0.', 0, 10, 203)}\n${segment(80, '10.,0.', '1.,0.', -Math.PI / 2 * 10, 5 * Math.PI, 205)}`));
        expect(r.edges).toBe(2);
        expect(r.read.stats.fittedCurvePieces).toBe(0);
        expect(r.ends.some((p) => Math.abs(p[0] - 20) < 1e-9 && Math.abs(p[1] - 10) < 1e-9)).toBe(true);
    });

    it('a clothoid: fitted cubic pieces, counted and said in the ledger', async () => {
        const r = await wire(file(ref(70), segment(70, '0.,0.', '1.,0.', 0, 40, 206)));
        expect(r.read.stats.fittedCurvePieces).toBeGreaterThan(0);
        expect(r.read.ledger.filter((e) => e.subject === "curve pieces fitted").map((e) => e.count)).toEqual([r.read.stats.fittedCurvePieces]);
    });
});
