/**
 * buildingSMART's normative rules (`ifcRules.ts`), each on two small files:
 * one that keeps the rule, read with no break counted, and one that breaks
 * it, read the way the rule's entry says and counted under its code.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { readIfc } from './ifcReader';
import { IFC_RULES, type IfcRuleCode } from './ifcRules';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** Every element is kept, with no body and the reasons none was read. */
function expectNoBodies(elements: readonly ({ bodies: unknown[]; refused: string[] } | { definitions: unknown[]; refused: string[] })[]): void {
    for (const e of elements) {
        expect('bodies' in e ? e.bodies : e.definitions).toEqual([]);
        expect(e.refused.length).toBeGreaterThan(0);
    }
}

const CONTEXT = `#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
`;
const METRE = `#20=IFCUNITASSIGNMENT((#21));
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
`;

/** A file: its schema, context and unit lines, then `data`. */
function file(data: string, { schema = 'IFC4', context = CONTEXT, units = METRE } = {}): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t.ifc','2026-12-09T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#40=IFCDIRECTION((0.,0.,1.));
${context}${units}${data}ENDSEC;
END-ISO-10303-21;
`);
}

/** A reference to entity `n`, or `$` for none. */
const ref = (n: number | null) => (n === null ? '$' : `#${n}`);

/** An element numbered `id`, its body the items listed, placed by entity `place` (null: none), in context `context`. */
const element = (id: number, items: number[], { place = 30 as number | null, context = 13 as number | null, guid = '1hOSvn6df7F8_7GcBWlRGQ', rep = 'Body', cls = 'IFCBUILDINGELEMENTPROXY' } = {}) => `#${id}=${cls}('${guid}',$,'E${id}',$,$,${ref(place)},#${id + 1},$,$);
#${id + 1}=IFCPRODUCTDEFINITIONSHAPE($,$,(#${id + 2}));
#${id + 2}=IFCSHAPEREPRESENTATION(${ref(context)},'${rep}','SweptSolid',(${items.map((i) => `#${i}`).join(',')}));
`;
const PLACE = `#30=IFCLOCALPLACEMENT($,#11);
`;
/** An extrusion of profile `#profile`, numbered `id`, `depth` high. */
const extrude = (id: number, profile: number, depth = 1) => `#${id}=IFCEXTRUDEDAREASOLID(#${profile},$,#40,${depth}.);
`;
/** A closed polyline profile through `pts` (the first repeated at the end by reference), numbered from `id`. */
function polygon(id: number, pts: [number, number][], { closeByValue = false } = {}): string {
    const lines = pts.map((p, i) => `#${id + 2 + i}=IFCCARTESIANPOINT((${p[0]}.,${p[1]}.));`);
    const refs = pts.map((_, i) => `#${id + 2 + i}`);
    let close = `#${id + 2}`;
    if (closeByValue) { lines.push(`#${id + 2 + pts.length}=IFCCARTESIANPOINT((${pts[0][0]}.,${pts[0][1]}.));`); close = `#${id + 2 + pts.length}`; }
    return `#${id}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#${id + 1});
#${id + 1}=IFCPOLYLINE((${[...refs, close].join(',')}));
${lines.join('\n')}
`;
}
const SQUARE: [number, number][] = [[0, 0], [2, 0], [2, 2], [0, 2]];

/** A faceted cube 0..1 numbered from `id`, as six polyloop faces; `drop` leaves a face out, `lift` raises one corner of the top. */
function cube(id: number, { drop = -1, lift = 0, at = [0, 0, 0] as [number, number, number] } = {}): string {
    const c = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]].map((p) => [p[0] + at[0], p[1] + at[1], p[2] + at[2]]);
    if (lift) c[6][2] += lift;
    const faces = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]].filter((_, i) => i !== drop);
    const out = c.map((p, i) => `#${id + 2 + i}=IFCCARTESIANPOINT((${p.map((x) => `${x}`.includes('.') ? x : `${x}.`).join(',')}));`);
    const fids: string[] = [];
    faces.forEach((f, k) => {
        const n = id + 10 + 3 * k;
        out.push(`#${n}=IFCPOLYLOOP((${f.map((i) => `#${id + 2 + i}`).join(',')}));`, `#${n + 1}=IFCFACEOUTERBOUND(#${n},.T.);`, `#${n + 2}=IFCFACE((#${n + 1}));`);
        fids.push(`#${n + 2}`);
    });
    return `#${id}=IFCFACETEDBREP(#${id + 1});
#${id + 1}=IFCCLOSEDSHELL((${fids.join(',')}));
${out.join('\n')}
`;
}

const rulesOf = (b: Uint8Array) => readIfc(b).stats.rules;

