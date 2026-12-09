/**
 * The T-junction zip takes its folds from a queue (each vertex's tightest
 * fold, re-read only where a step changed the open edges). It must make
 * the choices the full scan made, ties included: on the curved Booleans,
 * every soup the assembly hands it is zipped to the same way-points, in
 * the same order, as the scan zips it (`resolveTJunctionsByScan`), and
 * the results have the same vertices, edges and faces.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { cylinder, placed, sphere } from '../half-edge/RevolvedSolids.testutil';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { monogonHost } from './TrimmedRailRefit.testutil';
import { meshDifference, meshUnion } from './MeshBoolean';
import { emptyRefitReport } from './TrimmedRailRefit';
import type { BspPolygon } from './BspTree';
import type { ReconciledPolygon } from './ResolveTJunctions';
import type { VertexWeld } from './VertexWeld';
import { resolveTJunctionsByScan } from './ResolveTJunctions.reference.testutil';

/** The assembly's zip, switchable to the scan, and every soup it was given. */
const zip = vi.hoisted(() => ({
    byScan: false,
    soups: [] as Array<{ polygons: readonly BspPolygon[]; weld: VertexWeld | undefined }>,
    /** The real (queued) zip, past the mock. */
    queued: null as null | ((polygons: readonly BspPolygon[], weld?: VertexWeld) => ReconciledPolygon[]),
}));

vi.mock('./ResolveTJunctions', async (importOriginal) => {
    const mod = await importOriginal<typeof import('./ResolveTJunctions')>();
    const { resolveTJunctionsByScan: byScan } = await import('./ResolveTJunctions.reference.testutil');
    zip.queued = mod.resolveTJunctions;
    return {
        ...mod,
        resolveTJunctions: (polygons: readonly BspPolygon[], weld?: VertexWeld): ReconciledPolygon[] => {
            zip.soups.push({ polygons, weld });
            return zip.byScan ? byScan(polygons, weld) : mod.resolveTJunctions(polygons, weld);
        },
    };
});

beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadHostPatchImpl()]);
});

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const box = (min: Vector3, max: Vector3): HalfEdgeMesh => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return m;
};

const FIXTURES: Array<[string, () => { A: HalfEdgeMesh; B: HalfEdgeMesh }]> = [
    ['a drilled box', () => ({ A: box(v(-1, -0.9, 0), v(1.1, 1, 2)), B: placed(cylinder(0.5, 4), { translate: v(0.07, 0.03, -1) }) })],
    ['a frustum notched', () => ({ A: monogonHost('frustum', { radius: 5, height: 8, taper: 0.6 }).mesh, B: box(v(-1.5, 3, 4.8), v(1.5, 7, 10.4)) })],
    ['a sphere through a box', () => ({ A: box(v(-0.45, -0.4, 0.1), v(0.55, 0.6, 2)), B: sphere(1) })],
    ['crossing cylinders', () => ({
        A: placed(cylinder(0.6, 4), { translate: v(0, 0, -2) }),
        B: placed(cylinder(0.45, 4), { rotateY: Math.PI / 2, translate: v(-2, 0.05, 0.02) }),
    })],
];

/** A zipped soup as plain numbers: each fragment's positions and way-point flags. */
const flat = (polys: readonly ReconciledPolygon[]) =>
    polys.map((p) => ({ at: p.vertices.flatMap((q) => [q.x, q.y, q.z]), waypoint: p.waypoint ?? null }));

const counts = (m: HalfEdgeMesh) => [m.vertices.size, m.halfEdges.size, m.faces.size];

describe('resolveTJunctions — the fold queue zips as the full scan did', () => {
    it('the reference zips cracks as wide as the real one', async () => {
        const real = await vi.importActual<typeof import('./ResolveTJunctions')>('./ResolveTJunctions');
        expect(real.CRACK_WIDTH_IN_BANDS).toBe(8);
    });

    for (const [name, make] of FIXTURES) {
        // The crossing cylinders' union adds half a minute and nothing the
        // difference does not already exercise.
        const ops = ([['difference', meshDifference], ['union', meshUnion]] as const)
            .filter(([op]) => op === 'difference' || name !== 'crossing cylinders');
        for (const [op, run] of ops) {
            it(`${name}, ${op}: the same way-points on every soup, and the same result`, () => {
                const result = (byScan: boolean) => {
                    zip.byScan = byScan;
                    zip.soups.length = 0;
                    const { A, B } = make();
                    const r = run(A, B, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
                    return { r, soups: [...zip.soups] };
                };
                const scan = result(true);
                const queued = result(false);
                zip.byScan = false;
                expect(queued.r.ok).toBe(scan.r.ok);
                if (queued.r.ok && scan.r.ok) expect(counts(queued.r.mesh)).toEqual(counts(scan.r.mesh));
                expect(queued.soups.length).toBe(scan.soups.length);
                // Each soup the queued run zipped, zipped again by the scan
                // with the same weld (a lookup of a vertex it has seen
                // changes nothing).
                let waypoints = 0;
                for (const { polygons, weld } of queued.soups) {
                    const mine = flat(zip.queued!(polygons, weld));
                    const theirs = flat(resolveTJunctionsByScan(polygons, weld));
                    expect(mine).toEqual(theirs);
                    waypoints += theirs.reduce((n, p) => n + (p.waypoint?.filter(Boolean).length ?? 0), 0);
                }
                // The fixtures do exercise the zip.
                if (name !== 'a frustum notched') expect(waypoints).toBeGreaterThan(0);
                // Each Boolean runs twice, and every soup is zipped by the
                // scan once more: 3–20 s alone.
            }, 120_000);
        }
    }
});

describe('resolveTJunctions — the fold queue breaks ties as the full scan did', () => {
    // Seams along the x axis, each side split at sixteenths and lifted off
    // the seam by one of a few powers of two: every distance off a seam is
    // exact, so equal folds compete for the same edges again and again.
    const LIFT = [0, 2 ** -21, -(2 ** -21), 2 ** -20, -(2 ** -20)];
    const rng = (seed: number) => () => {
        seed = (seed * 1103515245 + 12345) % 2 ** 31;
        return seed / 2 ** 31;
    };
    const Z = new Vector3(0, 0, 1);
    const soupOf = (seed: number): BspPolygon[] => {
        const r = rng(seed);
        const splits = (i: number): Vector3[] => {
            const out: Vector3[] = [];
            for (let k = 1; k < 16; k++) {
                if (r() < 0.3) out.push(new Vector3(i + k / 16, LIFT[Math.floor(r() * LIFT.length)], 0));
            }
            return out;
        };
        const polys: BspPolygon[] = [];
        for (let i = 0; i < 4; i++) {
            const a = new Vector3(i, 0, 0), b = new Vector3(i + 1, 0, 0);
            polys.push({ vertices: [a, ...splits(i), b, new Vector3(i + 0.5, -1, 0)], normal: Z });
            polys.push({ vertices: [b, ...splits(i).reverse(), a, new Vector3(i + 0.5, 1, 0)], normal: Z });
        }
        return polys;
    };

    it('on 300 seeded soups of seams with exact, equal distances', () => {
        let zipped = 0;
        for (let seed = 1; seed <= 300; seed++) {
            const soup = soupOf(seed);
            const theirs = flat(resolveTJunctionsByScan(soup));
            expect(flat(zip.queued!(soup)), `seed ${seed}`).toEqual(theirs);
            if (theirs.some((p) => p.waypoint)) zipped++;
        }
        expect(zipped).toBeGreaterThan(250);
    });
});
