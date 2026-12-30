/**
 * The CityJSON package's surface (`cityJsonApi.ts`): a city model read into
 * kernel bodies, each in meters about its own middle and placed by its
 * matrix about one origin, exact far from that origin; and the refusals,
 * said in sentences.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { validateMesh } from '@commonplace-technologies/kernel/step-support';
import { kernelQuery, loadMassProperties } from '../../kernel/src/core/half-edge/KernelQuery';
import { meshOf } from '../../kernel/src/core/half-edge/ModelTable';
import { readCityJson, type CityJsonBody, type CityJsonReadResult } from './index';

const FIXTURES = join(__dirname, '../../../test-models/import/cityjson');
const fixture = (name: string) => readFileSync(join(FIXTURES, `${name}.json`), 'utf8');

type Ok = Extract<CityJsonReadResult, { ok: true }>;
const read = async (file: string | object, options: Parameters<typeof readCityJson>[1] = {}): Promise<Ok> => {
    const r = await readCityJson(typeof file === 'string' ? file : JSON.stringify(file), options);
    if (!r.ok) throw new Error(`refused: ${r.error.code} ${r.error.message}`);
    return r;
};
const refusal = async (file: string | object, options: Parameters<typeof readCityJson>[1] = {}) => {
    const r = await readCityJson(typeof file === 'string' ? file : JSON.stringify(file), options);
    if (r.ok) throw new Error('read, not refused');
    return r.error;
};
const bodies = (r: Ok): CityJsonBody[] => r.objects.flatMap((o) => o.bodies);

/** A body's corners where the file puts them: the matrix applied, in meters from the origin. */
const placedCorners = (b: CityJsonBody): number[][] => {
    const m = b.matrix!;
    return [...meshOf(b.model).vertices.values()].map(({ position: p }) => [0, 1, 2].map((a) => m[a] * p.x + m[4 + a] * p.y + m[8 + a] * p.z + m[12 + a]));
};

const volume = async (b: CityJsonBody) => {
    await loadMassProperties();
    return kernelQuery(meshOf(b.model))?.massProperties()?.volume ?? NaN;
};
const closedAndValid = (b: CityJsonBody) => {
    expect(b.open).toBe(false);
    expect(validateMesh(meshOf(b.model), '+1', { expectClosed: true })).toEqual([]);
};

