/**
 * Metamorphic relations beyond the Boolean's own (kernel issue
 * https://github.com/commonplace-technologies/kernel/issues/659).
 *
 * The exact Boolean is already held to operand swap, rigid motion and
 * scale (`bsp/ExactBoolean.metamorphic.test.ts`, `ExactBoolean.rigidMotion`
 * and the corpus check `scripts/corpus/metamorphic.ts`). This holds the
 * other verbs, through the public API, to relations a right kernel keeps
 * between its own results, so no outside reference is needed:
 *
 * - scale: a model built at 1/100 and 100 times the size has its volume
 *   times s³, its area times s², and the same faces by surface kind;
 * - rigid motion: a model built from turned and moved inputs measures the
 *   same;
 * - operand order: unite and intersect of A and B, and of B and A;
 * - equivalent constructions: a box drawn as a cuboid and one drawn as a
 *   rectangle pushed up;
 * - save then load, and undo then redo: the same document;
 * - exact development: every piece `unfold` calls exact has its edges'
 *   lengths and its area on the page as on the face.
 *
 * Geometry and meaning are compared (volume, area, faces by surface kind,
 * box), never ids or bytes, except where the relation is identity (a save
 * read back, an undo redone). The interchange round trips are their own
 * property tests: STEP (`tests/fuzz/step-round-trip`), STL, DXF and FOLD
 * (`tests/fuzz/format-round-trip`). IFC is read only, so it has none.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { faceSurfaceAreaOrNull } from '../../../packages/kernel/src/core/half-edge/FaceAreaCore';
import {
    develop,
    draw,
    fillet,
    intersect,
    loadKernel,
    offset,
    revolve,
    unfold,
    unite,
    validate,
} from '../../../packages/kernel/src/kernel/index';
import { computeMassProperties, meshVerbContext } from '../../../packages/kernel/src/core/kernelApi';
import { kernelQuery } from '../../../packages/kernel/src/core/half-edge/KernelQuery';
import { loadMesh, saveMesh } from '../../../packages/kernel/src/core/half-edge/MeshDocument';
import { HalfEdgeMesh } from '../../../packages/kernel/src/core/half-edge/HalfEdgeMesh';

type P = [number, number, number];

beforeAll(async () => {
    await loadKernel();
}, 120_000);

/**
 * Where the inputs of a construction go: a uniform scale `s` about the
 * origin, then a turn `R` (a unit quaternion) and a shift `t`. Points take
 * all three, directions the turn alone, lengths the scale alone.
 */
interface Frame { s: number; q: [number, number, number, number]; t: P }
const IDENTITY: Frame = { s: 1, q: [0, 0, 0, 1], t: [0, 0, 0] };

function turn([x, y, z]: P, [qx, qy, qz, qw]: Frame['q']): P {
    // v + 2w(u × v) + 2 u × (u × v), u = (qx, qy, qz)
    const cx = qy * z - qz * y, cy = qz * x - qx * z, cz = qx * y - qy * x;
    const dx = qy * cz - qz * cy, dy = qz * cx - qx * cz, dz = qx * cy - qy * cx;
    return [x + 2 * (qw * cx + dx), y + 2 * (qw * cy + dy), z + 2 * (qw * cz + dz)];
}
const point = (f: Frame, p: P): P => {
    const [x, y, z] = turn([p[0] * f.s, p[1] * f.s, p[2] * f.s], f.q);
    return [x + f.t[0], y + f.t[1], z + f.t[2]];
};
const along = (f: Frame, v: P): P => turn(v, f.q);
const len = (f: Frame, d: number) => d * f.s;

/** A unit quaternion for a turn of `degrees` about `axis`. */
function quat(axis: P, degrees: number): Frame['q'] {
    const n = Math.hypot(...axis), h = (degrees * Math.PI) / 360, s = Math.sin(h) / n;
    return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(h)];
}

/** What is compared: measures and meaning, no ids. */
interface Reading { volume: number; area: number; faces: number; kinds: Record<string, number>; closed: boolean }

function read(mesh: HalfEdgeMesh): Reading {
    const q = kernelQuery(mesh);
    const m = computeMassProperties(mesh);
    const kinds: Record<string, number> = {};
    for (const id of q.faceIds()) {
        const k = q.face(id)!.surface;
        kinds[k] = (kinds[k] ?? 0) + 1;
    }
    return { volume: m.volume ?? 0, area: m.area, faces: q.faceIds().length, kinds, closed: m.closed };
}

