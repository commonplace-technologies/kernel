/**
 * kernel-civil's LandXML reader: units and the origin taken off in decimal,
 * TIN surfaces (hidden and missing faces, breaklines kept as edges, faced
 * up), alignments against the same design built by `alignmentFromDesign`,
 * the three vertical curves, the file-level refusals, and real files from
 * test-models/import/landxml (credits in its README).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { alignmentFromDesign, loadKernel, type Alignment } from '@commonplace-technologies/kernel/step-support';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { computeSignedVolume } from '../../kernel/src/core/kernelApi';
import { readLandXml, type LandXmlReadResult } from './landXmlApi';
import { parseXml, XmlError } from './landXmlParse';

const FIXTURES = join(__dirname, '../../../test-models/import/landxml');
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, name)));

beforeAll(async () => { await loadKernel(); });

/** A LandXML document around `body`, in `units`. */
const landXml = (body: string, units = '<Metric linearUnit="meter" areaUnit="squareMeter" volumeUnit="cubicMeter" angularUnit="radians" directionUnit="radians"/>', extra = ''): string =>
    `<?xml version="1.0" encoding="UTF-8"?>\n<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2" date="2026-12-29" time="12:00:00">\n<Units>${units}</Units>${extra}\n${body}\n</LandXML>\n`;

/** The read, which must succeed. */
async function read(text: string | Uint8Array, origin?: readonly [number, number, number]): Promise<Extract<LandXmlReadResult, { ok: true }>> {
    const r = await readLandXml(text, origin ? { origin } : {});
    if (!r.ok) throw new Error(`refused: ${r.error.message}`);
    return r;
}

/** The ledger's count for a subject and effect, 0 when it has no entry. */
const counted = (r: Extract<LandXmlReadResult, { ok: true }>, subject: string, effect: string): number =>
    r.ledger.filter((e) => e.subject === subject && e.effect === effect).reduce((n, e) => n + (e.count ?? 0), 0);

/** A TIN: points by id as [east, north, height], faces by ids (a leading '!' hides one). */
function surface(name: string, points: Record<string, readonly [number, number, number]>, faces: readonly string[], breaklines: readonly (readonly (readonly [number, number, number])[])[] = [], type = 'TIN', source = ''): string {
    const pnts = Object.entries(points).map(([id, [e, n, z]]) => `<P id="${id}">${n} ${e} ${z}</P>`).join('');
    const fs = faces.map((f) => (f.startsWith('!') ? `<F i="1">${f.slice(1)}</F>` : `<F>${f}</F>`)).join('');
    const brk = breaklines.length || source
        ? `<SourceData>${breaklines.length ? `<Breaklines>${breaklines.map((b) => `<Breakline><PntList3D>${b.map(([e, n, z]) => `${n} ${e} ${z}`).join(' ')}</PntList3D></Breakline>`).join('')}</Breaklines>` : ''}${source}</SourceData>`
        : '';
    return `<Surface name="${name}">${brk}<Definition surfType="${type}"><Pnts>${pnts}</Pnts><Faces>${fs}</Faces></Definition></Surface>`;
}

