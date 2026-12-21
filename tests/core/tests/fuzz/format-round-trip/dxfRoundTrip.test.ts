/**
 * DXF write → read → write round trips, as a property over random drawings.
 *
 * - Any drawing: lines, circles, arcs, elliptic arcs, splines (NURBS,
 *   rational or not, degree 1 to 3), polylines with bulges and text, on
 *   random layers (colors, line types, weights, layers that do not plot),
 *   in any unit. Written, read and written again: the second write is the
 *   first (a fixed point), the read has the drawing's unit, layers and
 *   entities, and a text of printable ASCII comes back as it went in.
 * - Closed outlines (a polygon with bulged sides, a circle, a whole
 *   ellipse): written, read and drawn into a model with `drawDxf`, each
 *   becomes a face whose area is the outline's, in meters.
 *
 * `FUZZ_DXF_ROUND_TRIP_NUM_RUNS` / `_SEED` scale the properties;
 * `npm run fuzz:dxf-round-trip` runs the soak.
 */
import * as fc from 'fast-check';
import { beforeAll, describe, expect, it } from 'vitest';
import { MeshHistory, meshVerbContext } from '../../../../../packages/kernel/src/core/commands/MeshHistory';
import { drawDxf, readDxf, writeDxf, type DxfDrawing, type DxfEntity, type DxfLayer, type DxfPoint, type DxfUnits } from '../../../../../packages/kernel-dxf/src/dxfApi';
import { HalfEdgeMesh } from '../../../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';
import { loadKernel } from '../../../../../packages/kernel/src/core/kernelLoad';
import { RESOLUTION_REL } from '../../../../../packages/kernel/src/core/math/tolerances/basis';
import { computeFaceSurfaceArea } from '../../../../../packages/kernel/src/core/half-edge/FaceArea';

/** What a DXF read left out, by type, from its ledger. */
const leftOut = (r: { readonly ledger: readonly { readonly subject: string; readonly count?: number }[] }): Record<string, number> =>
    Object.fromEntries(r.ledger.map((e) => [e.subject, e.count ?? 0]));

/** The text `writeDxf` wrote; a refusal fails the test. */
function written(d: DxfDrawing): string {
    const w = writeDxf(d);
    if (!w.ok) throw new Error(`writeDxf refused: ${w.error.message}`);
    return w.text;
}

const int = (v: string | undefined, d: number) => (v ? Number.parseInt(v, 10) : d);
const NUM_RUNS = Math.max(1, int(process.env.FUZZ_DXF_ROUND_TRIP_NUM_RUNS, 60));
const SEED = int(process.env.FUZZ_DXF_ROUND_TRIP_SEED, 0xD8F);

beforeAll(async () => { await loadKernel(); });

// −0 is written as 0 (dxfWrite.ts `num`), on purpose.
const coord = fc.double({ min: -1e4, max: 1e4, noNaN: true, noDefaultInfinity: true }).map((v) => v + 0);
const point: fc.Arbitrary<DxfPoint> = fc.tuple(coord, coord);
const length = fc.double({ min: 1e-3, max: 1e3, noNaN: true });
const UNITS: DxfUnits[] = ['unitless', 'mm', 'cm', 'm', 'in', 'ft'];
const LAYER_NAMES = ['0', 'cut', 'valley', 'mountain', 'Score 2', 'guide-lines', 'Layer.With.Dots'];

const layer: fc.Arbitrary<DxfLayer> = fc.record({
    name: fc.constantFrom(...LAYER_NAMES),
    color: fc.option(fc.integer({ min: 1, max: 255 }), { nil: undefined }),
    lineType: fc.option(fc.constantFrom('Continuous' as const, 'DASHED' as const, 'DASHDOT' as const, 'DOT' as const), { nil: undefined }),
    // Standard weights only: any other is written as the nearest one (dxf.test.ts checks that).
    lineWeight: fc.option(fc.constantFrom(0, 0.05, 0.13, 0.25, 0.5, 1, 2.11), { nil: undefined }),
    plot: fc.option(fc.constant(false as const), { nil: undefined }),
}, { requiredKeys: ['name'] });

/** A clamped knot vector for `n` controls of `degree`: its inner knots rising, some repeated. */
const knotsFor = (degree: number, n: number) =>
    fc.array(fc.integer({ min: 1, max: 4 }), { minLength: n - degree - 1, maxLength: n - degree - 1 }).map((steps) => {
        const inner: number[] = [];
        let k = 0;
        // A knot may repeat up to `degree` times; the curve stays one piece.
        for (const s of steps) { k += s === 4 && inner.filter((x) => x === k).length < degree ? 0 : s; inner.push(k); }
        const end = k + 1;
        return [...Array(degree + 1).fill(0), ...inner, ...Array(degree + 1).fill(end)];
    });

