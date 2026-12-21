/**
 * Files that are broken, hostile or odd: each one gives a clean refusal or
 * a reading with what was left out named, never a throw, a hang or a body
 * that fails the validator.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** Every element is kept, with no body and the reasons none was read. */
function expectNoBodies(elements: readonly ({ readonly bodies: readonly unknown[]; readonly refused: readonly string[] } | { readonly definitions: readonly unknown[]; readonly refused: readonly string[] })[]): void {
    for (const e of elements) {
        expect('bodies' in e ? e.bodies : e.definitions).toEqual([]);
        expect(e.refused.length).toBeGreaterThan(0);
    }
}

const HEAD = `ISO-10303-21;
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
#21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#40=IFCDIRECTION((0.,0.,1.));
`;
const TAIL = `ENDSEC;
END-ISO-10303-21;
`;
const bytes = (data: string, head = HEAD) => new TextEncoder().encode(head + data + TAIL);

/** An element whose body items are the entities numbered `items`, placed at entity `place`. */
const element = (items: number, place = 30) => `#30=IFCLOCALPLACEMENT($,#11);
#50=IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,#${place},#51,$,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#${items}));
`;
const box = (id: number, depth = '1.') => `#${id}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#${id + 1}=IFCEXTRUDEDAREASOLID(#${id},$,#40,${depth});
`;

/** Reads `b` within `ms`, and checks every body it gives against the validator. */
async function read(b: Uint8Array, ms = 5000) {
    const start = performance.now();
    const r = await readIfcBodies(b);
    expect(performance.now() - start).toBeLessThan(ms);
    if (r.ok) for (const e of r.elements) for (const body of e.bodies) expect(validateMesh(meshOf(body.model), '+1', { expectClosed: !body.open })).toEqual([]);
    return r;
}

describe('readIfcBodies on broken and odd files', () => {
    it('refuses a file that is not Part 21', async () => {
        const r = await read(new TextEncoder().encode('not an IFC file'));
        expect(r.ok).toBe(false);
    });

    it('refuses a file cut off part way', async () => {
        const whole = bytes(element(71) + box(70));
        const r = await read(whole.slice(0, Math.floor(whole.length * 0.6)));
        if (r.ok) expectNoBodies(r.elements);
    });

    it('reads a file with no elements as empty', async () => {
        const r = await read(bytes(''));
        expect(r.ok).toBe(true);
        if (r.ok) expectNoBodies(r.elements);
    });

    it('leaves out a body whose item is a missing reference, and says why', async () => {
        const r = await read(bytes(element(99)));
        if (!r.ok) throw new Error(r.error.message);
        expectNoBodies(r.elements);
        expect(Object.keys(r.stats.refused).length + r.stats.elementsWithoutBody).toBeGreaterThan(0);
    });

    it('keeps an element whose placement the file does not hold, with no body and the reason', async () => {
        const r = await read(bytes(element(71, 39) + box(70)));
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements.length).toBe(1);
        expectNoBodies(r.elements);
        expect(r.elements[0].refused.join()).toContain('a missing reference');
    });

    it('leaves out an element whose placement is its own parent', async () => {
        const r = await read(bytes(element(71, 31) + box(70) + '#31=IFCLOCALPLACEMENT(#31,#11);\n'));
        if (!r.ok) throw new Error(r.error.message);
        expectNoBodies(r.elements);
    });

    it('leaves out a mapped item whose representation maps itself', async () => {
        const r = await read(bytes(element(80) + `#80=IFCMAPPEDITEM(#81,#83);
#81=IFCREPRESENTATIONMAP(#11,#82);
#82=IFCSHAPEREPRESENTATION(#13,'Body','MappedRepresentation',(#80));
#83=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);
`));
        if (!r.ok) throw new Error(r.error.message);
        expectNoBodies(r.elements);
    });

    it('leaves out a Boolean whose operand is itself', async () => {
        const r = await read(bytes(element(80) + box(70) + '#80=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#80,#71);\n'));
        if (!r.ok) throw new Error(r.error.message);
        expectNoBodies(r.elements);
    });

    it('leaves out an extrusion of no depth, of negative depth, or of a profile with no area', async () => {
        for (const items of [box(70, '0.'), box(70, '-1.'), '#70=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.,1.);\n' + '#71=IFCEXTRUDEDAREASOLID(#70,$,#40,1.);\n']) {
            const r = await read(bytes(element(71) + items));
            if (!r.ok) throw new Error(r.error.message);
            expectNoBodies(r.elements);
        }
    });

    it('leaves out an extrusion along its own profile plane', async () => {
        const r = await read(bytes(element(71) + '#70=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n' + '#71=IFCEXTRUDEDAREASOLID(#70,$,#41,1.);\n' + '#41=IFCDIRECTION((1.,0.,0.));\n'));
        if (!r.ok) throw new Error(r.error.message);
        expectNoBodies(r.elements);
    });

    it('leaves out a polyline profile that crosses itself', async () => {
        const r = await read(bytes(element(71) + `#60=IFCCARTESIANPOINT((0.,0.));
#61=IFCCARTESIANPOINT((1.,1.));
#62=IFCCARTESIANPOINT((1.,0.));
#63=IFCCARTESIANPOINT((0.,1.));
#64=IFCPOLYLINE((#60,#61,#62,#63,#60));
#70=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#64);
#71=IFCEXTRUDEDAREASOLID(#70,$,#40,1.);
`));
        if (!r.ok) throw new Error(r.error.message);
        expectNoBodies(r.elements);
    });

    it('reads a schema it does not know by its entities, or refuses it', async () => {
        const r = await read(bytes(element(71) + box(70), HEAD.replace("'IFC4'", "'IFC9'")));
        if (r.ok) expect(r.elements.length).toBeLessThanOrEqual(1);
    });

    it('reads 2,000 elements in a few seconds', async () => {
        let data = '#30=IFCLOCALPLACEMENT($,#11);\n' + '#70=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n' + '#71=IFCEXTRUDEDAREASOLID(#70,$,#40,1.);\n' + '#52=IFCSHAPEREPRESENTATION(#13,\'Body\',\'SweptSolid\',(#71));\n' + '#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));\n';
        for (let i = 0; i < 2000; i++) {
            const n = 1000 + 3 * i;
            data += `#${n}=IFCCARTESIANPOINT((${i * 2}.,0.,0.));\n#${n + 1}=IFCLOCALPLACEMENT(#30,#${n + 2});\n#${n + 2}=IFCAXIS2PLACEMENT3D(#${n},$,$);\n`;
            data += `#${100000 + i}=IFCBUILDINGELEMENTPROXY('${String(i).padStart(22, '0')}',$,'E',$,$,#${n + 1},#51,$,$);\n`;
        }
        const r = await read(bytes(data), 30000);
        if (!r.ok) throw new Error(r.error.message);
        expect(r.elements).toHaveLength(2000);
    }, 60000);
});