describe('the file and its frame', () => {
    it('takes the origin off in decimal, before the digits are lost', async () => {
        // At 4.3 million, a double keeps about 9 decimals; the text has 9 after the point, and all of them survive.
        const r = await read(landXml('<CgPoints><CgPoint name="A" code="IP" desc="iron pin">4300123.123456789 500321.987654321 1612.345678912</CgPoint></CgPoints>'));
        expect(r.origin).toEqual([500300, 4300100, 1600]);
        expect(r.unit).toBe('meter');
        expect(r.crs).toBeNull();
        expect(r.points).toEqual([{ name: 'A', code: 'IP', description: 'iron pin', position: [21.987654321, 23.123456789, 12.345678912] }]);
    });

    it('reads US survey feet into meters, the origin staying in feet', async () => {
        const r = await read(landXml(
            '<CgPoints><CgPoint name="B">1000250.5 3000075.25 5280</CgPoint></CgPoints>',
            '<Imperial linearUnit="USSurveyFoot" areaUnit="squareFoot" volumeUnit="cubicYard" angularUnit="decimal degrees" directionUnit="decimal degrees"/>',
        ));
        const ft = 1200 / 3937;
        expect(r.origin).toEqual([3000000, 1000200, 5200]);
        expect(r.unit).toBe('USSurveyFoot');
        const [x, y, z] = r.points[0].position as readonly [number, number, number];
        expect(x).toBeCloseTo(75.25 * ft, 12);
        expect(y).toBeCloseTo(50.5 * ft, 12);
        expect(z).toBeCloseTo(80 * ft, 12);
        expect(r.ledger.find((e) => e.subject === 'units')?.detail).toContain('US survey feet');
    });

    it('takes the origin it is given, so two files of one site share one frame', async () => {
        const r = await read(landXml('<CgPoints><CgPoint name="C">4300123.5 500321.25 1612</CgPoint></CgPoints>'), [500000, 4300000, 0]);
        expect(r.origin).toEqual([500000, 4300000, 0]);
        expect(r.points[0].position).toEqual([321.25, 123.5, 1612]);
    });

    it('reports the coordinate system as stated, and refuses a geographic one', async () => {
        const projected = await read(landXml('', undefined, '<CoordinateSystem epsgCode="3067" name="ETRS-TM35FIN"/>'));
        expect(projected.crs).toBe('EPSG:3067');
        const r = await readLandXml(landXml('', undefined, '<CoordinateSystem epsgCode="4326"/>'));
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error.code).toBe('rejected');
            expect(r.error.message).toContain('EPSG:4326');
        }
    });

    it.each([
        ['not XML', '<LandXML><Units>', 'not well-formed XML'],
        ['another XML', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>', 'root element is svg'],
        ['no unit', '<LandXML version="1.2"><Units/></LandXML>', 'states no unit'],
        ['an unknown unit', '<LandXML version="1.2"><Units><Metric linearUnit="cubit"/></Units></LandXML>', 'cubit'],
    ])('refuses %s, saying why', async (_what, text, says) => {
        const r = await readLandXml(text);
        expect(r.ok).toBe(false);
        if (!r.ok) {
            expect(r.error.code).toBe('unreadable');
            expect(r.error.message).toContain(says);
        }
    });

    it('reads the predefined entities and character references, and expands no DTD entity', async () => {
        const doc = parseXml('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "boom">]><a n="&lt;&amp;&#65;&#x42;"><![CDATA[<raw>]]><!-- c --></a>');
        expect(doc.attrs.n).toBe('<&AB');
        expect(doc.text).toBe('<raw>');
        expect(() => parseXml('<!DOCTYPE a [<!ENTITY x "boom">]><a>&x;</a>')).toThrow(XmlError);
    });
});

