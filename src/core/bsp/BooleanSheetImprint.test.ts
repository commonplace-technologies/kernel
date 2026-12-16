/**
 * ADR-110 Q6 (with ADR-108 D8) — a Boolean on a solid that carries a sheet
 * runs on the closed shells, and the sheet is IMPRINTED on the result
 * (`SheetImprint.carrySheetsOntoResult`): cut where the other operand's
 * surface crosses it, the piece inside the other operand removed (a union
 * fills it, a difference cuts it away; an intersection keeps only what is
 * inside it), the result's faces cut where the sheet's new edges cross
 * them, and every sheet edge lying along a result edge joined to it as a
 * new use. Never refused.
 *
 * - a fin drawn with the Line tool on a box's upright: a difference that
 *   notches the box's corner through the fin's edge, a difference through
 *   the fin alone, a union that crosses the fin, an intersection that
 *   clips it;
 * - the hand-built fixtures: a fin on the upright; fins on two edges that
 *   meet at a corner; an inner wall cut by a channel (its top joined to the
 *   channel's floor); a flange on a cylinder's rim, cut through the rim and
 *   through the flange alone (with the curved re-fit).
 *
 * Each in three frames (axis-aligned; rotated, off the origin; building
 * scale, tilted, off the origin), with validator rules 1–30, the volume of
 * the shells and the sheet's area in closed form, and ADR-110 D5's counts.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { addOrientedCuboidShell } from '../half-edge/CuboidBuilder';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { collectRadialRing, edgeStoresRadialRing, radialEdgeOpsOrNull } from '../half-edge/RadialRingCore';
import {
    RADIAL_FRAMES, at, boxWithFin, boxWithInnerWall, boxWithTwoFins, cylinderWithFlange, type RadialFrame,
} from '../half-edge/RadialFixtures.testutil';
import { computeFaceSurfaceArea } from '../half-edge/FaceArea';
import { loadCommitImprint } from '../half-edge/CommitImprintCore';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { resolveDrawVertex } from '../controller/DrawCommit';
import { SnapshotCommand } from '../commands/MeshCommands';
import { MeshHistory } from '../commands/MeshHistory';
import { loadKernel } from '../kernelLoad';
import { emptyRefitReport, meshDifference, meshIntersection, meshUnion, type BooleanResult } from './MeshBoolean';

const EVERY_RULE = {
    checkRotationClosure: true,
    checkCoplanarFold: true,
    checkLoopMembership: true,
    checkFaceLiveness: true,
    checkRotationRing: true,
    checkRadialRing: true,
    checkComplexCounts: true,
} as const;

beforeAll(async () => {
    await loadKernel();
    await loadCommitImprint();
    await loadDevelopedArcEvaluator();
}, 120_000);

const DEG20 = (20 * Math.PI) / 180;

/** A box [x0, x1] × [y0, y1] × [z0, z1] in frame `f`. */
function cuboid(f: RadialFrame, x0: number, x1: number, y0: number, y1: number, z0: number, z1: number): HalfEdgeMesh {
    const m = new HalfEdgeMesh();
    addOrientedCuboidShell(m, [at(f, x0, y0, z0), at(f, x1, y0, z0), at(f, x1, y1, z0), at(f, x0, y1, z0)], (z1 - z0) * f.s);
    return m;
}

/** The box [0, 2]³ with a fin drawn on its upright x = y = 2 with the Line tool's commit, leaning 20° out of x = 2. */
function boxWithDrawnFin(f: RadialFrame): HalfEdgeMesh {
    const mesh = cuboid(f, 0, 2, 0, 2, 0, 2);
    const cm = new MeshHistory();
    const dx = 1.2 * Math.sin(DEG20), dy = -1.2 * Math.cos(DEG20);
    const c = [at(f, 2, 2, 0), at(f, 2, 2, 2), at(f, 2 + dx, 2 + dy, 2), at(f, 2 + dx, 2 + dy, 0)];
    for (let i = 0; i < 4; i++) {
        const a = c[i], b = c[(i + 1) % 4];
        cm.execute(new SnapshotCommand(mesh, () => {
            const v1 = resolveDrawVertex(mesh, a);
            const v2 = resolveDrawVertex(mesh, b);
            if (v1 !== v2) sketchDrawSegment(mesh, v1, v2);
        }, 'Draw Line'));
    }
    expect([...mesh.halfEdges.values()].some((h) => edgeStoresRadialRing(h))).toBe(true);
    return mesh;
}

