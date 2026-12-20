import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { readStepFile } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { IfcDocument, writeReal, writeString } from './ifcDocument';

const FIXTURE = join(__dirname, '../../../test-models/import/ifc/wall-opening-column.ifc');

/** An entity reference, written from its number. */
const ref = (n: number) => `#${n}`;

/** A file of `schema` around `data`. */
function file(data: string, schema = 'IFC4'): string {
    return `ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView_V1.2]'),'2;1');
FILE_NAME('doc.ifc','2026-12-10T00:00:00',('A. Author','B. Author'),('An Office'),'pre 1.0','origin 2.0','none');
FILE_SCHEMA(('${schema}'));
ENDSEC;
DATA;
${data}
ENDSEC;
END-ISO-10303-21;
`;
}

const docOf = (text: string) => new IfcDocument(readStepFile(text));

/** Entity lines of a file, counted from its text alone (not by the parser under test). */
const entityLines = (text: string) => (text.match(/^\s*#\d+\s*=/gm) ?? []).length;

/**
 * A wall of type W, in story S of building B on site X of project P,
 * with property sets, quantities, a layered material, a classification,
 * and what its type carries. Entity numbers are the test's own.
 */
const WALL = (schema: 'IFC4' | 'IFC2X3') => [
    `${ref(1)}=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,$,$);`,
    `${ref(2)}=IFCSITE('1YvctVUKr0kugbFTf53O9L',$,'X',$,$,$,$,$,.ELEMENT.,$,$,$,$,$);`,
    `${ref(3)}=IFCBUILDING('2YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);`,
    `${ref(4)}=IFCBUILDINGSTOREY('3YvctVUKr0kugbFTf53O9L',$,'S',$,$,$,$,$,.ELEMENT.,0.);`,
    `${ref(5)}=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa1',$,$,$,${ref(1)},(${ref(2)}));`,
    `${ref(6)}=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa2',$,$,$,${ref(2)},(${ref(3)}));`,
    `${ref(7)}=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa3',$,$,$,${ref(3)},(${ref(4)}));`,
    `${ref(10)}=IFCWALL('1hOSvn6df7F8_7GcBWlRGQ',$,'Wall',$,$,$,$,$${schema === 'IFC4' ? ',.STANDARD.' : ''});`,
    `${ref(11)}=IFCRELCONTAINEDINSPATIALSTRUCTURE('0aaaaaaaaaaaaaaaaaaaa4',$,$,$,(${ref(10)}),${ref(4)});`,
    // Its own property set: every kind of property.
    `${ref(20)}=IFCPROPERTYSINGLEVALUE('IsExternal',$,IFCBOOLEAN(.T.),$);`,
    `${ref(21)}=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(200.),${ref(29)});`,
    `${ref(22)}=IFCPROPERTYENUMERATEDVALUE('Status',$,(IFCLABEL('New'),IFCLABEL('Kept')),$);`,
    `${ref(23)}=IFCPROPERTYLISTVALUE('Grid',$,(IFCLABEL('A'),IFCLABEL('B')),$);`,
    `${ref(24)}=IFCPROPERTYBOUNDEDVALUE('Range',$,IFCREAL(9.),IFCREAL(1.),$${schema === 'IFC4' ? ',IFCREAL(5.)' : ''});`,
    `${ref(25)}=IFCCOMPLEXPROPERTY('Layer',$,'Usage',(${ref(26)}));`,
    `${ref(26)}=IFCPROPERTYSINGLEVALUE('Note',$,IFCTEXT('It''s fine \\\\ ok'),$);`,
    `${ref(27)}=IFCPROPERTYSINGLEVALUE('Unknown',$,IFCLOGICAL(.U.),$);`,
    `${ref(29)}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`,
    `${ref(30)}=IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbb1',$,'Pset_WallCommon',$,(${ref(20)},${ref(21)},${ref(22)},${ref(23)},${ref(24)},${ref(25)},${ref(27)}));`,
    `${ref(31)}=IFCRELDEFINESBYPROPERTIES('0aaaaaaaaaaaaaaaaaaaa5',$,$,$,(${ref(10)}),${ref(30)});`,
    // Its quantities.
    `${ref(40)}=IFCQUANTITYLENGTH('Length',$,$,4000.${schema === 'IFC4' ? ',$' : ''});`,
    `${ref(41)}=IFCQUANTITYVOLUME('NetVolume',$,$,2.4${schema === 'IFC4' ? ',$' : ''});`,
    `${ref(42)}=IFCQUANTITYCOUNT('Panes',$,$,3${schema === 'IFC4' ? ',$' : ''});`,
    `${ref(43)}=IFCELEMENTQUANTITY('0bbbbbbbbbbbbbbbbbbbb2',$,'Qto_WallBaseQuantities',$,'Gross',(${ref(40)},${ref(41)},${ref(42)}));`,
    `${ref(44)}=IFCRELDEFINESBYPROPERTIES('0aaaaaaaaaaaaaaaaaaaa6',$,$,$,(${ref(10)}),${ref(43)});`,
    // Its material: a layer set through a usage.
    `${ref(50)}=IFCMATERIAL('Concrete'${schema === 'IFC4' ? ",$,'Structure'" : ''});`,
    `${ref(51)}=IFCMATERIAL('Plaster'${schema === 'IFC4' ? ',$,$' : ''});`,
    `${ref(52)}=IFCMATERIALLAYER(${ref(50)},180.,$${schema === 'IFC4' ? ",'Core',$,$,$" : ''});`,
    `${ref(53)}=IFCMATERIALLAYER(${ref(51)},20.,$${schema === 'IFC4' ? ",'Finish',$,$,$" : ''});`,
    `${ref(54)}=IFCMATERIALLAYERSET((${ref(52)},${ref(53)}),'Wall 200'${schema === 'IFC4' ? ',$' : ''});`,
    `${ref(55)}=IFCMATERIALLAYERSETUSAGE(${ref(54)},.AXIS2.,.POSITIVE.,0.${schema === 'IFC4' ? ',$' : ''});`,
    `${ref(56)}=IFCRELASSOCIATESMATERIAL('0aaaaaaaaaaaaaaaaaaaa7',$,$,$,(${ref(10)}),${ref(55)});`,
    // Its classification.
    `${ref(60)}=IFCCLASSIFICATION('CSI','2020',$,'Uniclass',$,$,$);`,
    `${ref(61)}=IFCCLASSIFICATIONREFERENCE('https://example.org/EF_25_10','EF_25_10','Walls',${ref(60)}${schema === 'IFC4' ? ',$,$' : ''});`,
    `${ref(62)}=IFCRELASSOCIATESCLASSIFICATION('0aaaaaaaaaaaaaaaaaaaa8',$,$,$,(${ref(10)}),${ref(61)});`,
    // Its type, with a property set and a material of its own.
    `${ref(70)}=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('REI60'),$);`,
    `${ref(71)}=IFCPROPERTYSET('0bbbbbbbbbbbbbbbbbbbb3',$,'Pset_WallTypeCommon',$,(${ref(70)}));`,
    `${ref(72)}=IFCWALLTYPE('0ccccccccccccccccccccc',$,'W',$,$,(${ref(71)}),$,$,$,.STANDARD.);`,
    `${ref(73)}=IFCRELDEFINESBYTYPE('0aaaaaaaaaaaaaaaaaaaa9',$,$,$,(${ref(10)}),${ref(72)});`,
    `${ref(74)}=IFCRELASSOCIATESMATERIAL('0aaaaaaaaaaaaaaaaaaab1',$,$,$,(${ref(72)}),${ref(51)});`,
].join('\n');

const GUID = '1hOSvn6df7F8_7GcBWlRGQ';

describe('IfcDocument: every entity of the file, read-only', () => {
    it('holds every entity and the header, and finds entities by number, type, GlobalId and what refers to them', () => {
        const text = file(WALL('IFC4'));
        const doc = docOf(text);
        expect(doc.entityCount).toBe(entityLines(text));
        expect(doc.size).toBe(doc.entityCount);
        expect(doc.schema).toBe('IFC4');
        expect(doc.header).toMatchObject({
            description: ['ViewDefinition [ReferenceView_V1.2]'], implementationLevel: '2;1', name: 'doc.ifc',
            timeStamp: '2026-12-10T00:00:00', author: ['A. Author', 'B. Author'], organization: ['An Office'],
            preprocessorVersion: 'pre 1.0', originatingSystem: 'origin 2.0', authorization: 'none', schemas: ['IFC4'],
        });
        expect(doc.entity(10)?.type).toBe('IFCWALL');
        expect(doc.ofType('IfcWall').map((e) => e.id)).toEqual([10]);
        expect(doc.byGlobalId(GUID)?.id).toBe(10);
        expect(doc.byGlobalId('nothing')).toBeUndefined();
        expect(doc.referencedBy(10)).toEqual([11, 31, 44, 56, 62, 73]);
    });

    it('looks up property sets, the element\'s own then its type\'s, every kind of property as plain values', () => {
        const doc = docOf(file(WALL('IFC4')));
        const sets = doc.propertySets(GUID);
        expect(sets.map((s) => [s.name, s.source, s.entity])).toEqual([['Pset_WallCommon', 'occurrence', 30], ['Pset_WallTypeCommon', 'type', 71]]);
        const props = Object.fromEntries(sets[0].properties.map((p) => [p.name, p]));
        expect(props.IsExternal).toMatchObject({ kind: 'single', value: true, valueType: 'IfcBoolean' });
        expect(props.Width).toMatchObject({ kind: 'single', value: 200, valueType: 'IfcLengthMeasure', unit: 29, entity: 21 });
        expect(props.Status).toMatchObject({ kind: 'enumerated', value: ['New', 'Kept'] });
        expect(props.Grid).toMatchObject({ kind: 'list', value: ['A', 'B'] });
        expect(props.Range).toMatchObject({ kind: 'bounded', value: null, lower: 1, upper: 9, setPoint: 5 });
        expect(props.Layer).toMatchObject({ kind: 'complex', value: 'Usage' });
        expect(props.Layer.properties?.[0]).toMatchObject({ name: 'Note', value: "It's fine \\ ok", valueType: 'IfcText' });
        expect(props.Unknown.value).toBeNull();
        expect(sets[1].properties).toMatchObject([{ name: 'FireRating', value: 'REI60' }]);
    });

    it('looks up quantities, materials, the type, the spatial chain and classifications', () => {
        const doc = docOf(file(WALL('IFC4')));
        expect(doc.quantities(GUID)).toMatchObject([{
            name: 'Qto_WallBaseQuantities', methodOfMeasurement: 'Gross', source: 'occurrence',
            quantities: [{ name: 'Length', kind: 'length', value: 4000 }, { name: 'NetVolume', kind: 'volume', value: 2.4 }, { name: 'Panes', kind: 'count', value: 3 }],
        }]);
        expect(doc.materials(GUID)).toEqual([
            {
                kind: 'layers', name: 'Wall 200', source: 'occurrence', usage: 55, entity: 54,
                items: [
                    { material: 'Concrete', materialEntity: 50, thickness: 180, name: 'Core', entity: 52 },
                    { material: 'Plaster', materialEntity: 51, thickness: 20, name: 'Finish', entity: 53 },
                ],
            },
            { kind: 'material', name: 'Plaster', source: 'type', items: [{ material: 'Plaster', materialEntity: 51, entity: 51 }], entity: 51 },
        ]);
        expect(doc.typeOf(GUID)).toEqual({ globalId: '0ccccccccccccccccccccc', ifcClass: 'IfcWallType', name: 'W', entity: 72 });
        expect(doc.containedIn(GUID).map((p) => [p.name, p.via])).toEqual([['S', 'contained'], ['B', 'aggregated'], ['X', 'aggregated'], ['P', 'aggregated']]);
        expect(doc.classifications(GUID)).toEqual([
            { identification: 'EF_25_10', name: 'Walls', location: 'https://example.org/EF_25_10', system: 'Uniclass', source: 'occurrence', entity: 61 },
        ]);
    });

    it('reads IFC2X3 at the positions it shares', () => {
        const doc = docOf(file(WALL('IFC2X3'), 'IFC2X3'));
        expect(doc.schema).toBe('IFC2X3');
        const props = Object.fromEntries(doc.propertySets(GUID)[0].properties.map((p) => [p.name, p]));
        expect(props.Range).toMatchObject({ lower: 1, upper: 9 });
        expect(props.Range.setPoint).toBeUndefined();
        expect(doc.quantities(GUID)[0].quantities.map((q) => q.value)).toEqual([4000, 2.4, 3]);
        expect(doc.materials(GUID)[0].items.map((i) => [i.material, i.thickness])).toEqual([['Concrete', 180], ['Plaster', 20]]);
        expect(doc.containedIn(GUID).map((p) => p.name)).toEqual(['S', 'B', 'X', 'P']);
        expect(doc.classifications(GUID)[0]).toMatchObject({ identification: 'EF_25_10', system: 'Uniclass' });
    });

    it('returns nothing for an unknown GlobalId, and stops at a cycle in the spatial chain', () => {
        const doc = docOf(file([
            `${ref(1)}=IFCBUILDING('2YvctVUKr0kugbFTf53O9L',$,'B',$,$,$,$,$,.ELEMENT.,$,$,$);`,
            `${ref(2)}=IFCBUILDINGSTOREY('3YvctVUKr0kugbFTf53O9L',$,'S',$,$,$,$,$,.ELEMENT.,0.);`,
            `${ref(3)}=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa1',$,$,$,${ref(1)},(${ref(2)}));`,
            `${ref(4)}=IFCRELAGGREGATES('0aaaaaaaaaaaaaaaaaaaa2',$,$,$,${ref(2)},(${ref(1)}));`,
        ].join('\n')));
        expect(doc.propertySets('none')).toEqual([]);
        expect(doc.typeOf('none')).toBeNull();
        expect(doc.containedIn('3YvctVUKr0kugbFTf53O9L').map((p) => p.name)).toEqual(['B']);
    });
});

describe('IfcDocument.toPart21: written back, read again, the same entities', () => {
    /** Every entity of `a` equals `b`'s, and `b` has no others. */
    function expectSame(a: IfcDocument, b: IfcDocument) {
        expect(b.ids()).toEqual(a.ids());
        for (const id of a.ids()) expect(b.entity(id), `#${id}`).toEqual(a.entity(id));
        expect(b.header.entries).toEqual(a.header.entries);
    }

    it('round-trips strings, numbers, enumerations, binaries, typed values, lists and complex instances', () => {
        const text = file([
            `${ref(1)}=IFCLABELS('plain','It''s','back\\\\slash','\\X2\\00E9\\X0\\t\\X2\\00E9\\X0\\','\\X4\\0001F600\\X0\\','');`,
            `${ref(2)}=IFCNUMBERS(0,-7,12345678901234,1.,1.E-05,-2.5E+21,0.1,1.7976931348623157E308,-0.);`,
            `${ref(3)}=IFCOTHER(.T.,.F.,.U.,.NOTDEFINED.,"0FF",*,$,(),((1,2),(3,4)),IFCLENGTHMEASURE(3.),IFCCOMPLEXNUMBER((1.,2.)));`,
            `${ref(4)}=(BOUNDED_CURVE()B_SPLINE_CURVE(3,(${ref(1)},${ref(2)}),.UNSPECIFIED.,.F.,.F.)CURVE());`,
            '/* a comment */',
            `${ref(9)} = IFCREFS ( ${ref(1)} , ( ${ref(2)} , ${ref(3)} ) ) ;`,
        ].join('\n'));
        const a = docOf(text);
        expect(a.entityCount).toBe(entityLines(text));
        const written = a.toPart21();
        expect(/^[\x20-\x7e\n]*$/.test(written)).toBe(true);
        const b = docOf(written);
        expectSame(a, b);
        expect(b.toPart21()).toBe(written);
        expect(a.entity(1)?.attributes.map((v) => (v.kind === 'str' ? v.v : null))).toEqual(['plain', "It's", 'back\\slash', 'été', '😀', '']);
        expect(a.entity(4)?.parts?.map((p) => p.type)).toEqual(['BOUNDED_CURVE', 'B_SPLINE_CURVE', 'CURVE']);
        // The earlier name `args` still reads, hidden from keys, also after a hand-over by parts.
        expect(a.entity(1)?.args).toBe(a.entity(1)?.attributes);
        expect(Object.keys(a.entity(1)!)).not.toContain('args');
        const c = new IfcDocument(structuredClone(a.toParts()));
        expect(c.entity(4)?.parts?.[1].args).toEqual(a.entity(4)?.parts?.[1].attributes);
        expect(c.header.entries[0].args).toBe(c.header.entries[0].attributes);
        // So do a value's earlier names `k` and `args`.
        const typed = docOf(file(`${ref(1)}=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(2.5),$);`));
        for (const d of [typed, new IfcDocument(structuredClone(typed.toParts()))]) {
            const v = d.entity(1)!.attributes[2];
            expect(v.kind).toBe('typed');
            expect(v.k).toBe('typed');
            expect(Object.keys(v)).toEqual(['kind', 'type', 'arguments']);
            if (v.kind !== 'typed') throw new Error('typed');
            expect(v.args).toBe(v.arguments);
            expect(v.arguments[0]).toEqual({ kind: 'num', v: 2.5, int: false });
            expect(v.arguments[0].k).toBe('num');
        }
    });

    it('round-trips the hand-written fixture, and readIfcBodies returns it with every element', async () => {
        const bytes = new Uint8Array(readFileSync(FIXTURE));
        const read = await readIfcBodies(bytes);
        if (!read.ok) throw new Error(read.message);
        const doc = read.document!;
        expect(doc.entityCount).toBe(entityLines(new TextDecoder().decode(bytes)));
        expectSame(doc, docOf(doc.toPart21()));
        for (const e of read.elements) {
            expect(doc.entity(e.entity)?.attributes[0]).toEqual({ kind: 'str', v: e.globalId });
            expect(doc.byGlobalId(e.globalId)?.id).toBe(e.entity);
        }
        const bare = await readIfcBodies(bytes, { document: false });
        expect(bare.ok && bare.document).toBe(undefined);
    });

    it('writes reals with a point and the shortest digits that read back the same', () => {
        for (const v of [0, 1, -1, 0.1, 1e-5, 1e-7, 2.5e21, 1.7976931348623157e308, 5e-324, 123456.789, -0]) {
            const s = writeReal(v);
            expect(s).toMatch(/^-?\d+\.\d*(E-?\d+)?$/);
            expect(Object.is(Number(s), v)).toBe(true);
        }
        expect(writeString("a'b\\cé\u{1F600}")).toBe("'a''b\\\\c\\X2\\00E9\\X0\\\\X4\\0001F600\\X0\\'");
    });
});