describe('surfaces', () => {
    const square = { 1: [0, 0, 10], 2: [10, 0, 10], 3: [10, 10, 10], 4: [0, 10, 10] } as const;

    it('builds a TIN faced up, whichever way the file winds it, placed by its matrix', async () => {
        const r = await read(landXml(`<Surfaces>${surface('Pad', { 1: [500000, 4300000, 10], 2: [500010, 4300000, 11], 3: [500000, 4300010, 12] }, ['1 3 2'])}</Surfaces>`));
        expect(r.surfaces.map((s) => s.name)).toEqual(['Pad']);
        const s = r.surfaces[0];
        const mesh = meshOf(s.model);
        expect(mesh.faces.size).toBe(1);
        // Counterclockwise seen from above: the face looks up.
        const [a, b, c] = mesh.getFaceVertices([...mesh.faces.values()][0]).map((v) => v.position);
        expect((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)).toBeGreaterThan(0);
        // The matrix places the surface's center in the file frame, in meters from the origin.
        expect(r.origin).toEqual([500000, 4300000, 0]);
        expect(s.matrix.slice(12)).toEqual([5, 5, 11, 1]);
    });

    it('counts hidden faces as kept out and faces naming missing points as lost', async () => {
        const r = await read(landXml(`<Surfaces>${surface('S', square, ['1 2 3', '!1 3 4', '1 3 9'])}</Surfaces>`));
        expect(counted(r, 'triangles', 'kept')).toBe(1);
        expect(counted(r, 'triangles', 'lost')).toBe(1);
        expect(meshOf(r.surfaces[0].model).faces.size).toBe(1);
    });

    it('reads a grid: a flat cell as one face, a warped one as two triangles along its shorter diagonal', async () => {
        const grid = { 1: [0, 0, 10], 2: [10, 0, 10], 3: [20, 0, 10], 4: [0, 10, 10], 5: [10, 10, 10], 6: [20, 10, 13] } as const;
        const r = await read(landXml(`<Surfaces>${surface('G', grid, ['1 2 5 4', '2 3 6 5'], [], 'grid')}</Surfaces>`));
        expect(counted(r, 'grid cells', 'changed')).toBe(1);
        const mesh = meshOf(r.surfaces[0].model);
        // The warped cell splits along 3-5 (√200, shorter than 2-6, √209); its flat half joins the flat cell.
        expect(mesh.faces.size).toBe(2);
        expect([...mesh.faces.values()].map((f) => mesh.getFaceVertices(f).length).sort()).toEqual([3, 5]);
    });

    it('keeps the boundaries and data points the file states, as lines and points, a short segment kept and a repeated point left out', async () => {
        const source = '<Boundaries><Boundary name="Edge" bndType="outer" edgeTrim="true"><PntList2D>0 0 0 2000 2000 2000 2000 2000 2000.0005 2000 2000 0</PntList2D></Boundary></Boundaries>'
            + '<DataPoints><PntList3D>2 3 10 4 5 10</PntList3D></DataPoints>';
        const r = await read(landXml(`<Surfaces>${surface('S', square, ['1 2 3', '1 3 4'], [], 'TIN', source)}</Surfaces>`));
        const [s0] = r.surfaces;
        expect(s0.boundaries.map((b) => [b.name, b.kind])).toEqual([['Edge', 'outer']]);
        // The half-millimeter segment is kept, in a line two kilometers across.
        expect(meshOf(s0.boundaries[0].model).vertices.size).toBe(5);
        expect(meshOf(s0.boundaries[0].model).faces.size).toBe(0);
        expect(counted(r, 'Edge', 'changed')).toBe(1);
        expect(s0.points).toEqual([[3, 2, 10], [5, 4, 10]]);
    });

    it('keeps a breakline as an edge between triangles that lie in one plane', async () => {
        const plain = await read(landXml(`<Surfaces>${surface('S', square, ['1 2 3', '1 3 4'])}</Surfaces>`));
        expect(meshOf(plain.surfaces[0].model).faces.size).toBe(1);
        const kept = await read(landXml(`<Surfaces>${surface('S', square, ['1 2 3', '1 3 4'], [[[0, 0, 10], [10, 10, 10]]])}</Surfaces>`));
        expect(meshOf(kept.surfaces[0].model).faces.size).toBe(2);
        expect(counted(kept, 'breakline segments', 'kept')).toBe(1);
        const off = await read(landXml(`<Surfaces>${surface('S', square, ['1 2 3', '1 3 4'], [[[0, 0, 10], [5, 5, 10]]])}</Surfaces>`));
        expect(counted(off, 'breakline segments', 'lost')).toBe(1);
    });
});

/** Points written to the file: east and north far from the origin, so the decimal origin matters. */
const E0 = 500000, N0 = 4300000;
const xy = (p: readonly number[]): string => `${(N0 + p[1]).toFixed(6)} ${(E0 + p[0]).toFixed(6)}`;

/** The largest plan and height misses between two alignments over their length. */
function misses(a: Alignment, b: Alignment, heights = false): { plan: number; height: number } {
    let plan = 0, height = 0;
    for (let k = 0; k <= 200; k++) {
        const d = (Math.min(a.length, b.length) * k) / 200;
        const p = a.at(d).point, q = b.at(d).point;
        plan = Math.max(plan, Math.hypot(p[0] - q[0], p[1] - q[1]));
        if (heights) height = Math.max(height, Math.abs(a.heightAt(d).height - b.heightAt(d).height));
    }
    return { plan, height };
}