const spline = (name: fc.Arbitrary<string>): fc.Arbitrary<DxfEntity> =>
    fc.integer({ min: 1, max: 3 }).chain((degree) => fc.integer({ min: degree + 1, max: degree + 6 }).chain((n) => fc.record({
        kind: fc.constant('spline' as const), layer: name, degree: fc.constant(degree), knots: knotsFor(degree, n),
        controls: fc.array(point, { minLength: n, maxLength: n }),
        weights: fc.option(fc.array(fc.double({ min: 0.1, max: 4, noNaN: true }), { minLength: n, maxLength: n }), { nil: undefined }),
    }, { requiredKeys: ['kind', 'layer', 'degree', 'knots', 'controls'] })));

/**
 * Printable ASCII text and new lines, which a file holds as they are, with the escapes a reader acts on mixed in
 * (`\U+XXXX`, AutoCAD's `%%` codes, MTEXT's `\P` and braces): each must come back as typed. Long enough at times
 * to be split over MTEXT's groups of 250 characters.
 */
const plainText = fc.array(fc.oneof(
    { weight: 8, arbitrary: fc.integer({ min: 0x20, max: 0x7e }).map((c) => String.fromCharCode(c)) },
    { weight: 1, arbitrary: fc.constantFrom('\n', '\r\n', '\\U+0041', '\\U+005C', '%%d', '%%%', '%%%d', '\\P', '\\\\', '{', '}', '\\S1^2;', '°', 'é') },
), { minLength: 1, maxLength: 300 }).map((parts) => parts.join(''));

/**
 * An arc whose ends meet within rounding is a whole turn to the reader (DXF's own reading of an ARC from an angle
 * to itself), so a random arc keeps its sweep clear of 0 and of a whole turn.
 */
function clearOfFullTurn(sweep: number, turn: number): boolean {
    const s = ((sweep % turn) + turn) % turn;
    return s > 1e-9 * turn && s < turn * (1 - 1e-9);
}

const entity = (name: fc.Arbitrary<string>, text: fc.Arbitrary<string>): fc.Arbitrary<DxfEntity> => fc.oneof(
    // A line of no length (its ends apart by no more than their rounding) is left out by the reader, on purpose.
    fc.record({ kind: fc.constant('line' as const), layer: name, from: point, to: point })
        .filter((l) => Math.max(Math.abs(l.to[0] - l.from[0]), Math.abs(l.to[1] - l.from[1])) > 2 * RESOLUTION_REL * Math.max(1, ...l.from.map(Math.abs), ...l.to.map(Math.abs))),
    fc.record({ kind: fc.constant('circle' as const), layer: name, center: point, radius: length }),
    fc.record({
        kind: fc.constant('arc' as const), layer: name, center: point, radius: length,
        startDegrees: fc.double({ min: 0, max: 360, maxExcluded: true, noNaN: true }), endDegrees: fc.double({ min: 0, max: 360, maxExcluded: true, noNaN: true }),
    }).filter((a) => clearOfFullTurn(a.endDegrees - a.startDegrees, 360)),
    fc.record({
        kind: fc.constant('ellipse' as const), layer: name, center: point,
        majorAxis: fc.tuple(length, fc.double({ min: 0, max: 2 * Math.PI, noNaN: true })).map(([r, a]): DxfPoint => [r * Math.cos(a), r * Math.sin(a)]),
        ratio: fc.double({ min: 1e-3, max: 1, noNaN: true }),
        startParam: fc.double({ min: 0, max: 2 * Math.PI, maxExcluded: true, noNaN: true }), endParam: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
    }).filter((e) => clearOfFullTurn(e.endParam - e.startParam, 2 * Math.PI)),
    spline(name),
    fc.integer({ min: 2, max: 8 }).chain((n) => fc.record({
        kind: fc.constant('polyline' as const), layer: name, points: fc.array(point, { minLength: n, maxLength: n }),
        bulges: fc.option(fc.array(fc.double({ min: -2, max: 2, noNaN: true }).map((b) => b + 0), { minLength: n, maxLength: n }), { nil: undefined }),
        closed: fc.boolean(),
    }, { requiredKeys: ['kind', 'layer', 'points', 'closed'] })),
    fc.record({ kind: fc.constant('text' as const), layer: name, at: point, height: length, degrees: fc.double({ min: 0, max: 360, maxExcluded: true, noNaN: true }), text }),
);

const drawing = (text: fc.Arbitrary<string>): fc.Arbitrary<DxfDrawing> => fc.record({
    units: fc.constantFrom(...UNITS),
    layers: fc.uniqueArray(layer, { selector: (l) => l.name, maxLength: 4 }),
    entities: fc.array(entity(fc.constantFrom(...LAYER_NAMES), text), { minLength: 1, maxLength: 12 }),
});