/** A CityJSON 2.0 file of boxes, given as integers in `transform`'s frame. */
const boxes = (corners: [number, number, number][], size: number, transform = { scale: [0.001, 0.001, 0.001], translate: [84616.468, 447422.999, -0.452] }) => {
    const vertices: number[][] = [];
    const CityObjects: Record<string, object> = {};
    corners.forEach(([x, y, z], k) => {
        const at = vertices.length;
        for (const dz of [0, size]) for (const [dx, dy] of [[0, 0], [size, 0], [size, size], [0, size]]) vertices.push([x + dx, y + dy, z + dz]);
        const v = (i: number) => at + i;
        CityObjects[`b${k}`] = { type: 'Building', attributes: { k }, geometry: [{ type: 'Solid', lod: '1.2', boundaries: [[
            [[v(0), v(3), v(2), v(1)]], [[v(4), v(5), v(6), v(7)]], [[v(0), v(1), v(5), v(4)]],
            [[v(1), v(2), v(6), v(5)]], [[v(2), v(3), v(7), v(6)]], [[v(3), v(0), v(4), v(7)]],
        ]], semantics: { surfaces: [{ type: 'GroundSurface' }, { type: 'RoofSurface' }, { type: 'WallSurface' }], values: [[0, 1, 2, 2, 2, 2]] } }] };
    });
    return { type: 'CityJSON', version: '2.0', transform, metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/7415' }, CityObjects, vertices };
};

describe('readCityJson', () => {
    it('reads the specification\'s simple solids closed, a body for each solid', async () => {
        const cube = await read(fixture('cube'));
        expect(cube.version).toBe('1.0');
        expect(bodies(cube)).toHaveLength(1);
        closedAndValid(bodies(cube)[0]);
        expect(await volume(bodies(cube)[0])).toBeCloseTo(2, 9); // 2 × 2 × 1

        // Two cubes sharing a face (a CompositeSolid) stay two bodies, as do two apart (a MultiSolid).
        for (const name of ['csol', 'msol']) {
            const r = await read(fixture(name));
            expect(bodies(r)).toHaveLength(2);
            for (const b of bodies(r)) {
                closedAndValid(b);
                expect(await volume(b)).toBeCloseTo(1, 9);
            }
        }
        closedAndValid(bodies(await read(fixture('torus')))[0]);
        expect(bodies(await read(fixture('msurface')))[0].open).toBe(true);
    });

    it('turns a face stated the wrong way round, and says so', async () => {
        const r = await read(fixture('tetra_1flip'));
        closedAndValid(bodies(r)[0]);
        expect(r.ledger.some((e) => e.effect === 'changed' && e.subject === 'faces' && e.count === 3)).toBe(true);
    });

    it('reads an object\'s highest level of detail, or the one asked for', async () => {
        const high = await read(fixture('twocube'));
        expect(bodies(high).map((b) => b.lod)).toEqual(['2']);
        expect(high.ledger.some((e) => e.effect === 'lost' && e.subject === 'geometries at other levels of detail' && e.count === 1)).toBe(true);
        const low = await read(fixture('twocube'), { lod: '1' });
        expect(bodies(low).map((b) => b.lod)).toEqual(['1']);
    });

    it('keeps the city objects\' kinds, attributes and hierarchy, and the surfaces\' semantic types', async () => {
        const r = await read(fixture('example'));
        const building = r.objects.find((o) => o.id === '102636712')!;
        expect(building.type).toBe('Building');
        expect(building.attributes.yearOfConstruction).toBe(1904);
        expect(building.children).toEqual(['2929', 'myinst']);
        expect(r.objects.find((o) => o.id === '2929')!.parents).toEqual(['102636712']);
        const lake = r.objects.find((o) => o.id === 'mylake')!.bodies[0];
        expect(new Set(Object.values(lake.surfaceTypes ?? {}))).toEqual(new Set(['WaterSurface', 'WaterGroundSurface']));
        expect(r.crs).toBe('urn:ogc:def:crs:EPSG::7415');
        // What the file holds and the reader does not is in the ledger.
        expect(r.ledger.some((e) => e.effect === 'lost' && e.subject === 'appearances (materials and textures)')).toBe(true);
        expect(r.ledger.some((e) => e.effect === 'assumed' && e.subject === 'units')).toBe(true);
        // Surfaces that are not flat come in as triangles on their own corners; repeated corners come in once.
        expect(r.ledger.find((e) => e.effect === 'changed' && e.subject === 'surfaces')?.count).toBe(9);
        expect(r.ledger.find((e) => e.effect === 'changed' && e.subject === 'corners')?.count).toBeGreaterThan(0);
    });

    it('places a geometry instance by its template, matrix and reference point', async () => {
        const r = await read(fixture('example'));
        const tree = r.objects.find((o) => o.id === 'onebigtree-template')!.bodies[0];
        // The template's corner (11, 10, 0) doubled, from the reference point vertex 2 (1, 0, 0).
        const corners = placedCorners(tree);
        expect(corners.some((p) => Math.hypot(p[0] - 23, p[1] - 20, p[2]) < 1e-12)).toBe(true);
    });

    it('reads only the city objects selected', async () => {
        const r = await read(fixture('example'), { select: { types: ['WaterBody'] } });
        expect(r.objects.map((o) => o.id).sort()).toEqual(['mycanal', 'mylake']);
        const one = await read(fixture('example'), { select: { ids: ['mylake'] } });
        expect(one.objects.map((o) => o.id)).toEqual(['mylake']);
    });

    it('keeps corners exact far from the origin: mesh, matrix and origin give back the file\'s coordinates', async () => {
        // Boxes 4.123 m wide, at integer offsets up to 9 km in millimeters from a Dutch translation.
        const corners: [number, number, number][] = [[0, 0, 0], [9_000_000, 1_234_567, 3_001], [4_567_891, 8_765_432, 12_345]];
        const file = boxes(corners, 4123);
        const r = await read(file);
        expect(r.origin).toEqual([84616.468, 447422.999, -0.452]);
        expect(r.unit).toBe('m');
        let worst = 0;
        for (const [k, b] of bodies(r).entries()) {
            closedAndValid(b);
            expect(await volume(b)).toBeCloseTo(4.123 ** 3, 9);
            const want = file.vertices.slice(8 * k, 8 * k + 8).map((v) => v.map((x, a) => x * 0.001 + (file.transform.translate[a] - r.origin[a])));
            for (const p of placedCorners(b)) {
                const near = Math.min(...want.map((w) => Math.hypot(p[0] - w[0], p[1] - w[1], p[2] - w[2])));
                worst = Math.max(worst, near);
            }
        }
        // Exact to rounding in the body's own frame, not the map's.
        expect(worst).toBeLessThan(1e-11);
        // Each body stands about its middle: its mesh is small, its matrix carries the distance.
        for (const b of bodies(r)) for (const { position: p } of meshOf(b.model).vertices.values()) expect(Math.max(Math.abs(p.x), Math.abs(p.y), Math.abs(p.z))).toBeLessThan(3);
        expect(bodies(r)[0].surfaceTypes && new Set(Object.values(bodies(r)[0].surfaceTypes!))).toEqual(new Set(['GroundSurface', 'RoofSurface', 'WallSurface']));
    });

    it('places every file about the origin it is given, so files share one frame', async () => {
        const a = await read(boxes([[0, 0, 0]], 1000));
        const b = await read(boxes([[0, 0, 0]], 1000, { scale: [0.001, 0.001, 0.001], translate: [84716.468, 447422.999, -0.452] }), { origin: a.origin });
        expect(b.origin).toEqual(a.origin);
        const [pa, pb] = [placedCorners(bodies(a)[0]), placedCorners(bodies(b)[0])];
        const minX = (ps: number[][]) => Math.min(...ps.map((p) => p[0]));
        expect(minX(pb) - minX(pa)).toBeCloseTo(100, 9);
    });

    it('reads a file without a transform about its box corner, rounded down to a whole 100 units', async () => {
        const r = await read(fixture('cube'));
        expect(r.origin).toEqual([-100, -100, 0]);
    });

    it('converts a unit it is given to meters, and says so', async () => {
        const r = await read(boxes([[0, 0, 0]], 1000, { scale: [1, 1, 1], translate: [0, 0, 0] }), { unit: 'ft' });
        expect(r.unit).toBe('ft');
        expect(await volume(bodies(r)[0])).toBeCloseTo(304.8 ** 3, 3);
        expect(r.ledger.some((e) => e.effect === 'kept' && e.subject === 'units')).toBe(true);
    });

    it('reads a CityJSON text sequence', async () => {
        const file = boxes([[0, 0, 0], [5000, 0, 0]], 1000);
        const header = { type: 'CityJSON', version: '2.0', transform: file.transform, metadata: file.metadata, CityObjects: {}, vertices: [] };
        const features = Object.entries(file.CityObjects).map(([id, o]) => ({ type: 'CityJSONFeature', id, CityObjects: { [id]: o }, vertices: file.vertices }));
        const r = await read([header, ...features].map((x) => JSON.stringify(x)).join('\n'));
        expect(r.objects.map((o) => o.id)).toEqual(['b0', 'b1']);
        for (const b of bodies(r)) closedAndValid(b);
    });

    it('refuses what it cannot read, with the reason', async () => {
        expect((await refusal('<!doctype html>')).code).toBe('unreadable');
        expect((await refusal({ type: 'FeatureCollection' })).code).toBe('unreadable');
        expect((await refusal({ type: 'CityJSON', version: '0.9', CityObjects: {}, vertices: [] })).message).toMatch(/0\.9/);
        const degrees = await refusal({ type: 'CityJSON', version: '2.0', metadata: { referenceSystem: 'https://www.opengis.net/def/crs/EPSG/0/4979' }, CityObjects: {}, vertices: [] });
        expect(degrees.code).toBe('rejected');
        expect(degrees.message).toMatch(/degrees/);
        expect((await refusal({ type: 'CityJSON', version: '1.1', metadata: { referenceSystem: 'urn:ogc:def:crs:EPSG::4326' }, CityObjects: {}, vertices: [] })).code).toBe('rejected');
        const missing = boxes([[0, 0, 0]], 1000);
        missing.vertices.pop();
        expect((await refusal(missing)).message).toMatch(/vertex 7/);
        const header = { type: 'CityJSON', version: '2.0', CityObjects: {}, vertices: [] };
        expect((await refusal([header, { type: 'CityJSONFeature', CityObjects: {}, vertices: [] }].map((x) => JSON.stringify(x)).join('\n'))).message).toMatch(/transform/);
        expect((await refusal([{ ...header, transform: { scale: [1, 1, 1], translate: [0, 0, 0] } }, { type: 'Feature' }].map((x) => JSON.stringify(x)).join('\n'))).message).toMatch(/Line 2/);
        expect((await refusal({ type: 'CityJSON', version: '2.0', CityObjects: {}, vertices: [] })).code).toBe('rejected');
    });
});
