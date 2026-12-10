import { describe, expect, it } from 'vitest';
import '../../kernel';
import { computeMassProperties } from '../../half-edge/MassProperties';
import { validateMesh } from '../../half-edge/MeshValidator';
import { readIfcBodies } from './ifcBodies';

/** A line break between entities in the files written below. */
const NL = '\n';

/**
 * Swept disks (`IfcSweptDiskSolid`, `IfcSweptDiskSolidPolygonal`): bars
 * and pipes along straight pieces and circular bends. The volume must be
 * the disk's (or the ring's) area times the directrix's length (the
 * theorem of Pappus, piece by piece), the bends being exact tori.
 */
function file(items: string, body: string, opts: { unit?: string; placement?: string } = {}): Uint8Array {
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
#21=${opts.unit ?? 'IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)'};
#30=IFCLOCALPLACEMENT($,${opts.placement ? '#31' : '#11'});
${opts.placement ? `#31=${opts.placement};${NL}#32=IFCCARTESIANPOINT((10.,-4.,2.));${NL}#33=IFCDIRECTION((0.,0.6,0.8));${NL}#34=IFCDIRECTION((1.,0.,0.));` : ''}
#50=IFCREINFORCINGBAR('1hOSvn6df7F8_7GcBWlRGQ',$,'Bar',$,$,#30,#51,$,$,$,$,$,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#10,'Body','AdvancedSweptSolid',(#99));
${items}
#99=${body};
ENDSEC;
END-ISO-10303-21;
`);
}

async function solid(bytes: Uint8Array) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(read.message);
    expect(read.stats.refused).toEqual({});
    expect(read.stats.sweptDisks).toBe(1);
    const [el] = read.elements;
    expect(el.refused).toEqual([]);
    expect(el.bodies).toHaveLength(1);
    const [b] = el.bodies;
    expect(validateMesh(b.mesh, '+1', { expectClosed: true })).toEqual([]);
    return { volume: computeMassProperties(b.mesh).volume!, mesh: b.mesh, matrix: b.matrix };
}

/** A stirrup leg: up 2, a quarter bend of radius 1 about +y, along 2 (the bend's center at (1, 0, 2)). */
const bent = `#80=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,0.,2.),(0.29289321881345,0.,2.70710678118655),(1.,0.,3.),(3.,0.,3.)));
#81=IFCINDEXEDPOLYCURVE(#80,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5))),$);`;
const bentLength = 2 + Math.PI / 2 + 2;

describe('readIfcBodies: swept disks, exact', () => {
    it('a straight bar along a polyline', async () => {
        const items = '#80=IFCCARTESIANPOINT((0.,0.,0.));' + NL + '#81=IFCCARTESIANPOINT((0.,0.,4.));' + NL + '#82=IFCPOLYLINE((#80,#81));';
        const { volume } = await solid(file(items, 'IFCSWEPTDISKSOLID(#82,0.1,$,$,$)'));
        expect(volume / (Math.PI * 0.01 * 4) - 1).toBeLessThan(1e-9);
    });

    it('a bar bent through a quarter turn (an indexed curve with an arc)', async () => {
        const { volume, mesh } = await solid(file(bent, 'IFCSWEPTDISKSOLID(#81,0.1,$,$,$)'));
        expect(Math.abs(volume / (Math.PI * 0.01 * bentLength) - 1)).toBeLessThan(1e-9);
        // Curved faces, not facets: the only flat ones are the two ends.
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(2);
    });

    it('a pipe: the ring swept, its hollow cut exactly', async () => {
        const { volume } = await solid(file(bent, 'IFCSWEPTDISKSOLID(#81,0.1,0.06,$,$)'));
        expect(Math.abs(volume / (Math.PI * (0.01 - 0.0036) * bentLength) - 1)).toBeLessThan(1e-9);
    });

    it('a composite curve of a line and a trimmed circle, in millimeters, placed off the origin', async () => {
        const items = `#80=IFCCARTESIANPOINT((0.,0.,0.));
#81=IFCCARTESIANPOINT((0.,0.,2000.));
#82=IFCPOLYLINE((#80,#81));
#83=IFCCARTESIANPOINT((1000.,0.,2000.));
#84=IFCDIRECTION((0.,1.,0.));
#85=IFCDIRECTION((-1.,0.,0.));
#86=IFCAXIS2PLACEMENT3D(#83,#84,#85);
#87=IFCCIRCLE(#86,1000.);
#88=IFCTRIMMEDCURVE(#87,(IFCPARAMETERVALUE(0.)),(IFCPARAMETERVALUE(${(Math.PI / 2).toFixed(14)})),.T.,.PARAMETER.);
#89=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#82);
#90=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#88);
#91=IFCCOMPOSITECURVE((#89,#90),.F.);`;
        const { volume, matrix } = await solid(file(items, 'IFCSWEPTDISKSOLID(#91,100.,$,$,$)', {
            unit: 'IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)', placement: 'IFCAXIS2PLACEMENT3D(#32,#33,#34)',
        }));
        // Built in meters, as the IR's own bodies are: 0.1 m radius, 2 m of line and a quarter of a 1 m circle.
        expect(Math.abs(volume / (Math.PI * 0.1 * 0.1 * (2 + Math.PI / 2)) - 1)).toBeLessThan(1e-9);
        expect(matrix[12]).toBeCloseTo(0.01, 12);
    });

    it('a polygonal swept disk: its corners rounded by the fillet radius', async () => {
        const items = '#80=IFCCARTESIANPOINT((0.,0.,0.));' + NL + '#81=IFCCARTESIANPOINT((0.,0.,3.));' + NL + '#82=IFCCARTESIANPOINT((3.,0.,3.));' + NL + '#83=IFCCARTESIANPOINT((3.,3.,3.));' + NL + '#84=IFCPOLYLINE((#80,#81,#82,#83));';
        const { volume } = await solid(file(items, 'IFCSWEPTDISKSOLIDPOLYGONAL(#84,0.1,$,$,$,0.5)'));
        // Each right-angle corner trades 2·0.5 of straight for a quarter circle of radius 0.5.
        const length = 9 - 2 * 2 * 0.5 + 2 * (Math.PI / 2) * 0.5;
        expect(Math.abs(volume / (Math.PI * 0.01 * length) - 1)).toBeLessThan(1e-9);
    });

    // A closed stirrup: a 3 × 3 square whose four corners are rounded by 0.5, ending where it starts.
    const stirrup = '#80=IFCCARTESIANPOINT((0.,0.,0.));' + NL + '#81=IFCCARTESIANPOINT((3.,0.,0.));' + NL + '#82=IFCCARTESIANPOINT((3.,3.,0.));' + NL
        + '#83=IFCCARTESIANPOINT((0.,3.,0.));' + NL + '#84=IFCPOLYLINE((#80,#81,#82,#83,#80));';
    const stirrupLength = 12 - 4 * 2 * 0.5 + 4 * (Math.PI / 2) * 0.5;

    it('a closed stirrup: a ring, swept as two halves joined', async () => {
        const { volume, mesh } = await solid(file(stirrup, 'IFCSWEPTDISKSOLIDPOLYGONAL(#84,0.1,$,$,$,0.5)'));
        expect(Math.abs(volume / (Math.PI * 0.01 * stirrupLength) - 1)).toBeLessThan(1e-9);
        // A ring has no ends: no flat face is left where the halves met.
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(0);
    });

    it('a closed hollow ring: each ring joined, then the hollow cut', async () => {
        const { volume } = await solid(file(stirrup, 'IFCSWEPTDISKSOLIDPOLYGONAL(#84,0.1,0.06,$,$,0.5)'));
        expect(Math.abs(volume / (Math.PI * (0.01 - 0.0036) * stirrupLength) - 1)).toBeLessThan(1e-9);
    }, 60_000);

    it('a whole circle for a directrix: a torus', async () => {
        const items = '#80=IFCAXIS2PLACEMENT3D(#12,$,$);' + NL + '#81=IFCCIRCLE(#80,2.);';
        const { volume } = await solid(file(items, 'IFCSWEPTDISKSOLID(#81,0.25,$,$,$)'));
        expect(Math.abs(volume / (2 * Math.PI * Math.PI * 2 * 0.25 * 0.25) - 1)).toBeLessThan(1e-9);
    });

    it('a sharp corner: the two bars mitered where they meet', async () => {
        // An L of legs 2 and 3; mitered, each bar runs to the plane that halves the corner, so the volume is the
        // disk's area times the length (each leg's oblique end gives what the other's takes).
        const items = '#80=IFCCARTESIANPOINT((0.,0.,0.));' + NL + '#81=IFCCARTESIANPOINT((0.,0.,2.));' + NL + '#82=IFCCARTESIANPOINT((3.,0.,2.));' + NL + '#84=IFCPOLYLINE((#80,#81,#82));';
        const { volume, mesh } = await solid(file(items, 'IFCSWEPTDISKSOLID(#84,0.1,$,$,$)'));
        expect(Math.abs(volume / (Math.PI * 0.01 * 5) - 1)).toBeLessThan(1e-9);
        // The two ends are flat, and so is nothing else: the joint is where two round faces meet.
        expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'planar')).toHaveLength(2);
    }, 60_000);

    it('a bar with a sharp corner beside a bend (a hook)', async () => {
        // The stirrup leg, then a sharp turn of 45° along -z... back down: 2 more along (1, 0, -1)/√2.
        const items = `#80=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,0.,2.),(0.29289321881345,0.,2.70710678118655),(1.,0.,3.),(3.,0.,3.),(${3 + Math.SQRT2},0.,${3 - Math.SQRT2})));
#81=IFCINDEXEDPOLYCURVE(#80,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5)),IFCLINEINDEX((5,6))),$);`;
        const { volume } = await solid(file(items, 'IFCSWEPTDISKSOLID(#81,0.1,$,$,$)'));
        expect(Math.abs(volume / (Math.PI * 0.01 * (bentLength + 2)) - 1)).toBeLessThan(1e-9);
    }, 60_000);

    it('a sharp corner right after a bend: mitered by the exact Boolean, the solid closed and valid', async () => {
        // Up 2, a quarter bend of radius 1, then at once 2 along (1, 0, -1)/√2: a 45° corner where the bend ends.
        const items = `#80=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(0.,0.,2.),(0.29289321881345,0.,2.70710678118655),(1.,0.,3.),(${1 + Math.SQRT2},0.,${3 - Math.SQRT2})));
#81=IFCINDEXEDPOLYCURVE(#80,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5))),$);`;
        const { volume } = await solid(file(items, 'IFCSWEPTDISKSOLID(#81,0.1,$,$,$)'));
        // A miter beside a bend trades a sliver of the bend's inside for one of the straight bar's: within r³ of the
        // disk's area times the length.
        expect(Math.abs(volume - Math.PI * 0.01 * (2 + Math.PI / 2 + 2))).toBeLessThan(0.1 ** 3);
    }, 120_000);

    it('a ring with one sharp corner, beside its bend: cut in two where it runs smoothly, then mitered', async () => {
        // Three quarters of a unit circle from (0, 1) round to (1, 0), then straight to (1.5, 1) and back to (0, 1),
        // where the line meets the circle tangentially: the only corner beside the bend is at (1, 0).
        const items = `#80=IFCCARTESIANPOINTLIST3D(((1.,0.,0.),(1.5,1.,0.),(0.,1.,0.),(${-Math.SQRT1_2},${-Math.SQRT1_2},0.)));
#81=IFCINDEXEDPOLYCURVE(#80,(IFCLINEINDEX((1,2,3)),IFCARCINDEX((3,4,1))),$);`;
        const { volume } = await solid(file(items, 'IFCSWEPTDISKSOLID(#81,0.1,$,$,$)'));
        expect(Math.abs(volume - Math.PI * 0.01 * (Math.hypot(0.5, 1) + 1.5 + 1.5 * Math.PI))).toBeLessThan(0.1 ** 3);
    }, 120_000);

    it('refuses a directrix trimmed by its parameters, by name', async () => {
        const read = await readIfcBodies(file(bent, 'IFCSWEPTDISKSOLID(#81,0.1,$,0.5,$)'));
        if (!read.ok) throw new Error(read.message);
        expect(read.stats.refused).toEqual({ 'IfcSweptDiskSolid: a directrix trimmed by StartParam is not read yet': 1 });
        expect(read.elements[0].bodies).toEqual([]);
    });

    it('refuses a bend tighter than the bar, by name', async () => {
        const read = await readIfcBodies(file(bent, 'IFCSWEPTDISKSOLID(#81,1.5,$,$,$)'));
        if (!read.ok) throw new Error(read.message);
        expect(read.elements[0].bodies).toEqual([]);
        expect(read.elements[0].refused).toEqual(['IfcSweptDiskSolid: a bend tighter than the disk']);
    });
});