describe('alignments', () => {
    it('reads a line, a clothoid and an arc as the design they state', async () => {
        // Each segment starts where the one before it ends, heading the way it does.
        type Piece = { kind: 'LINE' | 'CLOTHOID' | 'CIRCULARARC'; startRadius: number | null; endRadius: number | null; length: number };
        const pieces: Piece[] = [
            { kind: 'LINE', startRadius: null, endRadius: null, length: 100 },
            { kind: 'CLOTHOID', startRadius: null, endRadius: 200, length: 60 },
            { kind: 'CIRCULARARC', startRadius: 200, endRadius: 200, length: 80 },
        ];
        let at: readonly [number, number] = [100, 200], heading = Math.PI / 6;
        const horizontal = pieces.map((p) => {
            const seg = { ...p, start: at, startDirection: heading };
            const end = alignmentFromDesign({ horizontal: [seg] }).at(p.length);
            at = [end.point[0], end.point[1]];
            heading = (end.headingDegrees * Math.PI) / 180;
            return seg;
        });
        const design = alignmentFromDesign({ horizontal, startStation: 1000 });
        expect(design.gaps).toEqual([]);
        const end = (i: number) => design.at([100, 160, 240][i]);
        const startOf = (i: number) => design.at([0, 100, 160][i]);
        // The spiral's PI: where the tangents at its two ends cross.
        const s = startOf(1), e = end(1);
        const u0 = [Math.cos((s.headingDegrees * Math.PI) / 180), Math.sin((s.headingDegrees * Math.PI) / 180)];
        const u1 = [Math.cos((e.headingDegrees * Math.PI) / 180), Math.sin((e.headingDegrees * Math.PI) / 180)];
        const d = [e.point[0] - s.point[0], e.point[1] - s.point[1]];
        const t = (d[0] * u1[1] - d[1] * u1[0]) / (u0[0] * u1[1] - u0[1] * u1[0]);
        const pi = [s.point[0] + t * u0[0], s.point[1] + t * u0[1]];
        // The arc's center: 200 m to the left of its start.
        const a = startOf(2), h = (a.headingDegrees * Math.PI) / 180;
        const center = [a.point[0] - 200 * Math.sin(h), a.point[1] + 200 * Math.cos(h)];
        const r = await read(landXml(`<Alignments><Alignment name="Test road" length="240" staStart="1000"><CoordGeom>
            <Line length="100"><Start>${xy(startOf(0).point)}</Start><End>${xy(end(0).point)}</End></Line>
            <Spiral length="60" radiusStart="INF" radiusEnd="200" rot="ccw" spiType="clothoid"><Start>${xy(s.point)}</Start><PI>${xy(pi)}</PI><End>${xy(e.point)}</End></Spiral>
            <Curve rot="ccw" radius="200" length="80"><Start>${xy(a.point)}</Start><Center>${xy(center)}</Center><End>${xy(end(2).point)}</End></Curve>
        </CoordGeom></Alignment></Alignments>`), [E0, N0, 0]);
        expect(r.alignments).toHaveLength(1);
        const read1 = r.alignments[0];
        expect(read1.name).toBe('Test road');
        expect(read1.refused).toBeUndefined();
        const got = read1.alignment!;
        expect(got.length).toBeCloseTo(240, 9);
        expect(got.startStation).toBe(1000);
        // The file writes micrometers; the read is within a few of them everywhere.
        expect(misses(got, design).plan).toBeLessThan(5e-6);
    });

    it.each([
        ['a symmetric parabola', '<ParaCurve length="60">120 103.6</ParaCurve>', 103.6 + (-0.05 * 60) / 8],
        ['an unsymmetric parabola', '<UnsymParaCurve lengthIn="40" lengthOut="80">120 103.6</UnsymParaCurve>', 103.6 + (-0.05 * 40 * 80) / (2 * 120)],
        ['a circular arc', '<CircCurve radius="1500">120 103.6</CircCurve>', 103.6 - 1500 / Math.cos(Math.atan(0.025)) + 1500],
    ])('reads the profile with %s at its PVI', async (_what, curve, atPvi) => {
        // Grades +3 % then -2 %; for the arc, +2.5 % either way, made symmetric below.
        const pvis = curve.startsWith('<CircCurve')
            ? `<PVI>0 100.6</PVI>${curve}<PVI>240 100.6</PVI>`
            : `<PVI>0 100</PVI>${curve}<PVI>240 101.2</PVI>`;
        const r = await read(landXml(`<Alignments><Alignment name="P" length="240" staStart="0"><CoordGeom>
            <Line length="240"><Start>${xy([0, 0])}</Start><End>${xy([240, 0])}</End></Line>
        </CoordGeom><Profile><ProfAlign name="Design">${pvis}</ProfAlign></Profile></Alignment></Alignments>`), [E0, N0, 0]);
        const al = r.alignments[0].alignment!;
        expect(al.heightAt(120).height).toBeCloseTo(atPvi, 9);
        expect(al.heightAt(0).height).toBeCloseTo(curve.startsWith('<CircCurve') ? 100.6 : 100, 9);
    });

    it('reads every other profile beside the first: a second design profile and a ground profile with a gap', async () => {
        const r = await read(landXml(`<Alignments><Alignment name="P" length="240" staStart="0"><CoordGeom>
            <Line length="240"><Start>${xy([0, 0])}</Start><End>${xy([240, 0])}</End></Line>
        </CoordGeom><Profile>
            <ProfAlign name="Design"><PVI>0 100</PVI><PVI>240 104.8</PVI></ProfAlign>
            <ProfAlign name="Option B"><PVI>0 100</PVI><PVI>240 101.2</PVI></ProfAlign>
            <ProfSurf name="Existing"><PntList2D>0 99 50 99.5 100 99.2</PntList2D><PntList2D>150 98 240 99 240 99</PntList2D></ProfSurf>
        </Profile></Alignment></Alignments>`), [E0, N0, 0]);
        const a = r.alignments[0];
        expect(a.alignment!.heightAt(120).height).toBeCloseTo(102.4, 9);
        expect(a.profiles.map((p) => [p.name, p.ground])).toEqual([['Option B', false], ['Existing', true]]);
        expect(a.profiles[0].alignment!.heightAt(120).height).toBeCloseTo(100.6, 9);
        const ground = a.profiles[1].alignment!;
        expect(ground.heightAt(75).height).toBeCloseTo(99.35, 9);
        expect(ground.heightAt(195).height).toBeCloseTo(98.5, 9);
        // The ground was not surveyed between stations 100 and 150: a gap, not a guess. (The grade break at 50 is listed too.)
        expect(ground.profileGaps.map((g) => g.distanceAlong)).toEqual([50, 150]);
        expect(ground.profileGaps[1].jump).toBeCloseTo(50, 9);
    });

    it('reports superelevation as the file states it, in meters and rise over run', async () => {
        const r = await read(landXml(`<Alignments><Alignment name="S" length="240" staStart="0"><CoordGeom>
            <Line length="240"><Start>${xy([0, 0])}</Start><End>${xy([240, 0])}</End></Line>
        </CoordGeom><Superelevation staStart="10" staEnd="230"><BeginRunoutSta>10</BeginRunoutSta><BeginRunoffSta>30</BeginRunoffSta>
            <FullSuperSta>70</FullSuperSta><FullSuperelev>6</FullSuperelev><RunoffSta>170</RunoffSta><StartofRunoutSta>210</StartofRunoutSta>
            <EndofRunoutSta>230</EndofRunoutSta><AdverseSE>non-adverse</AdverseSE></Superelevation>
            <Superelevation><FullSuperelev>not a number</FullSuperelev></Superelevation></Alignment></Alignments>`), [E0, N0, 0]);
        expect(r.alignments[0].superelevation).toEqual([{
            rate: 0.06, adverse: false,
            stations: { start: 10, end: 230, beginRunout: 10, beginRunoff: 30, fullSuper: 70, runoff: 170, startOfRunout: 210, endOfRunout: 230 },
        }]);
        expect(counted(r, 'Superelevation', 'lost')).toBe(1);
    });

    it('draws a cross section upright across the alignment at its station, offsets to the right positive', async () => {
        const r = await read(landXml(`<Alignments><Alignment name="X" length="100" staStart="1000"><CoordGeom>
            <Line length="100"><Start>${xy([0, 0])}</Start><End>${xy([0, 100])}</End></Line>
        </CoordGeom><CrossSects><CrossSect sta="1040" name="40">
            <CrossSectSurf name="EG"><PntList2D>-10 100 0 101 10 100.5</PntList2D></CrossSectSurf>
            <DesignCrossSectSurf name="Pave" closedArea="true"><CrossSectPnt>-3 101.2</CrossSectPnt><CrossSectPnt>3 101.2</CrossSectPnt><CrossSectPnt>0 100.9</CrossSectPnt></DesignCrossSectSurf>
        </CrossSect><CrossSect sta="1040" angleSkew="0.2"/></CrossSects></Alignment></Alignments>`), [E0, N0, 0]);
        const [x] = r.alignments[0].sections;
        expect(x.name).toBe('40');
        expect(x.station).toBe(1040);
        // Running north, the right is east: the box runs from x -10 to 10 at y 40.
        x.matrix.slice(12, 15).forEach((v, k) => expect(v).toBeCloseTo([0, 40, 100.6][k], 12));
        const mesh = meshOf(x.model);
        const xs = [...mesh.vertices.values()].map((v) => v.position.x).sort((a, b) => a - b);
        expect(xs[0]).toBeCloseTo(-10, 12);
        expect(xs[xs.length - 1]).toBeCloseTo(10, 12);
        expect(mesh.faces.size).toBe(0);
        expect(counted(r, 'CrossSect', 'lost')).toBe(1);
    });

    it('refuses an alignment it cannot read exactly, saying why, and reads the rest', async () => {
        const r = await read(landXml(`<Alignments>
            <Alignment name="Bad spiral" length="50"><CoordGeom><Spiral length="50" radiusStart="INF" radiusEnd="100" rot="cw" spiType="revBiquadratic"><Start>${xy([0, 0])}</Start><PI>${xy([25, 0])}</PI><End>${xy([50, -1])}</End></Spiral></CoordGeom></Alignment>
            <Alignment name="Misses" length="10"><CoordGeom><Line length="10"><Start>${xy([0, 0])}</Start><End>${xy([10.5, 0])}</End></Line></CoordGeom></Alignment>
            <Alignment name="Fine" length="10"><CoordGeom><Line length="10"><Start>${xy([0, 0])}</Start><End>${xy([10, 0])}</End></Line></CoordGeom></Alignment>
        </Alignments>`));
        const [bad, missesEnd, fine] = r.alignments;
        expect(bad.alignment).toBeNull();
        expect(bad.refused).toContain('revBiquadratic');
        expect(missesEnd.alignment).toBeNull();
        expect(missesEnd.refused).toContain('0.5');
        expect(fine.alignment?.length).toBe(10);
        expect(counted(r, 'Bad spiral', 'lost')).toBe(1);
    });
});