/** `e` with no field that is `undefined` (the reader leaves such a field out). */
function defined<T extends object>(e: T): T {
    return Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) as T;
}

/** Two angles in degrees the same within rounding, a whole turn apart or not. */
function sameDegrees(a: number, b: number): boolean {
    const d = Math.abs(a - b) % 360;
    return Math.min(d, 360 - d) <= 1e-9;
}

/** Matches an angle in degrees within rounding, a whole turn apart or not. */
const degreesNear = (want: number) => ({ asymmetricMatch: (got: unknown) => typeof got === 'number' && sameDegrees(got, want), toString: () => `DegreesNear<${want}>`, toAsymmetricMatcher: () => `DegreesNear<${want}>` });

/** What the reader gives for an entity written from `e`. */
function expected(e: DxfEntity): unknown {
    switch (e.kind) {
        // Angles in degrees; within rounding through the reader's radians, and 360 may come back as 0.
        case 'arc': return 'startDegrees' in e ? { ...e, startDegrees: degreesNear(e.startDegrees), endDegrees: degreesNear(e.endDegrees) } : e;
        // Lines end in `\n`, however they were typed; MTEXT's angle comes back through its direction vector.
        case 'text': return 'degrees' in e ? { ...e, text: e.text.replace(/\r\n|\r/g, '\n'), degrees: degreesNear(e.degrees) } : e;
        // Weights of all 1 are a plain spline; the reader leaves them out.
        case 'spline': return defined(e.weights?.every((w) => w === 1) ? { ...e, weights: undefined } : e);
        // Bulges of all 0 are straight pieces.
        case 'polyline': return defined(e);
        default: return e;
    }
}

/** A layer as the reader gives it: its color (7 by default) and line type (`Continuous` by default) always stated. */
function expectedLayer(l: DxfLayer): DxfLayer {
    return defined({ ...l, color: l.color ?? 7, lineType: l.lineType ?? 'Continuous' });
}

/**
 * Two DXF files are the same file: the same group codes and the same values, a number within rounding. An arc's
 * angles are read through radians and written back in degrees, so they may move by an ulp or two (an angle
 * of 1e-80 degrees comes back as 0, and one a rounding short of 360 as 0); every other number is written as JavaScript prints it and read back exact.
 */
function expectSameFile(a: string, b: string, name: string): void {
    const la = a.split('\r\n'), lb = b.split('\r\n');
    expect(lb.length, name).toBe(la.length);
    for (let i = 0; i < la.length; i++) {
        if (la[i] === lb[i]) continue;
        const x = Number(la[i]), y = Number(lb[i]);
        const numeric = i % 2 === 1 && la[i].trim() !== '' && Number.isFinite(x) && Number.isFinite(y);
        const code = la[i - 1]?.trim();
        // An arc's angles (groups 50 and 51) may also come back a whole turn apart: 360 as 0.
        const angle = code === '50' || code === '51';
        expect(numeric && (Math.abs(x - y) <= 1e-12 * Math.max(1, Math.abs(x)) || (angle && sameDegrees(x, y))), `${name}\nline ${i + 1} (group ${la[i - 1]?.trim()}): ${la[i]} then ${lb[i]}`).toBe(true);
    }
}

async function read(text: string): Promise<DxfDrawing> {
    const r = await readDxf(text);
    if (!r.ok) throw new Error(`readDxf refused: ${r.error.message}`);
    expect(leftOut(r)).toEqual({});
    return r.drawing;
}

describe('DXF round trip — random drawings', () => {
    it(`reads back what it wrote, and the second write is the first (numRuns=${NUM_RUNS})`, async () => {
        await fc.assert(
            fc.asyncProperty(drawing(plainText), async (d) => {
                const w1 = written(d);
                const back = await read(w1);
                expect(back.units).toBe(d.units);
                expect(back.entities).toEqual(d.entities.map(expected));
                const layers = new Map(back.layers.map((l) => [l.name, l]));
                for (const l of d.layers) expect(layers.get(l.name)).toEqual(expectedLayer(l));
                const w2 = written(back);
                expectSameFile(w1, w2, JSON.stringify(d));
                // Read from bytes too: an AutoCAD 2000 file is Windows-1252.
                expect((await readDxf(new TextEncoder().encode(w1))).ok).toBe(true);
            }),
            { numRuns: NUM_RUNS, seed: SEED, endOnFailure: true },
        );
    });

    it(`reaches a fixed point on text of any characters (numRuns=${NUM_RUNS})`, async () => {
        await fc.assert(
            fc.asyncProperty(drawing(fc.string({ unit: 'grapheme', minLength: 1, maxLength: 30 })), async (d) => {
                const w1 = written(d);
                const first = await read(w1);
                const w2 = written(first);
                const second = await read(w2);
                expect(second.entities.map((e) => e.kind)).toEqual(first.entities.map((e) => e.kind));
                expectSameFile(w1, w2, JSON.stringify(d));
                expectSameFile(w2, written(second), JSON.stringify(d));
            }),
            { numRuns: NUM_RUNS, seed: SEED + 1, endOnFailure: true },
        );
    });
});