/** The faces with a free side (the sheets). */
const sheetFaces = (mesh: HalfEdgeMesh): Face[] =>
    [...mesh.faces.values()].filter((face) => mesh.getFaceEdges(face).some((h) => !h.twin!.face));

/** The volume of the closed shells alone. */
const shellVolume = (mesh: HalfEdgeMesh): number =>
    computeSignedVolume(radialEdgeOpsOrNull()!.closedShellsCopy(mesh));

/** The edges that store a ring (one half each), with their ring sizes. */
function rings(mesh: HalfEdgeMesh): Array<{ h: HalfEdge; size: number }> {
    const out: Array<{ h: HalfEdge; size: number }> = [];
    const seen = new Set<HalfEdge>();
    for (const h of mesh.halfEdges.values()) {
        if (!edgeStoresRadialRing(h) || seen.has(h)) continue;
        const ring = collectRadialRing(h, mesh.loopWalkBound(), 'test');
        for (const m of ring) { seen.add(m); if (m.twin) seen.add(m.twin); }
        out.push({ h, size: ring.length });
    }
    return out;
}

/** The checks every result passes; returns the result mesh. */
function expectImprinted(
    r: BooleanResult, f: RadialFrame,
    want: { attached: number; loose?: number; volume: number; areas: number[]; b?: [number, number, number]; volumeTol?: number },
): HalfEdgeMesh {
    expect(r.ok, r.ok ? '' : r.detail).toBe(true);
    if (!r.ok) throw new Error('refused');
    const mesh = r.mesh;
    expect(r.sheets).toEqual({ attached: want.attached, loose: want.loose ?? 0 });
    expect(validateMesh(mesh, undefined, EVERY_RULE)).toEqual([]);
    expect(validateMesh(mesh, '+1', { ...EVERY_RULE, expectClosed: true })).toEqual([]);
    const v = want.volume * f.s ** 3;
    expect(Math.abs(shellVolume(mesh) - v)).toBeLessThan((want.volumeTol ?? 1e-9) * v);
    const areas = sheetFaces(mesh).map((face) => computeFaceSurfaceArea(mesh, face) / f.s ** 2).sort((a, b) => a - b);
    expect(areas).toHaveLength(want.areas.length);
    const expected = [...want.areas].sort((a, b) => a - b);
    for (let i = 0; i < areas.length; i++) expect(areas[i]).toBeCloseTo(expected[i], 6);
    // Each join is a stored ring of three: the solid's two faces and the sheet.
    const rs = rings(mesh);
    expect(rs.length).toBeGreaterThanOrEqual(want.attached);
    if (want.b) {
        const c = radialEdgeOpsOrNull()!.radialCounts(mesh);
        expect([c.b0, c.b1, c.b2]).toEqual(want.b);
    }
    // Save / load round-trips the rings.
    const copy = new HalfEdgeMesh();
    copy.fromJSON(mesh.toJSON());
    expect(JSON.stringify(copy.toJSON())).toBe(JSON.stringify(mesh.toJSON()));
    return mesh;
}

/**
 * The area of a fin of width 1.2 and height 2 running along `d` (a unit
 * direction in the frame's xy-plane) from the upright x = y = 2, less the
 * part inside the box [x0, x1] × [y0, y1] × [z0, z1].
 */