/** Reads `b` into bodies, every body checked by the validator; the total volume. */
async function volume(b: Uint8Array) {
    const r = await readIfcBodies(b);
    if (!r.ok) throw new Error(r.error.message);
    let v = 0;
    for (const e of r.elements) for (const body of e.bodies) {
        expect(validateMesh(meshOf(body.model), '+1', { expectClosed: !body.open })).toEqual([]);
        v += Math.abs(computeMassProperties(meshOf(body.model)).volume ?? NaN);
    }
    return { v, r };
}

/** The rule counted in `b`, and only it. */
function breaks(b: Uint8Array, code: IfcRuleCode) {
    const rules = rulesOf(b);
    expect(Object.keys(rules)).toEqual([code]);
}

const KEEPS = file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, SQUARE));

describe('buildingSMART rules', () => {
    it('a file that keeps every rule counts no break', async () => {
        expect(rulesOf(KEEPS)).toEqual({});
        expect((await volume(KEEPS)).v).toBeCloseTo(4, 9);
    });

    it('every rule says how a break is taken', () => {
        for (const [code, rule] of Object.entries(IFC_RULES)) {
            expect(rule.code).toBe(code);
            expect(rule.taken.length).toBeGreaterThan(20);
        }
    });

    it('IFC101: a release candidate schema is read as its release', async () => {
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, SQUARE), { schema: 'IFC4X3_RC1' });
        breaks(b, 'IFC101');
        expect(rulesOf(file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, SQUARE), { schema: 'IFC4X3_ADD2' }))).toEqual({});
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('GEM051: with no geometric context the element is still read', async () => {
        const data = PLACE + element(50, [60], { context: null }) + extrude(60, 70) + polygon(70, SQUARE);
        const b = new TextDecoder().decode(file(data, { context: '' })).replace('(#10)', '()');
        const bytes = new TextEncoder().encode(b);
        breaks(bytes, 'GEM051');
        expect((await volume(bytes)).v).toBeCloseTo(4, 9);
    });

    it('GEM003: of two body representations with one identifier, the first is read', async () => {
        const two = `#50=IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52,#53));
#52=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#60));
#53=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#61));
`;
        const b = file(PLACE + two + extrude(60, 70) + extrude(61, 70, 3) + polygon(70, SQUARE));
        breaks(b, 'GEM003');
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('MPD001: a mapped representation is read whatever its identifier says', async () => {
        const mapped = (id: string) => `#50=IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#30,#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#13,'Body','MappedRepresentation',(#53));
#53=IFCMAPPEDITEM(#54,#56);
#54=IFCREPRESENTATIONMAP(#11,#55);
#55=IFCSHAPEREPRESENTATION(#13,'${id}','SweptSolid',(#60));
#56=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);
`;
        expect(rulesOf(file(PLACE + mapped('Body') + extrude(60, 70) + polygon(70, SQUARE)))).toEqual({});
        const b = file(PLACE + mapped('Facetation') + extrude(60, 70) + polygon(70, SQUARE));
        breaks(b, 'MPD001');
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('GEM111: a repeated polyline point is dropped', async () => {
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, [[0, 0], [2, 0], [2, 0], [2, 2], [0, 2]]));
        breaks(b, 'GEM111');
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('GEM111: a closing point that repeats the first by value', async () => {
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, SQUARE, { closeByValue: true }));
        breaks(b, 'GEM111');
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('GEM111: a repeated polyloop point in a faceted solid is dropped', async () => {
        const doubled = cube(60).replace(/IFCPOLYLOOP\(\(#62,#65,#64,#63\)\)/, 'IFCPOLYLOOP((#62,#65,#64,#64,#63))');
        expect(doubled).not.toBe(cube(60));
        expect(rulesOf(file(PLACE + element(50, [60]) + cube(60)))).toEqual({});
        const b = file(PLACE + element(50, [60]) + doubled);
        breaks(b, 'GEM111');
        expect((await volume(b)).v).toBeCloseTo(1, 9);
    });

    const indexed = (segments: string, pts: string) => `#70=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#71);
#71=IFCINDEXEDPOLYCURVE(#72,(${segments}),$);
#72=IFCCARTESIANPOINTLIST2D((${pts}));
`;

    it('GEM112: a piece between coincident points of an indexed curve is dropped', async () => {
        const keeps = file(PLACE + element(50, [60]) + extrude(60, 70) + indexed('IFCLINEINDEX((1,2,3,4,1))', '(0.,0.),(2.,0.),(2.,2.),(0.,2.)'));
        expect(rulesOf(keeps)).toEqual({});
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + indexed('IFCLINEINDEX((1,2,3,4,5,1))', '(0.,0.),(2.,0.),(2.,2.),(2.,2.),(0.,2.)'));
        breaks(b, 'GEM112');
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('GEM113: an arc through three points on a line is read as the line', async () => {
        const keeps = file(PLACE + element(50, [60]) + extrude(60, 70) + indexed('IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,1))', '(0.,0.),(2.,0.),(3.,1.),(2.,2.)'));
        expect(rulesOf(keeps)).toEqual({});
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + indexed('IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5,1))', '(0.,0.),(2.,0.),(2.,1.),(2.,2.),(0.,2.)'));
        breaks(b, 'GEM113');
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    it('SWE001: a profile whose boundary crosses itself is refused', async () => {
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, [[0, 0], [2, 2], [2, 0], [0, 2]]));
        const read = readIfc(b);
        expect(read.stats.rules).toEqual({ SWE001: 1 });
        expect(Object.keys(read.stats.refused).join()).toContain('SWE001');
        expectNoBodies(read.elements);
    });

    it('SWE001: a boundary that only touches itself is not a crossing', () => {
        // A square with a notch whose tip touches the far side would pinch; this one stops short.
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, [[0, 0], [4, 0], [4, 4], [2, 1], [0, 4]]));
        expect(rulesOf(b)).toEqual({});
    });

    /** A derived profile of the triangle at 80, its operator's first axis `axis1`, and its second `axis2` where given. */
    const derived = (axis1: string, axis2?: string) => `#70=IFCDERIVEDPROFILEDEF(.AREA.,$,#80,#71,$);
#71=IFCCARTESIANTRANSFORMATIONOPERATOR2D(#72,${axis2 ? '#74' : '$'},#73,$);
#72=IFCDIRECTION((${axis1}));
#73=IFCCARTESIANPOINT((0.,0.));
${axis2 ? `#74=IFCDIRECTION((${axis2}));
` : ''}`;
    const TRIANGLE = polygon(80, [[0, 0], [3, 0], [0, 1]]);

    it('SWE002: a mirror in a derived profile is read, wound the right way', async () => {
        expect(rulesOf(file(PLACE + element(50, [60]) + extrude(60, 70) + derived('0.,1.') + TRIANGLE))).toEqual({});
        // Axis1 (-1, 0) alone turns the profile half round, no mirror; Axis2 (0, 1) against that turn makes it a mirror.
        expect(rulesOf(file(PLACE + element(50, [60]) + extrude(60, 70) + derived('-1.,0.') + TRIANGLE))).toEqual({});
        const bytes = file(PLACE + element(50, [60]) + extrude(60, 70) + derived('-1.,0.', '0.,1.') + TRIANGLE);
        breaks(bytes, 'SWE002');
        expect((await volume(bytes)).v).toBeCloseTo(1.5, 9);
    });

    it('a mirrored profile (IfcMirroredProfileDef) is read, with no break', async () => {
        const b = file(PLACE + element(50, [60]) + extrude(60, 70) + `#70=IFCMIRROREDPROFILEDEF(.AREA.,$,#80,*,$);
` + TRIANGLE);
        expect(rulesOf(b)).toEqual({});
        const { v, r } = await volume(b);
        expect(v).toBeCloseTo(1.5, 9);
        if (!r.ok) throw new Error();
        // Mirrored in the y axis: the triangle lies at x ≤ 0.
        const xs = [...meshOf(r.elements[0].bodies[0].model).vertices.values()].map((p) => p.position.x);
        expect(Math.min(...xs)).toBeCloseTo(-3, 9);
        expect(Math.max(...xs)).toBeCloseTo(0, 9);
    });

    it('GEM001: a faceted solid with a face missing comes in as open faces', async () => {
        const b = file(PLACE + element(50, [60]) + cube(60, { drop: 1 }));
        breaks(b, 'GEM001');
        const r = await readIfcBodies(b);
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements.map((e) => e.bodies.map((x) => x.open))).toEqual([[true]]);
    });

    it('BRP002: a shell of two separate pieces is read as one body of both', async () => {
        const two = cube(60).replace(/IFCCLOSEDSHELL\(\((.*)\)\)/, (_, f) => `IFCCLOSEDSHELL((${f},${cube(100, { at: [3, 0, 0] }).match(/IFCCLOSEDSHELL\(\((.*)\)\)/)![1]}))`);
        const rest = cube(100, { at: [3, 0, 0] }).split('\n').slice(2).join('\n');
        const b = file(PLACE + element(50, [60]) + two + rest);
        expect(rulesOf(b)).toEqual({ BRP002: 1 });
        const { v, r } = await volume(b);
        if (!r.ok) throw new Error();
        expect(r.elements.map((e) => e.bodies.map((x) => x.open))).toEqual([[false]]);
        expect(v).toBeCloseTo(2, 9);
    });

    it('BRP001: a faceted body whose face boundary crosses itself is refused', () => {
        // The top face's corners in bow-tie order: (0,0,1), (1,0,1), (0,1,1), (1,1,1).
        const b = file(PLACE + element(50, [60]) + cube(60).replace('#73=IFCPOLYLOOP((#66,#67,#68,#69))', '#73=IFCPOLYLOOP((#66,#67,#69,#68))'));
        const read = readIfc(b);
        expect(read.stats.rules).toEqual({ BRP001: 1 });
        expect(Object.keys(read.stats.refused).join()).toContain('BRP001');
        expectNoBodies(read.elements);
    });

    it('BRP003: a face that is not flat is read as triangles over its points', async () => {
        const b = file(PLACE + element(50, [60]) + cube(60, { lift: 0.01 }));
        expect(rulesOf(b)).toEqual({ BRP003: 1 });
        // Only the top bends (the sides at the lifted corner stay in x = 1 and y = 1): as two triangles, still one closed solid.
        const { v, r } = await volume(b);
        if (!r.ok) throw new Error();
        expect(r.elements[0].bodies.every((body) => !body.open)).toBe(true);
        expect(v).toBeGreaterThan(1);
        expect(v).toBeLessThan(1.01);
    });

    const aggregate = (relTo: number | null, schema = 'IFC4') => file(`#30=IFCLOCALPLACEMENT($,#11);
#31=IFCLOCALPLACEMENT(${ref(relTo)},#11);
#90=IFCELEMENTASSEMBLY('2hOSvn6df7F8_7GcBWlRGQ',$,'A',$,$,#30,$,$,$,$);
#91=IFCRELAGGREGATES('3hOSvn6df7F8_7GcBWlRGQ',$,$,$,#90,(#50));
` + element(50, [60], { place: 31 }) + extrude(60, 70) + polygon(70, SQUARE), { schema });

    it('OJP001: a part of an element placed other than relative to the element', async () => {
        expect(rulesOf(aggregate(30))).toEqual({});
        breaks(aggregate(null), 'OJP001');
        expect(rulesOf(aggregate(null, 'IFC4X3_ADD2'))).toEqual({});
        expect((await volume(aggregate(null))).v).toBeCloseTo(4, 9);
    });

    it('LOP000: an element with no placement is placed at the origin', async () => {
        const b = file(element(50, [60], { place: null }) + extrude(60, 70) + polygon(70, SQUARE));
        breaks(b, 'LOP000');
        const read = readIfc(b);
        expect(read.elements.length).toBe(1);
        expect((await volume(b)).v).toBeCloseTo(4, 9);
    });

    const conversion = (name: string, factor: string) => `#20=IFCUNITASSIGNMENT((#21));
#21=IFCCONVERSIONBASEDUNIT(#22,.LENGTHUNIT.,'${name}',#23);
#22=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#23=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${factor}),#24);
#24=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
`;

    it('PJS001: a conversion unit off the table is read with the file\'s own factor', () => {
        const body = PLACE + element(50, [60]) + extrude(60, 70) + polygon(70, SQUARE);
        expect(rulesOf(file(body, { units: conversion('FOOT', '0.3048') }))).toEqual({});
        const b = file(body, { units: conversion('foot', '0.3') });
        breaks(b, 'PJS001');
        const read = readIfc(b);
        // 0.3 m is no IR unit: coordinates in meters, scaled by the file's factor.
        expect(read.ir.units.unit).toBe('m');
        const pts = read.ir.definitions[0].shells![0].vertices.flat();
        expect(Math.max(...pts)).toBeCloseTo(0.6, 12);
    });

    it('PJS003: elements that share a GlobalId are both read', async () => {
        const b = file(PLACE + element(50, [60]) + element(53, [60]) + extrude(60, 70) + polygon(70, SQUARE));
        breaks(b, 'PJS003');
        expect(readIfc(b).elements.map((e) => e.step)).toEqual([50, 53]);
        const bad = file(PLACE + element(50, [60], { guid: 'not a guid' }) + extrude(60, 70) + polygon(70, SQUARE));
        breaks(bad, 'PJS003');
    });

    it('IFC102: a deprecated class is still read', async () => {
        const b = file(PLACE + element(50, [60], { cls: 'IFCWALLSTANDARDCASE' }) + extrude(60, 70) + polygon(70, SQUARE));
        expect(rulesOf(b)).toEqual({});
        expect(readIfc(b).elements[0].ifcClass).toBe('IfcWallStandardCase');
    });
});