/** A closed outline, its area (in the drawing's unit squared), and the entities that draw it. */
interface Outline { entities: DxfEntity[]; area: number }

/** A convex polygon (points on a circle at rising angles), its sides bulged out by up to a half turn. */
const bulgedPolygon: fc.Arbitrary<Outline> = fc.record({
    center: fc.tuple(fc.double({ min: -500, max: 500, noNaN: true }), fc.double({ min: -500, max: 500, noNaN: true })),
    radius: fc.double({ min: 5, max: 200, noNaN: true }),
    gaps: fc.array(fc.double({ min: 0.3, max: 1, noNaN: true }), { minLength: 3, maxLength: 8 }),
    turn: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
    bulges: fc.array(fc.oneof(fc.constant(0), fc.double({ min: 0.05, max: 1, noNaN: true })), { minLength: 8, maxLength: 8 }),
}).map(({ center, radius, gaps, turn, bulges }) => {
    const total = gaps.reduce((a, b) => a + b, 0);
    let t = turn;
    const points: DxfPoint[] = gaps.map((g) => { const p: DxfPoint = [center[0] + radius * Math.cos(t), center[1] + radius * Math.sin(t)]; t += (2 * Math.PI * g) / total; return p; });
    const b = points.map((_, i) => bulges[i]);
    let area = 0;
    for (let i = 0; i < points.length; i++) {
        const p = points[i], q = points[(i + 1) % points.length];
        area += (p[0] * q[1] - q[0] * p[1]) / 2;
        // A bulge b on a chord c: the segment's area is (c/2)² (θ − sin θ) / (2 sin²(θ/2)), θ = 4 atan b.
        if (b[i] !== 0) {
            const c = Math.hypot(q[0] - p[0], q[1] - p[1]), theta = 4 * Math.atan(b[i]);
            const r = c / (2 * Math.sin(theta / 2));
            area += (r * r * (theta - Math.sin(theta))) / 2;
        }
    }
    return { entities: [{ kind: 'polyline', layer: 'cut', points, bulges: b, closed: true }], area };
});

const circle: fc.Arbitrary<Outline> = fc.record({ center: fc.tuple(coord, coord), radius: fc.double({ min: 1, max: 300, noNaN: true }) })
    .map(({ center, radius }) => ({ entities: [{ kind: 'circle', layer: 'cut', center, radius }], area: Math.PI * radius * radius }));

const ellipse: fc.Arbitrary<Outline> = fc.record({
    center: fc.tuple(coord, coord), major: fc.double({ min: 1, max: 300, noNaN: true }), angle: fc.double({ min: 0, max: 2 * Math.PI, noNaN: true }),
    ratio: fc.double({ min: 0.05, max: 1, noNaN: true }),
}).map(({ center, major, angle, ratio }) => ({
    entities: [{ kind: 'ellipse', layer: 'cut', center, majorAxis: [major * Math.cos(angle), major * Math.sin(angle)], ratio, startParam: 0, endParam: 2 * Math.PI }],
    area: Math.PI * major * major * ratio,
}));

describe('DXF round trip — outlines drawn into a model', () => {
    it(`each closed outline becomes a face of its area (numRuns=${NUM_RUNS})`, async () => {
        const M_PER: Record<Exclude<DxfUnits, 'unitless'>, number> = { mm: 1e-3, cm: 1e-2, m: 1, in: 0.0254, ft: 0.3048 };
        await fc.assert(
            fc.asyncProperty(fc.oneof(bulgedPolygon, circle, ellipse), fc.constantFrom('mm' as const, 'cm' as const, 'in' as const, 'm' as const), async (o, units) => {
                const back = await read(written({ units, layers: [], entities: o.entities }));
                const mesh = new HalfEdgeMesh();
                const r = await drawDxf(meshVerbContext(mesh, new MeshHistory()), back);
                expect(r.refusals ?? []).toEqual([]);
                const faces = [...mesh.faces.values()];
                expect(faces).toHaveLength(1);
                const want = o.area * M_PER[units] ** 2;
                expect(Math.abs(computeFaceSurfaceArea(mesh, faces[0]) - want) / want, JSON.stringify({ units, o })).toBeLessThan(1e-6);
            }),
            { numRuns: NUM_RUNS, seed: SEED + 2, endOnFailure: true },
        );
    }, Math.max(120_000, NUM_RUNS * 2_000));
});