describe('plan features and parcels', () => {
    it('draws a feature as lines and arcs, a parcel as its outline and face, and refuses a spiral', async () => {
        const r = await read(landXml(`<PlanFeatures><PlanFeature name="Rail"><CoordGeom>
                <Line><Start>${xy([0, 0])}</Start><End>${xy([10, 0])}</End></Line>
                <Curve rot="ccw"><Start>${xy([10, 0])}</Start><Center>${xy([10, 5])}</Center><End>${xy([15, 5])}</End></Curve>
            </CoordGeom></PlanFeature>
            <PlanFeature name="Ramp"><CoordGeom><Spiral length="10" radiusStart="INF" radiusEnd="50" rot="cw"><Start>${xy([0, 0])}</Start><PI>${xy([5, 0])}</PI><End>${xy([10, -0.3])}</End></Spiral></CoordGeom></PlanFeature>
        </PlanFeatures>
        <Parcels><Parcel name="Lot 1"><CoordGeom>
            <Line><Start>${xy([0, 0])}</Start><End>${xy([20, 0])}</End></Line><Line><Start>${xy([20, 0])}</Start><End>${xy([20, 30])}</End></Line>
            <Line><Start>${xy([20, 30])}</Start><End>${xy([0, 30])}</End></Line><Line><Start>${xy([0, 30])}</Start><End>${xy([0, 0])}</End></Line>
        </CoordGeom></Parcel></Parcels>`), [E0, N0, 0]);
        expect(r.features.map((f) => f.name)).toEqual(['Rail']);
        const rail = meshOf(r.features[0].model);
        expect(rail.faces.size).toBe(0);
        expect(rail.edges.size).toBeGreaterThanOrEqual(2);
        // Placed about its own center: the box of its ends and the arc's center.
        expect(r.features[0].matrix.slice(12, 14)).toEqual([7.5, 2.5]);
        expect(counted(r, 'Ramp', 'lost')).toBe(1);
        expect(r.ledger.find((e) => e.subject === 'Ramp')?.detail).toContain('spiral');
        expect(r.parcels.map((p) => p.name)).toEqual(['Lot 1']);
        expect(meshOf(r.parcels[0].model).faces.size).toBe(1);
    });
});

