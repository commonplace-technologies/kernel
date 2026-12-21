/**
 * Generated IFC files with volumes known by formula: every profile kind
 * the reader takes, in four length units, placed and turned, extruded
 * square or slanted, mapped at a scale, and cut by an opening through it.
 * A seeded generator, so a failure names its case and repeats.
 */
import { describe, expect, it } from 'vitest';
import '../../kernel/src/core/kernel';
import { computeMassProperties } from '../../kernel/src/core/half-edge/MassProperties';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { readIfcBodies } from './ifcBodies';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';

/** mulberry32: a small seeded generator. */
function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** A real as Part 21 writes one: always with a decimal point. */
const r = (x: number) => {
    const s = String(Number(x.toPrecision(12)));
    return /[.eE]/.test(s) ? s.replace('e', 'E') : `${s}.`;
};

const UNITS = {
    mm: { meters: 0.001, lines: (n: number) => [`#${n}=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);`] },
    m: { meters: 1, lines: (n: number) => [`#${n}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`] },
    ft: { meters: 0.3048, lines: (n: number) => conversion(n, 'FOOT', 0.3048) },
    in: { meters: 0.0254, lines: (n: number) => conversion(n, 'INCH', 0.0254) },
} as const;
type Unit = keyof typeof UNITS;

function conversion(n: number, name: string, factor: number): string[] {
    return [
        `#${n}=IFCCONVERSIONBASEDUNIT(#${n + 1},.LENGTHUNIT.,'${name}',#${n + 2});`,
        `#${n + 1}=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);`,
        `#${n + 2}=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(${r(factor)}),#${n + 3});`,
        `#${n + 3}=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);`,
    ];
}

/** Entity lines of one file, numbered as they are added. */
class Writer {
    lines: string[] = [];
    private next = 1000;
    add(body: string): string {
        const ref = `#${this.next++}`;
        this.lines.push(`${ref}=${body};`);
        return ref;
    }
    point(...c: number[]) { return this.add(`IFCCARTESIANPOINT((${c.map(r).join(',')}))`); }
    direction(...c: number[]) { return this.add(`IFCDIRECTION((${c.map(r).join(',')}))`); }
    axis3(at: number[], z?: number[], x?: number[]) {
        return this.add(`IFCAXIS2PLACEMENT3D(${this.point(...at)},${z ? this.direction(...z) : '$'},${x ? this.direction(...x) : '$'})`);
    }
    axis2(at: number[], x?: number[]) { return this.add(`IFCAXIS2PLACEMENT2D(${this.point(...at)},${x ? this.direction(...x) : '$'})`); }
}

function file(unit: Unit, w: Writer): Uint8Array {
    return new TextEncoder().encode(`ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('generated.ifc','2026-12-09T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#10),#20);
#10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#11,$);
#11=IFCAXIS2PLACEMENT3D(#12,$,$);
#12=IFCCARTESIANPOINT((0.,0.,0.));
#13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);
#20=IFCUNITASSIGNMENT((#21));
${UNITS[unit].lines(21).join('\n')}
${w.lines.join('\n')}
ENDSEC;
END-ISO-10303-21;
`);
}

interface Profile { ref: string; area: number; kind: string; box: [number, number] }