/** The face whose corners all lie on the plane through `at` with normal `n`. */
function faceOn(mesh: HalfEdgeMesh, at: P, n: P): string {
    const q = kernelQuery(mesh);
    const scale = Math.max(...q.bounds().max.map((x, i) => Math.abs(x - q.bounds().min[i])));
    const hits = q.faceIds().filter((id) => {
        const outline = q.face(id)!.outline;
        return outline.length >= 3 && outline.every((v) => {
            const p = q.position(v)!;
            return Math.abs((p[0] - at[0]) * n[0] + (p[1] - at[1]) * n[1] + (p[2] - at[2]) * n[2]) < 1e-9 * scale;
        });
    });
    expect(hits.length, `faces on the plane through ${at}`).toBe(1);
    return hits[0];
}

/** The constructions, each built in a frame. */
const BUILDS: { name: string; build: (f: Frame) => Promise<HalfEdgeMesh> }[] = [
    {
        name: 'a box with a round boss pushed up from its top',
        async build(f) {
            const mesh = new HalfEdgeMesh();
            const ctx = meshVerbContext(mesh);
            const c = (p: P) => point(f, p);
            expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [c([0, 0, 0]), c([4, 0, 0]), c([4, 3, 0]), c([0, 3, 0])] }, height: len(f, 2) })).ok).toBe(true);
            const disc = await draw.circle(ctx, { center: c([2, 1.5, 2]), radius: len(f, 0.75), normal: along(f, [0, 0, 1]) });
            expect(disc.ok).toBe(true);
            const top = faceOn(mesh, c([2, 1.5, 2]), along(f, [0, 0, 1]));
            const inner = disc.created.faces.find((id) => id !== top) ?? disc.created.faces[0];
            const pushed = await offset(ctx, { mode: 'push', faceIds: [inner], distance: len(f, 1) });
            expect(pushed.ok, pushed.error?.code).toBe(true);
            return mesh;
        },
    },
    {
        name: 'a box with a square pocket',
        async build(f) {
            const mesh = new HalfEdgeMesh();
            const ctx = meshVerbContext(mesh);
            const c = (p: P) => point(f, p);
            expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [c([0, 0, 0]), c([4, 0, 0]), c([4, 3, 0]), c([0, 3, 0])] }, height: len(f, 2) })).ok).toBe(true);
            const r = await draw.rectangle(ctx, { corners: [c([1, 1, 2]), c([3, 1, 2]), c([3, 2, 2]), c([1, 2, 2])] });
            expect(r.ok).toBe(true);
            const pocket = await offset(ctx, { mode: 'push', faceIds: [r.created.faces[0]], distance: len(f, -1) });
            expect(pocket.ok, pocket.error?.code).toBe(true);
            return mesh;
        },
    },
    {
        name: 'a box with one vertical edge filleted',
        async build(f) {
            const mesh = new HalfEdgeMesh();
            const ctx = meshVerbContext(mesh);
            const c = (p: P) => point(f, p);
            expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [c([0, 0, 0]), c([4, 0, 0]), c([4, 3, 0]), c([0, 3, 0])] }, height: len(f, 2) })).ok).toBe(true);
            const q = kernelQuery(mesh);
            const [a, b] = [c([4, 3, 0]), c([4, 3, 2])];
            const edge = q.edgeIds().find((id) => {
                const e = q.edge(id)!;
                const ends = [q.position(e.start!)!, q.position(e.end)!];
                const near = (x: P, y: readonly number[]) => Math.hypot(x[0] - y[0], x[1] - y[1], x[2] - y[2]) < 1e-9 * f.s;
                return (near(a, ends[0]) && near(b, ends[1])) || (near(a, ends[1]) && near(b, ends[0]));
            })!;
            const r = await fillet(ctx, { kind: 'edge', edgeId: edge, radius: len(f, 0.5) });
            expect(r.ok, r.error?.code).toBe(true);
            return mesh;
        },
    },
    {
        name: 'a trapezoid revolved a quarter turn',
        async build(f) {
            const mesh = new HalfEdgeMesh();
            const ctx = meshVerbContext(mesh);
            const c = (p: P) => point(f, p);
            expect((await draw.line(ctx, { points: [c([2, 0, 0]), c([4, 0, 0]), c([3, 0, 2]), c([2, 0, 2])], closed: true })).ok).toBe(true);
            const faceId = kernelQuery(mesh).faceIds()[0];
            const r = await revolve(ctx, { profile: { kind: 'face', faceId }, axis: { from: c([0, 0, 0]), to: c([0, 0, 1]) }, degrees: 90 });
            expect(r.ok, r.error?.code).toBe(true);
            return mesh;
        },
    },
];