describe('pipe networks', () => {
    it('builds round structures sump to rim and round pipes invert to invert, in each size unit, and refuses the rest', async () => {
        const r = await read(landXml(`<PipeNetworks><PipeNetwork name="Storm" pipeNetType="storm">
            <Structs>
                <Struct name="MH1" elevRim="105" elevSump="100"><Center>${xy([0, 0])}</Center><CircStruct diameter="1.2" thickness="0.1"/><Invert elev="100.5" flowDir="out" refPipe="P1"/><Invert elev="100" refPipe="Box culvert"/><Invert elev="100" refPipe="Oval"/></Struct>
                <Struct name="MH2" elevRim="104" elevSump="99"><Center>${xy([30, 40])}</Center><CircStruct diameter="1.2"/><Invert elev="99.5" flowDir="in" refPipe="P1"/><Invert elev="99.5" refPipe="Ditch"/></Struct>
                <Struct name="Box" elevRim="104" elevSump="99"><Center>${xy([60, 0])}</Center><RectStruct length="2" width="1"/></Struct>
                <Struct name="J" elevRim="100" elevSump="99"><Center>${xy([0, 40])}</Center><Connection/><Invert elev="99" refPipe="Ditch"/><Invert elev="99" refPipe="Box culvert"/><Invert elev="99" refPipe="Oval"/></Struct>
            </Structs>
            <Pipes><Units><Metric linearUnit="meter" areaUnit="squareMeter" volumeUnit="cubicMeter" diameterUnit="millimeter" widthUnit="millimeter" heightUnit="millimeter"/></Units>
                <Pipe name="P1" refStart="MH1" refEnd="MH2"><CircPipe diameter="600" thickness="50"/></Pipe>
                <Pipe name="P2" refStart="MH2" refEnd="Box"><EggPipe height="1" span="0.8"/></Pipe>
                <Pipe name="Ditch" refStart="MH2" refEnd="J"><Channel height="300" widthTop="600" widthBottom="0"/></Pipe>
                <Pipe name="Box culvert" refStart="J" refEnd="MH1"><RectPipe height="500" width="800" thickness="100"/></Pipe>
                <Pipe name="Oval" refStart="MH1" refEnd="J"><ElliPipe height="400" span="700"/></Pipe>
            </Pipes>
        </PipeNetwork></PipeNetworks>`), [E0, N0, 0]);
        const [net] = r.pipeNetworks;
        expect(net).toMatchObject({ name: 'Storm', kind: 'storm' });
        expect(net.structures.map((s) => s.name)).toEqual(['MH1', 'MH2']);
        const mh1 = meshOf(net.structures[0].model);
        // A closed cylinder from its sump to its rim, about the middle of its axis.
        expect(mh1.faces.size).toBe(3);
        expect(net.structures[0].matrix.slice(12)).toEqual([0, 0, 102.5, 1]);
        expect(net.pipes.map((p) => [p.name, p.from, p.to])).toEqual([['P1', 'MH1', 'MH2'], ['Ditch', 'MH2', 'J'], ['Box culvert', 'J', 'MH1'], ['Oval', 'MH1', 'J']]);
        // The axis a bore's radius (0.3 m) above the line from invert to invert, square to it.
        const m = net.pipes[0].matrix, slope = 1 / 50;
        expect(m[12]).toBeCloseTo(15 + (0.3 * slope * 0.6) / Math.hypot(1, slope), 9);
        expect(m[14]).toBeCloseTo(100 + 0.3 / Math.hypot(1, slope), 9);
        // Each a closed solid: a cylinder 3 faces, a box 6, a triangular prism 5, an oval cylinder 3.
        expect(net.pipes.map((p) => meshOf(p.model).faces.size)).toEqual([3, 5, 6, 3]);
        // Closed, and as big as stated: the box with its walls, the ditch's triangle.
        expect(Math.abs(computeSignedVolume(meshOf(net.pipes[2].model)))).toBeCloseTo(1 * 0.7 * Math.hypot(40, 1), 9);
        expect(Math.abs(computeSignedVolume(meshOf(net.pipes[1].model)))).toBeCloseTo(0.5 * 0.6 * 0.3 * Math.hypot(30, 0.5), 9);
        expect(counted(r, 'connections', 'kept')).toBe(1);
        expect(counted(r, 'channels', 'changed')).toBe(1);
        expect(counted(r, 'Box', 'lost')).toBe(1);
        expect(r.ledger.find((e) => e.subject === 'Box')?.detail).toContain('lengthDir');
        expect(r.ledger.find((e) => e.subject === 'P2')?.detail).toContain('EggPipe');
    });

    it('refuses a section larger than its pipe is long, naming the unit the file states', async () => {
        const r = await read(landXml(`<PipeNetworks><PipeNetwork name="Ditches"><Structs>
                <Struct name="A" elevRim="100.3" elevSump="100"><Center>${xy([0, 0])}</Center><Connection/><Invert elev="100" refPipe="D"/></Struct>
                <Struct name="B" elevRim="99.8" elevSump="99.5"><Center>${xy([40, 0])}</Center><Connection/><Invert elev="99.5" refPipe="D"/></Struct>
            </Structs><Pipes><Pipe name="D" refStart="A" refEnd="B"><Channel height="300.0" widthTop="600.0" widthBottom="0.0"/></Pipe></Pipes>
        </PipeNetwork></PipeNetworks>`, '<Metric linearUnit="meter" areaUnit="squareMeter" volumeUnit="cubicMeter" widthUnit="meter" heightUnit="meter"/>'), [E0, N0, 0]);
        expect(r.pipeNetworks[0].pipes).toEqual([]);
        expect(r.ledger.find((e) => e.subject === 'D')?.detail).toContain('height="300.0" in meter');
    });
});