/** One profile of a random kind, its area by formula, and the half-sizes of a box it holds about its center (for an opening). */
function profile(w: Writer, rand: () => number, s: number): Profile {
    const kinds = ['rectangle', 'rounded', 'hollow-rectangle', 'circle', 'hollow-circle', 'polyline', 'slot'] as const;
    const kind = kinds[Math.floor(rand() * kinds.length)];
    const a = s * (1 + 3 * rand()), b = s * (1 + 3 * rand());
    switch (kind) {
        case 'rectangle':
            return { kind, ref: w.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${r(a)},${r(b)})`), area: a * b, box: [a / 2, b / 2] };
        case 'rounded': {
            const rr = Math.min(a, b) * (0.05 + 0.4 * rand());
            return { kind, ref: w.add(`IFCROUNDEDRECTANGLEPROFILEDEF(.AREA.,$,$,${r(a)},${r(b)},${r(rr)})`), area: a * b - (4 - Math.PI) * rr * rr, box: [a / 2 - rr, b / 2 - rr] };
        }
        case 'hollow-rectangle': {
            const t = Math.min(a, b) * (0.05 + 0.3 * rand());
            return { kind, ref: w.add(`IFCRECTANGLEHOLLOWPROFILEDEF(.AREA.,$,$,${r(a)},${r(b)},${r(t)},$,$)`), area: a * b - (a - 2 * t) * (b - 2 * t), box: [0, 0] };
        }
        case 'circle':
            return { kind, ref: w.add(`IFCCIRCLEPROFILEDEF(.AREA.,$,$,${r(a / 2)})`), area: Math.PI * a * a / 4, box: [a / 3, a / 3] };
        case 'hollow-circle': {
            const t = a / 2 * (0.1 + 0.6 * rand());
            return { kind, ref: w.add(`IFCCIRCLEHOLLOWPROFILEDEF(.AREA.,$,$,${r(a / 2)},${r(t)})`), area: Math.PI * (a * a / 4 - (a / 2 - t) ** 2), box: [0, 0] };
        }
        case 'polyline': {
            // An L, wound either way, centered on its own box.
            const c = a * (0.3 + 0.4 * rand()), d = b * (0.3 + 0.4 * rand());
            let pts = [[0, 0], [a, 0], [a, d], [c, d], [c, b], [0, b]].map(([x, y]) => [x - a / 2, y - b / 2]);
            if (rand() < 0.5) pts = pts.reverse();
            const refs = pts.map((p) => w.point(...p));
            const curve = w.add(`IFCPOLYLINE((${[...refs, refs[0]].join(',')}))`);
            return { kind, ref: w.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${curve})`), area: a * d + c * (b - d), box: [0, 0] };
        }
        case 'slot': {
            // A rectangle a long and 2h wide with a half-circle on each end: an indexed poly-curve with two three-point arcs.
            const h = b / 2;
            const list = w.add(`IFCCARTESIANPOINTLIST2D((${[[-a / 2, -h], [a / 2, -h], [a / 2 + h, 0], [a / 2, h], [-a / 2, h], [-a / 2 - h, 0]].map((p) => `(${p.map(r).join(',')})`).join(',')}))`);
            const curve = w.add(`IFCINDEXEDPOLYCURVE(${list},(IFCLINEINDEX((1,2)),IFCARCINDEX((2,3,4)),IFCLINEINDEX((4,5)),IFCARCINDEX((5,6,1))),.F.)`);
            return { kind, ref: w.add(`IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,${curve})`), area: a * 2 * h + Math.PI * h * h, box: [a / 2, h * 0.9] };
        }
    }
}

interface Case { seed: number; unit: Unit; bytes: Uint8Array; volume: number; what: string }