function finAreaLess(d: [number, number], box: [number, number, number, number, number, number]): number {
    const [x0, x1, y0, y1, z0, z1] = box;
    let lo = 0, hi = 1.2;
    for (const [c0, c1, dc] of [[x0, x1, d[0]], [y0, y1, d[1]]] as const) {
        if (Math.abs(dc) < 1e-12) { if (2 < c0 || 2 > c1) return 2.4; continue; }
        const a = (c0 - 2) / dc, b = (c1 - 2) / dc;
        lo = Math.max(lo, Math.min(a, b));
        hi = Math.min(hi, Math.max(a, b));
    }
    const s = Math.max(0, hi - lo);
    const z = Math.max(0, Math.min(2, z1) - Math.max(0, z0));
    return 2.4 - s * z;
}

const DRAWN: [number, number] = [Math.sin(DEG20), -Math.cos(DEG20)];
const HAND: [number, number] = [Math.cos(DEG20), -Math.sin(DEG20)];

for (const [name, f] of Object.entries(RADIAL_FRAMES)) {
    describe(`ADR-110 Q6 — a Boolean imprints a fin drawn on a box — ${name}`, () => {
        it('a difference that notches the corner through the fin\'s edge: the fin is notched with it, joined to both pieces of the upright', () => {
            const cut: [number, number, number, number, number, number] = [1.5, 2.5, 1.5, 2.5, 0.5, 1.5];
            const mesh = expectImprinted(meshDifference(boxWithDrawnFin(f), cuboid(f, ...cut)), f, {
                attached: 2, volume: 8 - 0.25, areas: [finAreaLess(DRAWN, cut)], b: [1, 1, 1],
            });
            const [fin] = sheetFaces(mesh);
            expect(mesh.getFaceVertices(fin)).toHaveLength(8);
            // The two stretches of the upright left: z ∈ [0, 0.5] and [1.5, 2], each a ring of three.
            const lengths = rings(mesh).map(({ h, size }) => [size, +(h.vertex.position.distanceTo(h.twin!.vertex.position) / f.s).toFixed(6)]);
            expect(lengths.sort()).toEqual([[3, 0.5], [3, 0.5]]);
        });

        it('a difference through the fin alone: a hole in the fin, the fin still on the whole upright', () => {
            const cut: [number, number, number, number, number, number] = [2.1, 3, 1.0, 1.4, 0.8, 1.2];
            expectImprinted(meshDifference(boxWithDrawnFin(f), cuboid(f, ...cut)), f, {
                attached: 1, volume: 8, areas: [finAreaLess(DRAWN, cut)], b: [1, 1, 1],
            });
        });

        it('a union that crosses the fin: the fin\'s piece inside the other solid goes, and it is joined to that solid\'s wall', () => {
            const cut: [number, number, number, number, number, number] = [1.5, 3, 0.5, 1.5, 0.5, 1.5];
            const mesh = expectImprinted(meshUnion(boxWithDrawnFin(f), cuboid(f, ...cut)), f, {
                attached: 2, volume: 9, areas: [finAreaLess(DRAWN, cut)], b: [1, 1, 1],
            });
            expect(rings(mesh).map((r) => r.size)).toEqual([3, 3]);
        });

        it('an intersection that clips the fin: the piece outside the other solid goes', () => {
            const cut: [number, number, number, number, number, number] = [1, 2.3, 1, 3, -1, 3];
            // Kept: the fin inside [1, 2.3] × [1, 3], s ≤ 0.3 / sin 20°.
            const kept = 2 * (0.3 / Math.sin(DEG20));
            expectImprinted(meshIntersection(boxWithDrawnFin(f), cuboid(f, ...cut)), f, {
                attached: 1, volume: 2, areas: [kept], b: [1, 0, 1],
            });
        });

        it('a Boolean clear of the fin rejoins it whole (the phase 3 carry, unchanged)', () => {
            expectImprinted(meshDifference(boxWithDrawnFin(f), cuboid(f, -0.5, 0.8, -0.5, 0.8, 1, 3)), f, {
                attached: 1, volume: 8 - 0.8 * 0.8, areas: [2.4], b: [1, 0, 1],
            });
        });
    });

    describe(`ADR-110 Q6 — the hand-built fixtures — ${name}`, () => {
        it('a fin on the upright, the corner notched through its edge', () => {
            const cut: [number, number, number, number, number, number] = [1.5, 2.5, 1.5, 2.5, 0.5, 1.5];
            expectImprinted(meshDifference(boxWithFin(f).mesh, cuboid(f, ...cut)), f, {
                attached: 2, volume: 8 - 0.25, areas: [finAreaLess(HAND, cut)], b: [1, 1, 1],
            });
        });

        it('two fins meeting at a corner, the corner cut away: each is notched, and joined where its edge is left', () => {
            // The top fin leans 45° up from the top edge y = z = 2; inside
            // the cutter it runs x ∈ [1.5, 2] and up to z = 2.4, which is
            // 0.4·√2 along it.
            const cut: [number, number, number, number, number, number] = [1.5, 2.5, 1.5, 2.6, 1.5, 2.4];
            const top = 2.4 - 0.5 * 0.4 * Math.SQRT2;
            expectImprinted(meshDifference(boxWithTwoFins(f).mesh, cuboid(f, ...cut)), f, {
                attached: 2, volume: 8 - 0.5 * 0.5 * 0.5, areas: [finAreaLess(HAND, cut), top], b: [1, 0, 1],
            });
        });

        it('an inner wall cut by a channel: the wall\'s top is joined to the channel\'s floor, which it divides (b₂ = 2)', () => {
            const mesh = expectImprinted(meshDifference(boxWithInnerWall(f).mesh, cuboid(f, 0.5, 1.5, -1, 2, 0.5, 2)), f, {
                attached: 4, volume: 2 - 0.5, areas: [0.5], b: [1, 0, 2],
            });
            expect(rings(mesh).map((r) => r.size)).toEqual([3, 3, 3, 3]);
        });
    });

    describe(`ADR-110 Q6 — a flange on a cylinder's rim, with the curved re-fit — ${name}`, () => {
        /** The annulus of radii 1 and 2 less what lies in x ≥ x0, |y| ≤ 0.3. */
        const flangeLess = (x0: number): number => {
            const n = 20_000;
            let cut = 0;
            for (let i = 0; i < n; i++) {
                const y = -0.3 + (0.6 * (i + 0.5)) / n;
                const outer = Math.sqrt(4 - y * y), inner = Math.sqrt(1 - y * y);
                cut += Math.max(0, outer - Math.max(inner, x0)) * (0.6 / n);
            }
            return 3 * Math.PI - cut;
        };
        const run = (x0: number) => {
            const { mesh } = cylinderWithFlange(f);
            const cutter = cuboid(f, x0, 3, -0.3, 0.3, 1.5, 3);
            const report = emptyRefitReport();
            const r = meshDifference(mesh, cutter, { refitCurvedFaces: true, refitReport: report });
            expect(report.stillFacetedCount).toBe(0);
            // The cylinder alone, cut the same way: the shells must agree.
            const plain = cylinderWithFlange(f).mesh;
            const shells = radialEdgeOpsOrNull()!.closedShellsCopy(plain);
            const bare = meshDifference(shells, cuboid(f, x0, 3, -0.3, 0.3, 1.5, 3), { refitCurvedFaces: true });
            if (!bare.ok) throw new Error(bare.detail);
            return { r, volume: computeSignedVolume(bare.mesh) / f.s ** 3 };
        };

        it('a cut through the rim and the flange: the flange\'s hole is split at the cut and joined to both arcs of the rim left', () => {
            const { r, volume } = run(0.8);
            const mesh = expectImprinted(r, f, { attached: 2, volume, areas: [flangeLess(0.8)], b: [1, 0, 1] });
            const arcs = rings(mesh).filter(({ h }) => h.curve.type === 'arc');
            expect(arcs.map((a) => a.size)).toEqual([3, 3]);
        });

        it('a cut through the flange alone: a bite out of its rim, the hole still joined to the whole circle', () => {
            const { r, volume } = run(1.4);
            const mesh = expectImprinted(r, f, { attached: 1, volume, areas: [flangeLess(1.4)], b: [1, 0, 1] });
            const [ring] = rings(mesh);
            expect(ring.h.vertex).toBe(ring.h.twin!.vertex);
        });
    });
}