describe('real files', () => {
    it('reads Aplitop\'s alignment with spirals and its profile (buildingSMART unit test, CC BY 4.0)', async () => {
        const r = await read(fixture('UT-Alignment-Aplitop-1.xml'));
        expect(r.alignments.filter((a) => a.alignment)).toHaveLength(r.alignments.length);
        expect(r.alignments[0].alignment!.length).toBeCloseTo(507.066812, 5);
    });

    it('reads INDOT\'s alignment in US survey feet (buildingSMART unit test, CC BY 4.0)', async () => {
        const r = await read(fixture('PR_Twin_Branch_section_alignment.xml'));
        expect(r.unit).toBe('USSurveyFoot');
        expect(r.alignments[0].alignment!.length).toBeCloseTo(852.429472, 5);
    });

    it.each(['cplx_test.xml', '2slopes2HV.xml', '2slopes2H.xml'])('builds the Civil 3D surface in %s (tin2dem, MIT)', async (name) => {
        const r = await read(fixture(name));
        expect(r.surfaces.length).toBeGreaterThan(0);
        for (const s of r.surfaces) expect(meshOf(s.model).faces.size).toBeGreaterThan(0);
        expect(r.ledger.some((e) => e.effect === 'lost' && e.subject === 'faces')).toBe(false);
    });
});