/** `a` and `b`, the same model up to a uniform scale `s`. */
function expectSimilar(a: Reading, b: Reading, s: number, what: string): void {
    expect(b.faces, `${what}: faces`).toBe(a.faces);
    expect(b.kinds, `${what}: faces by surface kind`).toEqual(a.kinds);
    expect(b.closed, `${what}: closed`).toBe(a.closed);
    expect(Math.abs(b.area - a.area * s * s) / (a.area * s * s), `${what}: area`).toBeLessThan(1e-7);
    if (a.volume !== 0) expect(Math.abs(b.volume - a.volume * s ** 3) / Math.abs(a.volume * s ** 3), `${what}: volume`).toBeLessThan(1e-7);
}

describe('metamorphic: the same construction in another frame', () => {
    for (const { name, build } of BUILDS) {
        it(`${name}: at 1/100 and 100 times the size, and turned and moved`, async () => {
            const base = read(await build(IDENTITY));
            expect(base.closed).toBe(true);
            for (const s of [0.01, 100]) expectSimilar(base, read(await build({ ...IDENTITY, s })), s, `scale ${s}`);
            const moved: Frame = { s: 1, q: quat([1, 2, 3], 37), t: [120, -45, 33] };
            const m = await build(moved);
            expect(validate(m).ok).toBe(true);
            expectSimilar(base, read(m), 1, 'turned and moved');
        }, 120_000);
    }
});

describe('metamorphic: operand order and equivalent constructions', () => {
    async function cuboid(min: P, max: P) {
        const mesh = new HalfEdgeMesh();
        const [x0, y0, z0] = min, [x1, y1, z1] = max;
        expect((await draw.cuboid(meshVerbContext(mesh), { base: { kind: 'rectangle', corners: [[x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0]] }, height: z1 - z0 })).ok).toBe(true);
        return mesh;
    }
    /** A box and a cylinder crossing its corner. */
    async function pair() {
        const a = await cuboid([0, 0, 0], [4, 3, 2]);
        const b = new HalfEdgeMesh();
        const bctx = meshVerbContext(b);
        const disc = await draw.circle(bctx, { center: [4, 3, -1], radius: 1.5, normal: [0, 0, 1] });
        expect(disc.ok).toBe(true);
        expect((await offset(bctx, { mode: 'push', faceIds: [disc.created.faces[0]], distance: 4 })).ok).toBe(true);
        return { a, b };
    }

    for (const [name, verb] of [['unite', unite], ['intersect', intersect]] as const) {
        it(`${name}: A with B measures as B with A`, async () => {
            const ab = await pair();
            const ba = await pair();
            const r1 = await verb(meshVerbContext(ab.a), { other: ab.b });
            const r2 = await verb(meshVerbContext(ba.b), { other: ba.a });
            expect(r1.ok, r1.error?.code).toBe(true);
            expect(r2.ok, r2.error?.code).toBe(true);
            expectSimilar(read(ab.a), read(ba.b), 1, `${name} order`);
        });
    }

    it('a box drawn as a cuboid, and as a rectangle pushed up', async () => {
        const drawn = await cuboid([0, 0, 0], [4, 3, 2]);
        const pushed = new HalfEdgeMesh();
        const ctx = meshVerbContext(pushed);
        const r = await draw.rectangle(ctx, { corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] });
        expect(r.ok).toBe(true);
        // The rectangle's front faces up (+Z, its corners counterclockwise), so a push of 2 raises it.
        const n = kernelQuery(pushed).face(r.created.faces[0])!.normal!;
        const p = await offset(ctx, { mode: 'push', faceIds: [r.created.faces[0]], distance: n[2] > 0 ? 2 : -2 });
        expect(p.ok, p.error?.code).toBe(true);
        expectSimilar(read(drawn), read(pushed), 1, 'cuboid vs pushed rectangle');
        expect(kernelQuery(pushed).bounds()).toEqual(kernelQuery(drawn).bounds());
    });
});