/** One generated file: a proxy element whose body is one extrusion, maybe mapped at a scale, maybe with an opening through it. */
function generate(seed: number): Case {
    const rand = rng(seed);
    const units = Object.keys(UNITS) as Unit[];
    const unit = units[Math.floor(rand() * units.length)];
    const meters = UNITS[unit].meters;
    const s = 0.2 / meters; // A profile's sides run from 0.2 m to 0.8 m.
    const w = new Writer();
    const p = profile(w, rand, s);
    const depth = s * (1 + 10 * rand());
    // Square, or slanted in the profile's plane by up to 45 degrees: the volume is the area times the depth's rise.
    const slant = rand() < 0.4 ? rand() : 0;
    const dir = slant ? [slant, 0.3 * slant, 1] : [0, 0, 1];
    const rise = 1 / Math.hypot(...dir);
    const solid = w.add(`IFCEXTRUDEDAREASOLID(${p.ref},$,${w.direction(...dir)},${r(depth)})`);
    let volume = p.area * depth * rise;
    let item = solid;
    const scale = rand() < 0.3 ? 0.5 + rand() : 1;
    if (scale !== 1) {
        const rep = w.add(`IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(${solid}))`);
        const map = w.add(`IFCREPRESENTATIONMAP(${w.axis3([0, 0, 0])},${rep})`);
        item = w.add(`IFCMAPPEDITEM(${map},${w.add(`IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,${w.point(0, 0, 0)},${r(scale)},$)`)})`);
        volume *= scale ** 3;
    }
    const turn = 2 * Math.PI * rand();
    const at = [s * 20 * (rand() - 0.5), s * 20 * (rand() - 0.5), s * 5 * rand()];
    const place = w.add(`IFCLOCALPLACEMENT($,${w.axis3(at, [0, 0, 1], [Math.cos(turn), Math.sin(turn), 0])})`);
    const shape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${w.add(`IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(${item}))`)}))`);
    const element = w.add(`IFCBUILDINGELEMENTPROXY('1hOSvn6df7F8_7GcBWlRGQ',$,'E',$,$,${place},${shape},$,$)`);
    let what = `${p.kind} in ${unit}, depth ${r(depth)}${slant ? ', slanted' : ''}${scale !== 1 ? `, mapped at ${scale.toFixed(3)}` : ''}`;
    // An opening square through the body, inside the box the profile holds, on an unscaled square extrusion.
    if (!slant && scale === 1 && p.box[0] > 0 && rand() < 0.6) {
        const ox = p.box[0] * (0.2 + 0.5 * rand()), oy = p.box[1] * (0.2 + 0.5 * rand());
        const cx = (p.box[0] - ox) * (2 * rand() - 1) * 0.9, cy = (p.box[1] - oy) * (2 * rand() - 1) * 0.9;
        const prof = w.add(`IFCRECTANGLEPROFILEDEF(.AREA.,$,$,${r(2 * ox)},${r(2 * oy)})`);
        const cut = w.add(`IFCEXTRUDEDAREASOLID(${prof},$,${w.direction(0, 0, 1)},${r(depth + 2 * s)})`);
        const oplace = w.add(`IFCLOCALPLACEMENT(${place},${w.axis3([cx, cy, -s])})`);
        const oshape = w.add(`IFCPRODUCTDEFINITIONSHAPE($,$,(${w.add(`IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(${cut}))`)}))`);
        const opening = w.add(`IFCOPENINGELEMENT('2bJiss68D6hvLKV8O1xmqJ',$,'O',$,$,${oplace},${oshape},$,.OPENING.)`);
        w.add(`IFCRELVOIDSELEMENT('3E6JijosnAOwuYCniGEvpq',$,$,$,${element},${opening})`);
        volume -= 4 * ox * oy * depth;
        what += ', with an opening through it';
    }
    return { seed, unit, bytes: file(unit, w), volume: volume * meters ** 3, what };
}

describe('readIfcBodies on generated files: volumes known by formula', () => {
    const cases = Array.from({ length: 120 }, (_, i) => generate(i + 1));

    it('covers every profile kind, unit, slant, scale and opening', () => {
        const seen = new Set(cases.flatMap((c) => [c.unit, ...c.what.split(/, | in /)]));
        for (const k of ['rectangle', 'rounded', 'hollow-rectangle', 'circle', 'hollow-circle', 'polyline', 'slot', 'mm', 'm', 'ft', 'in', 'slanted', 'with an opening through it']) {
            expect(seen.has(k), k).toBe(true);
        }
    });

    it.each(cases.map((c) => [c.seed, c.what, c] as const))('case %i: %s', async (_seed, _what, c) => {
        const read = await readIfcBodies(c.bytes);
        if (!read.ok) throw new Error(`${read.error.code}: ${read.error.message}`);
        expect(read.stats.refused).toEqual({});
        expect(read.cuts.refused).toEqual({});
        expect(read.elements).toHaveLength(1);
        let volume = 0;
        for (const b of read.elements[0].bodies) {
            expect(b.open).toBe(false);
            expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
            volume += Math.abs(computeMassProperties(meshOf(b.model)).volume ?? NaN);
        }
        expect(Math.abs(volume - c.volume) / c.volume).toBeLessThan(1e-9);
    });
});
