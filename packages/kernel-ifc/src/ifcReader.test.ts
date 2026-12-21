import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { kernelQuery } from '@commonplace-technologies/kernel/step-support';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies, type IfcElement } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** Every element is kept, with no body and the reasons none was read. */
function expectNoBodies(elements: readonly ({ readonly bodies: readonly unknown[]; readonly refused: readonly string[] } | { readonly definitions: readonly unknown[]; readonly refused: readonly string[] })[]): void {
    for (const e of elements) {
        expect('bodies' in e ? e.bodies : e.definitions).toEqual([]);
        expect(e.refused.length).toBeGreaterThan(0);
    }
}

const FIXTURE = join(__dirname, '../../../test-models/import/ifc/wall-opening-column.ifc');

/** An IFC4 file in millimeters around `data` (entity lines numbered from 100; entity 13 is the body context, 31 the building story's placement, 40 the +z direction). */
function ifc(data: string, units = "#21=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"): Uint8Array {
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
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
${units}
#31=IFCLOCALPLACEMENT($,#11);
#40=IFCDIRECTION((0.,0.,1.));
${data}
ENDSEC;
END-ISO-10303-21;
`);
}

/** An element (entity 100) whose body is the items `items` (a list of refs), at the building story's placement. */
const element = (type: string, items: string, extra = '') => `#100=${type}('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#31,#101,$${extra});
#101=IFCPRODUCTDEFINITIONSHAPE($,$,(#102));
#102=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(${items}));`;

/** A reference to entity `n`. */
const ref = (n: number) => `#${n}`;

const volumeOf = (e: IfcElement) => e.bodies.reduce((v, b) => v + (computeMassProperties(meshOf(b.model)).volume ?? NaN), 0);

async function readOk(bytes: Uint8Array) {
    const read = await readIfcBodies(bytes);
    if (!read.ok) throw new Error(`${read.error.code}: ${read.error.message}`);
    for (const e of read.elements) for (const b of e.bodies) {
        expect(validateMesh(meshOf(b.model), '+1', { expectClosed: !b.open }), `${e.ifcClass} ${e.name}`).toEqual([]);
    }
    return read;
}

describe('readIfcBodies: an IFC file as kernel bodies, element by element', () => {
    it('reads a wall with its opening cut, its window, a round column and a slab with a round end and a round hole, all exact', async () => {
        const read = await readOk(new Uint8Array(readFileSync(FIXTURE)));
        expect(read.schema).toBe('IFC4');
        expect(read.unit).toBe('mm');
        const by = new Map(read.elements.map((e) => [e.ifcClass, e]));
        expect([...by.keys()].sort()).toEqual(['IfcColumn', 'IfcSlab', 'IfcWall', 'IfcWindow']);
        for (const e of read.elements) expect(e.bodies.every((b) => !b.open)).toBe(true);
        // 4 × 0.2 × 3, less the opening's 1 × 0.2 × 2.1.
        expect(volumeOf(by.get('IfcWall')!)).toBeCloseTo(2.4 - 0.42, 9);
        expect(by.get('IfcWall')!.cuts).toEqual({ made: 1, refused: 0 });
        expect(volumeOf(by.get('IfcWindow')!)).toBeCloseTo(0.105, 9);
        // A cylinder, not a prism: the circle's own area to the precision of the arithmetic.
        expect(volumeOf(by.get('IfcColumn')!)).toBeCloseTo(Math.PI * 0.15 ** 2 * 3, 9);
        // 6 × 3 and a half disc of radius 1.5, less a disc of radius 0.3; 0.2 thick.
        expect(volumeOf(by.get('IfcSlab')!)).toBeCloseTo((18 + Math.PI * 1.5 ** 2 / 2 - Math.PI * 0.09) * 0.2, 9);
        // The column stands where its placement puts it, in meters.
        expect(by.get('IfcColumn')!.bodies[0].matrix.slice(12, 15)).toEqual([5, 0, 0]);
        expect(by.get('IfcSlab')!.bodies[0].matrix.slice(12, 15)).toEqual([-0.5, -1.5, -0.2]);
        // Its wall is the kernel's curved face, not facets.
        const column = kernelQuery(meshOf(by.get('IfcColumn')!.bodies[0].model));
        expect(column.counts().faceCount).toBe(3);
        expect(read.stats.extrusionArcs).toBe(2);
        expect(read.stats.skipped).toEqual({ IfcOpeningElement: 1 });
        expect(read.cuts.made).toBe(1);
    });

    it('refuses a file that is not ISO 10303-21 as unreadable', async () => {
        const read = await readIfcBodies(new TextEncoder().encode('not an IFC file'));
        expect(read.ok).toBe(false);
        if (!read.ok) expect(read.error.code).toBe('unreadable');
    });

    it('cuts a half-space clipping, and a clipping of a clipping', async () => {
        // A 1000 cube clipped by the plane z = 600 (normal +z, the material above), then by x = 800.
        const read = await readOk(ifc(`${element('IFCWALL', ref(120), ',.STANDARD.')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,1000.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,500.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);
#114=IFCPLANE(#115);
#115=IFCAXIS2PLACEMENT3D(#116,#40,$);
#116=IFCCARTESIANPOINT((0.,0.,600.));
#117=IFCHALFSPACESOLID(#114,.F.);
#118=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#113,#117);
#119=IFCPLANE(#121);
#121=IFCAXIS2PLACEMENT3D(#122,#123,$);
#122=IFCCARTESIANPOINT((800.,0.,0.));
#123=IFCDIRECTION((1.,0.,0.));
#124=IFCHALFSPACESOLID(#119,.F.);
#120=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#118,#124);`));
        expect(read.stats.clippings).toBe(2);
        expect(read.cuts.made).toBe(2);
        expect(volumeOf(read.elements[0])).toBeCloseTo(0.8 * 1 * 0.6, 9);
    });

    it('reads a faceted B-rep with a void: the void\'s solid cut from the outer one', async () => {
        // A 1000 cube with a 200 cube hollow in its middle; the void's faces turned in, as the standard has them.
        const cube = (n: number, lo: number, hi: number, inward: boolean) => {
            const p = (k: number, x: number, y: number, z: number) => `${ref(n + k)}=IFCCARTESIANPOINT((${x}.,${y}.,${z}.));`;
            const pts = [[lo, lo, lo], [hi, lo, lo], [hi, hi, lo], [lo, hi, lo], [lo, lo, hi], [hi, lo, hi], [hi, hi, hi], [lo, hi, hi]].map((c, k) => p(k, c[0], c[1], c[2]));
            const quads = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]].map((q) => (inward ? [...q].reverse() : q));
            const faces = quads.map((q, k) => `${ref(n + 10 + k)}=IFCFACE((${ref(n + 20 + k)}));\n${ref(n + 20 + k)}=IFCFACEOUTERBOUND(${ref(n + 30 + k)},.T.);\n${ref(n + 30 + k)}=IFCPOLYLOOP((${q.map((i) => ref(n + i)).join(',')}));`);
            return [...pts, ...faces, `${ref(n + 40)}=IFCCLOSEDSHELL((${quads.map((_, k) => ref(n + 10 + k)).join(',')}));`].join('\n');
        };
        const read = await readOk(ifc(`${element('IFCWALL', ref(110), ',.STANDARD.')}
#110=IFCFACETEDBREPWITHVOIDS(#240,(#340));
${cube(200, 0, 1000, false)}
${cube(300, 400, 600, true)}`));
        expect(read.cuts.made).toBe(1);
        expect(volumeOf(read.elements[0])).toBeCloseTo(1 - 0.008, 9);
    });

    it('reads a Boolean union and intersection by the exact Boolean', async () => {
        // Two 1000 cubes, the second moved 500 along x: their union 1.5, their intersection 0.5.
        const two = (op: string) => ifc(`${element('IFCWALL', ref(120), ',.STANDARD.')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,1000.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,500.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);
#114=IFCRECTANGLEPROFILEDEF(.AREA.,$,#115,1000.,1000.);
#115=IFCAXIS2PLACEMENT2D(#116,$);
#116=IFCCARTESIANPOINT((1000.,500.));
#117=IFCEXTRUDEDAREASOLID(#114,$,#40,1000.);
#120=IFCBOOLEANRESULT(.${op}.,#113,#117);`);
        const union = await readOk(two('UNION'));
        expect(union.cuts.made).toBe(1);
        expect(volumeOf(union.elements[0])).toBeCloseTo(1.5, 9);
        const both = await readOk(two('INTERSECTION'));
        expect(both.cuts.made).toBe(1);
        expect(volumeOf(both.elements[0])).toBeCloseTo(0.5, 9);
    });

    it('reads a boxed half-space as its half-space: the enclosure only bounds where it is evaluated', async () => {
        // The cube above z = 600 cut away; the enclosure (a small box off to one side) changes nothing.
        const read = await readOk(ifc(`${element('IFCWALL', ref(120), ',.STANDARD.')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,1000.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,500.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);
#114=IFCPLANE(#115);
#115=IFCAXIS2PLACEMENT3D(#116,#40,$);
#116=IFCCARTESIANPOINT((0.,0.,600.));
#117=IFCBOXEDHALFSPACE(#114,.F.,#118);
#118=IFCBOUNDINGBOX(#119,10.,10.,10.);
#119=IFCCARTESIANPOINT((5000.,5000.,0.));
#120=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#113,#117);`));
        expect(read.cuts.made).toBe(1);
        expect(volumeOf(read.elements[0])).toBeCloseTo(0.6, 9);
    });

    it('reads a polygonal bounded half-space as the prism of its boundary on the material side', async () => {
        // The cube's corner x > 500, y > 500 cut away above z = 700.
        const read = await readOk(ifc(`${element('IFCWALL', ref(120), ',.STANDARD.')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,1000.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,500.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);
#114=IFCPLANE(#115);
#115=IFCAXIS2PLACEMENT3D(#116,#40,$);
#116=IFCCARTESIANPOINT((0.,0.,700.));
#117=IFCPOLYGONALBOUNDEDHALFSPACE(#114,.F.,#11,#118);
#118=IFCPOLYLINE((#130,#131,#132,#133,#130));
#130=IFCCARTESIANPOINT((500.,500.));
#131=IFCCARTESIANPOINT((2000.,500.));
#132=IFCCARTESIANPOINT((2000.,2000.));
#133=IFCCARTESIANPOINT((500.,2000.));
#120=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#113,#117);`));
        expect(read.cuts.made).toBe(1);
        expect(volumeOf(read.elements[0])).toBeCloseTo(1 - 0.25 * 0.3, 9);
    });

    it('cuts two clippings that meet only at an edge together with the next one', async () => {
        // Two opposite quarters of the cube cut away above z = 500 leave two posts that touch along
        // x = y = 500 alone; the third quarter takes one away, so the second cut is held and made with the third.
        const quarter = (id: number, x: number, y: number) => `#${id}=IFCPOLYGONALBOUNDEDHALFSPACE(#114,.F.,#11,#${id + 1});
#${id + 1}=IFCPOLYLINE((#${id + 2},#${id + 3},#${id + 4},#${id + 5},#${id + 2}));
#${id + 2}=IFCCARTESIANPOINT((${x - 500}.,${y - 500}.));
#${id + 3}=IFCCARTESIANPOINT((${x + 500}.,${y - 500}.));
#${id + 4}=IFCCARTESIANPOINT((${x + 500}.,${y + 500}.));
#${id + 5}=IFCCARTESIANPOINT((${x - 500}.,${y + 500}.));`;
        const read = await readOk(ifc(`${element('IFCWALL', ref(122), ',.STANDARD.')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,1000.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,500.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);
#114=IFCPLANE(#115);
#115=IFCAXIS2PLACEMENT3D(#116,#40,$);
#116=IFCCARTESIANPOINT((0.,0.,500.));
${quarter(130, 0, 0)}
${quarter(140, 1000, 1000)}
${quarter(150, 1000, 0)}
#120=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#113,#130);
#121=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#120,#140);
#122=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#121,#150);`));
        expect(read.cuts).toMatchObject({ made: 3, refused: {} });
        expect(volumeOf(read.elements[0])).toBeCloseTo(0.5 + 0.125, 9);
    });

    it('reads a three-point arc of an indexed poly curve exactly', async () => {
        // A 2000 × 1000 rectangle whose right side bulges out as a half circle of radius 500.
        const read = await readOk(ifc(`${element('IFCSLAB', ref(113), ',.FLOOR.')}
#110=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#111);
#111=IFCINDEXEDPOLYCURVE(#112,(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5,1))),.F.);
#112=IFCCARTESIANPOINTLIST2D(((0.,0.),(2000.,0.),(2500.,500.),(2000.,1000.),(0.,1000.)));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,100.);`));
        expect(read.stats.extrusionArcs).toBe(1);
        expect(volumeOf(read.elements[0])).toBeCloseTo((2 + Math.PI * 0.25 / 2) * 0.1, 9);
    });

    it('reads a faceted B-rep as one closed shell, whatever way its faces are wound, in feet', async () => {
        // A unit cube in feet, two of its faces written the other way round.
        const read = await readOk(ifc(`${element('IFCBUILDINGELEMENTPROXY', ref(110), ',$')}
#110=IFCFACETEDBREP(#111);
#111=IFCCLOSEDSHELL((#120,#121,#122,#123,#124,#125));
#130=IFCCARTESIANPOINT((0.,0.,0.));
#131=IFCCARTESIANPOINT((1.,0.,0.));
#132=IFCCARTESIANPOINT((1.,1.,0.));
#133=IFCCARTESIANPOINT((0.,1.,0.));
#134=IFCCARTESIANPOINT((0.,0.,1.));
#135=IFCCARTESIANPOINT((1.,0.,1.));
#136=IFCCARTESIANPOINT((1.,1.,1.));
#137=IFCCARTESIANPOINT((0.,1.,1.));
#140=IFCPOLYLOOP((#130,#133,#132,#131));
#141=IFCPOLYLOOP((#134,#135,#136,#137));
#142=IFCPOLYLOOP((#130,#131,#135,#134));
#143=IFCPOLYLOOP((#131,#132,#136,#135));
#144=IFCPOLYLOOP((#136,#132,#133,#137));
#145=IFCPOLYLOOP((#130,#134,#137,#133));
#150=IFCFACEOUTERBOUND(#140,.T.);
#151=IFCFACEOUTERBOUND(#141,.T.);
#152=IFCFACEOUTERBOUND(#142,.T.);
#153=IFCFACEOUTERBOUND(#143,.T.);
#154=IFCFACEOUTERBOUND(#144,.T.);
#155=IFCFACEOUTERBOUND(#145,.F.);
#120=IFCFACE((#150));
#121=IFCFACE((#151));
#122=IFCFACE((#152));
#123=IFCFACE((#153));
#124=IFCFACE((#154));
#125=IFCFACE((#155));`, `#21=IFCCONVERSIONBASEDUNIT(#22,.LENGTHUNIT.,'FOOT',#23);
#22=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#23=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#24);
#24=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`));
        expect(read.unit).toBe('ft');
        const body = read.elements[0].bodies[0];
        expect(body.open).toBe(false);
        expect(computeMassProperties(meshOf(body.model)).volume).toBeCloseTo(0.3048 ** 3, 12);
        expect(kernelQuery(meshOf(body.model)).counts().faceCount).toBe(6);
    });

    it('places a mapped item through a mirroring operator and keeps it facing out', async () => {
        // A 1000 × 500 × 300 box mapped through a mirror in y.
        const read = await readOk(ifc(`${element('IFCFURNITURE', ref(120), ',$')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,500.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,250.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,300.);
#114=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#113));
#115=IFCREPRESENTATIONMAP(#11,#114);
#116=IFCDIRECTION((0.,-1.,0.));
#117=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,#116,#12,$,$);
#120=IFCMAPPEDITEM(#115,#117);`));
        const body = read.elements[0].bodies[0];
        expect(computeMassProperties(meshOf(body.model)).volume).toBeCloseTo(0.15, 9);
        const box = meshOf(body.model).boundingBox()!;
        expect(box.min.y).toBeCloseTo(-0.5, 9);
        expect(box.max.y).toBeCloseTo(0, 9);
    });

    it('leaves out a body it does not read, with the entity and the reason', async () => {
        const read = await readIfcBodies(ifc(`${element('IFCMEMBER', ref(110), ',$')}
#110=IFCSECTIONEDSPINE($,(),());`));
        if (!read.ok) throw new Error(read.error.message);
        expectNoBodies(read.elements);
        expect(read.stats.refused).toEqual({ 'IfcSectionedSpine: this body kind is not read yet': 1 });
    });

    it('cuts an opening in an element through the parts it aggregates, as in an elemented wall', async () => {
        // Wall 90 has no body; its part, a 1000 x 200 x 1000 panel, is aggregated by it; the opening voids the wall.
        const read = await readOk(ifc(`#90=IFCWALL('2ucZRLBGP4uxZW$9i1VAZ8',$,'W',$,$,#31,$,$,$);
${element('IFCBUILDINGELEMENTPART', ref(113), ',$')}
#91=IFCRELAGGREGATES('1fzLvTCX14ZPMFC2C3x$Zm',$,$,$,#90,(#100));
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,#111,1000.,200.);
#111=IFCAXIS2PLACEMENT2D(#112,$);
#112=IFCCARTESIANPOINT((500.,100.));
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);
#120=IFCOPENINGELEMENT('04TbpZcR19gve3AHcfQNmN',$,$,$,$,#121,#122,$,.OPENING.);
#121=IFCLOCALPLACEMENT(#31,#123);
#123=IFCAXIS2PLACEMENT3D(#124,$,$);
#124=IFCCARTESIANPOINT((250.,-100.,250.));
#122=IFCPRODUCTDEFINITIONSHAPE($,$,(#125));
#125=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#126));
#126=IFCEXTRUDEDAREASOLID(#127,$,#40,500.);
#127=IFCRECTANGLEPROFILEDEF(.AREA.,$,#128,500.,400.);
#128=IFCAXIS2PLACEMENT2D(#129,$);
#129=IFCCARTESIANPOINT((250.,200.));
#130=IFCRELVOIDSELEMENT('0PPCo0_gPA7wruqoSJRqNB',$,$,$,#90,#120);`));
        expect(read.elements.map((e) => e.ifcClass)).toEqual(['IfcBuildingElementPart']);
        expect(volumeOf(read.elements[0])).toBeCloseTo(0.2 - 0.5 * 0.5 * 0.2, 9);
    });

    it('cuts an opening of overlapping solids (a through box and two reveals) with the exact Boolean, one solid at a time', async () => {
        // A wall 1720 x 120 x 3350 (y from -120 to 0); its opening is a box 900 wide through it and two thin
        // reveal slabs, wider than the box, that only touch the wall's faces: three overlapping solids, one opening.
        const rect = (n: number, cx: number, cy: number, w: number, d: number) => `${ref(n)}=IFCEXTRUDEDAREASOLID(${ref(n + 1)},$,#40,2100.);
${ref(n + 1)}=IFCRECTANGLEPROFILEDEF(.AREA.,$,${ref(n + 2)},${w}.,${d}.);
${ref(n + 2)}=IFCAXIS2PLACEMENT2D(${ref(n + 3)},$);
${ref(n + 3)}=IFCCARTESIANPOINT((${cx}.,${cy}.));`;
        const read = await readOk(ifc(`${element('IFCWALL', ref(110), ',$')}
#110=IFCEXTRUDEDAREASOLID(#111,$,#40,3350.);
#111=IFCRECTANGLEPROFILEDEF(.AREA.,$,#112,1720.,120.);
#112=IFCAXIS2PLACEMENT2D(#113,$);
#113=IFCCARTESIANPOINT((860.,-60.));
#120=IFCOPENINGELEMENT('04TbpZcR19gve3AHcfQNmN',$,$,$,$,#31,#122,$,.OPENING.);
#122=IFCPRODUCTDEFINITIONSHAPE($,$,(#125));
#125=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#140,#150,#160));
${rect(140, 570, -60, 900, 360)}
${rect(150, 570, 60, 974, 120)}
${rect(160, 570, -180, 974, 120)}
#130=IFCRELVOIDSELEMENT('0PPCo0_gPA7wruqoSJRqNB',$,$,$,#100,#120);`));
        expect(read.cuts).toMatchObject({ made: 1, missed: 0, refused: {}, bsp: 0 });
        expect(read.elements[0].cuts).toEqual({ made: 1, refused: 0 });
        expect(meshOf(read.elements[0].bodies[0].model).faces.size).toBe(10);
        expect(volumeOf(read.elements[0])).toBeCloseTo(1.72 * 0.12 * 3.35 - 0.9 * 0.12 * 2.1, 7);
    });

    it('reads a triangulated face set written before IFC4 Addendum 1, whose fifth attribute is NormalIndex', async () => {
        // A unit tetrahedron in meters; the fifth attribute holds index triples, not PnIndex.
        const read = await readOk(ifc(`${element('IFCBUILDINGELEMENTPROXY', ref(110), ',$')}
#110=IFCTRIANGULATEDFACESET(#111,$,.T.,((1,3,2),(1,2,4),(2,3,4),(3,1,4)),((1,1,1),(1,1,1),(1,1,1),(1,1,1)));
#111=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1000.,0.,0.),(0.,1000.,0.),(0.,0.,1000.)));`));
        expect(read.stats.refused).toEqual({});
        expect(volumeOf(read.elements[0])).toBeCloseTo(1 / 6, 9);
    });

    it('reads a terrain tens of kilometers across (an IFC 4.3 site runs that far)', async () => {
        // A tetrahedron 30 km on a side, in meters: past the 10 km the other importers take as a unit mistake.
        const read = await readOk(ifc(`${element('IFCBUILDINGELEMENTPROXY', ref(110), ',$')}
#110=IFCTRIANGULATEDFACESET(#111,$,.T.,((1,3,2),(1,2,4),(2,3,4),(3,1,4)),$);
#111=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(30000.,0.,0.),(0.,30000.,0.),(0.,0.,30000.)));`, '#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);'));
        expect(read.stats.refused).toEqual({});
        expect(volumeOf(read.elements[0]) / (30000 ** 3 / 6)).toBeCloseTo(1, 9);
    });

    it('finds an element whose class comes first in the file as a part with no placement of its own', async () => {
        // Entity 90 is a member with no placement or shape (a part a type aggregates); entity 100 is placed.
        const read = await readOk(ifc(`#90=IFCMEMBER('0a_4mEHnHCmQlwrbwchCWn',$,'Part',$,$,$,$,$,.PLATE.);
${element('IFCMEMBER', ref(113), ',.PLATE.')}
#110=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,100.,200.);
#113=IFCEXTRUDEDAREASOLID(#110,$,#40,1000.);`));
        expect(read.elements.map((e) => e.ifcClass)).toEqual(['IfcMember']);
        expect(volumeOf(read.elements[0])).toBeCloseTo(0.02, 9);
    });
});