describe('metamorphic: identities', () => {
    for (const { name, build } of BUILDS) {
        it(`${name}: save then load is the same model`, async () => {
            const mesh = await build(IDENTITY);
            // Compared as the text a file holds (JSON has no −0, so a
            // coordinate of −0 saves and loads as 0).
            const text = JSON.stringify(saveMesh(mesh));
            const loaded = loadMesh(JSON.parse(text));
            expect(loaded.ok).toBe(true);
            if (!loaded.ok) return;
            expect(JSON.stringify(saveMesh(loaded.mesh))).toBe(text);
            expectSimilar(read(mesh), read(loaded.mesh), 1, 'loaded');
        });
    }

    it('undo then redo of each construction step gives back the same model', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        expect((await draw.cuboid(ctx, { base: { kind: 'rectangle', corners: [[0, 0, 0], [4, 0, 0], [4, 3, 0], [0, 3, 0]] }, height: 2 })).ok).toBe(true);
        const disc = await draw.circle(ctx, { center: [2, 1.5, 2], radius: 0.75, normal: [0, 0, 1] });
        expect(disc.ok).toBe(true);
        const steps = [() => offset(ctx, { mode: 'push', faceIds: [disc.created.faces[0]], distance: 1 })];
        for (const step of steps) {
            const r = await step();
            expect(r.ok, r.error?.code).toBe(true);
            const after = JSON.stringify(saveMesh(mesh));
            expect(ctx.commandManager.undo()).toBe(true);
            expect(ctx.commandManager.redo()).toBe(true);
            expect(JSON.stringify(saveMesh(mesh))).toBe(after);
        }
    });
});

describe('metamorphic: exact development keeps lengths and areas', () => {
    /** Length of a page path. */
    const pathLength = (path: readonly (readonly [number, number])[]) => path.slice(1).reduce((s, p, i) => s + Math.hypot(p[0] - path[i][0], p[1] - path[i][1]), 0);
    /** Signed area of a page loop (shoelace formula). */
    const loopArea = (loop: readonly (readonly [number, number])[]) => loop.reduce((s, p, i) => {
        const n = loop[(i + 1) % loop.length];
        return s + (p[0] * n[1] - n[0] * p[1]) / 2;
    }, 0);

    const SHEETS: { name: string; build: () => Promise<HalfEdgeMesh> }[] = [
        { name: 'a box', build: async () => BUILDS[1].build(IDENTITY) },
        {
            name: 'a cylindrical sheet developed from a rail',
            build: async () => {
                const mesh = new HalfEdgeMesh();
                expect((await develop(meshVerbContext(mesh), { kind: 'rail', rail: [[0, 0, 0], [1, 1, 0], [2, 1, 0], [3, 0, 0]], family: { kind: 'cylindrical', offset: [0, 0, 2] } })).ok).toBe(true);
                return mesh;
            },
        },
        { name: 'a quarter-turn revolved trapezoid', build: async () => BUILDS[3].build(IDENTITY) },
    ];

    for (const { name, build } of SHEETS) {
        it(`${name}: every exact piece has its edges' lengths and its area on the page`, async () => {
            const mesh = await build();
            const q = kernelQuery(mesh);
            const pattern = unfold(mesh);
            const pieces = pattern.islands.flatMap((i) => i.pieces);
            const exact = pieces.filter((p) => p.exact);
            expect(exact.length, `${name}: exact pieces`).toBeGreaterThan(0);
            for (const piece of exact) {
                const face = mesh.faces.get(piece.faceId)!;
                const area = faceSurfaceAreaOrNull(mesh, face);
                const page = Math.abs(loopArea(piece.loops[0])) - piece.loops.slice(1).reduce((s, l) => s + Math.abs(loopArea(l)), 0);
                // The page path is the edge in chords, so it is short of the
                // curve by at most the chords' sag; both are read to 1e-3.
                if (area !== null) expect(Math.abs(page - area) / area, `${piece.faceId}: area on the page`).toBeLessThan(1e-3);
                for (const e of piece.edges) {
                    const length = q.edgeLength(e.halfEdgeId);
                    if (length === null || length === 0) continue;
                    expect(Math.abs(pathLength(e.path) - length) / length, `${piece.faceId} edge ${e.halfEdgeId}: length on the page`).toBeLessThan(1e-3);
                }
            }
        });
    }
});
