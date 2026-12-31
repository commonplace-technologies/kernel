/**
 * ADR-108 K5 — section cuts are exact (`SectionCut.ts`).
 *
 * Every solid kind (a right cylinder cut square to its axis and tilted,
 * through its caps; a frustum's circle, ellipse, hyperbola and parabola; a
 * digon band; a `trimmed-rail` wall; a box; a concave prism; holed
 * solids), in three frames (axis-aligned; rotated, tilted and off the
 * origin; building scale, tilted and off the origin), plus the strip
 * clip, the cut through a face or along an edge, the open sheet, the cost
 * and the cache.
 *
 * Ground truth is never the cut: every loop point and every curve sample
 * is checked against the plane's equation and the solid's own implicit
 * equations, every loop's area against its closed form, and the fill
 * against the exact area within the render deviation along the perimeter.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector2, Vector3 } from '../math/linear';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { renderDeviationFor } from '../half-edge/RenderDeviation';
import { scaleFor } from '../math/ScaleRelativeTolerance';
import { FRAMES, U_FOOTPRINT, buildPrism, footprintArea, type Frame } from '../half-edge/ConcavePrismFixtures.testutil';
import { digonHost, localBox, monogonHost, refit } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import {
    SECTION_CUT_STATS, SectionCutCache, clipRingsToHalfPlane, cutSection, sectionLoopArea,
    type SectionCutBody, type SectionCutFrame, type SectionCutResult, type SectionLoop, type SectionRegion,
} from './SectionCut';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
});

// ─── Geometry helpers ────────────────────────────────────────────────

/** A 5 mm chord. */
const DEV = 5e-3;
const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);

function ringArea(ring: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += (ring[j].x - ring[i].x) * (ring[j].y + ring[i].y);
    return a / 2;
}
const regionArea = (r: SectionRegion) => ringArea(r.outer) + r.holes.reduce((s, h) => s + ringArea(h), 0);
function perimeter(r: SectionRegion): number {
    let p = 0;
    for (const ring of [r.outer, ...r.holes]) for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) p += ring[i].distanceTo(ring[j]);
    return p;
}

/** A frame's world matrix: its rigid part times its uniform scale. */
const worldOf = (f: Frame) => f.matrix.clone().multiply(new Matrix4().makeScale(f.scale, f.scale, f.scale));

/**
 * The cut through `origin` facing `normal` (world): `x` horizontal and to
 * the right seen from the viewing side (`Z × normal`, or +X for a plan),
 * `y = z × x`.
 */
function frameAt(origin: Vector3, normal: Vector3, strip: Partial<SectionCutFrame> = {}): SectionCutFrame {
    const z = normal.clone().normalize();
    const a = new Vector3(0, 0, 1).cross(z);
    const x = a.lengthSq() < 1e-12 ? new Vector3(1, 0, 0) : a.normalize();
    x.addScaledVector(z, -x.dot(z)).normalize();
    return { origin: origin.clone(), x, y: z.clone().cross(x), z, ...strip };
}

/** A cut through local `origin`, facing local `normal`, placed by `world`. */
function frameIn(world: Matrix4, origin: Vector3, normal: Vector3): SectionCutFrame {
    return frameAt(origin.clone().applyMatrix4(world), normal.clone().normalize().transformDirection(world));
}

const frameOf = (fr: SectionCutFrame) => ({ origin: fr.origin, xAxis: fr.x, yAxis: fr.y });

/**
 * Every point of every loop (its samples, and each curve at 33 parameters)
 * lies on the plane and on the solid within `1e-9 × scale`.
 */
function expectOnSolidAndPlane(
    cut: SectionCutResult, fr: SectionCutFrame, world: Matrix4, scale: number,
    onSolid: (local: Vector3) => number, worldScale: number,
): void {
    const inv = world.clone().invert();
    const tol = 1e-9 * worldScale;
    let checked = 0;
    for (const loop of cut.loops) {
        const pts = [...loop.points];
        for (const c of loop.curves) for (let i = 0; i <= 32; i++) pts.push(c.point(i / 32));
        for (const P of pts) {
            expect(Math.abs(P.clone().sub(fr.origin).dot(fr.z))).toBeLessThan(tol);
            expect(onSolid(P.clone().applyMatrix4(inv)) * scale).toBeLessThan(tol);
            checked++;
        }
    }
    expect(checked).toBeGreaterThan(0);
}

/** The loops enclose `area` exactly, and the fill is within the render deviation along the perimeter of it. */
function expectArea(cut: SectionCutResult, fr: SectionCutFrame, area: number): void {
    const exact = cut.loops.reduce((s, l) => s + sectionLoopArea(l, frameOf(fr)), 0);
    expect(Math.abs(exact - area) / area).toBeLessThan(1e-9);
    const fill = cut.regions.reduce((s, r) => s + regionArea(r), 0);
    const per = cut.regions.reduce((s, r) => s + perimeter(r), 0);
    const pts = cut.loops.flatMap((l) => [...l.points]);
    expect(Math.abs(fill - area)).toBeLessThanOrEqual(per * renderDeviationFor(scaleFor(pts) / 2));
}

const kinds = (cut: SectionCutResult) => cut.loops.map((l) => l.curves.map((c) => c.record.kind).sort().join('+')).sort();

/** A right frustum (cylinder when `R1 = R0`) on z ∈ [0, H], axis z. */
function revolutionSolid(R0: number, R1: number, H: number) {
    return (q: Vector3): number => {
        const r = R0 + (R1 - R0) * (q.z / H);
        const slant = Math.hypot(1, (R1 - R0) / H);
        return Math.min(Math.abs(Math.hypot(q.x, q.y) - r) / slant, Math.abs(q.z), Math.abs(q.z - H));
    };
}

/** An axis-aligned box. */
function boxSolid(min: Vector3, max: Vector3) {
    return (q: Vector3): number => Math.min(
        Math.abs(q.x - min.x), Math.abs(q.x - max.x), Math.abs(q.y - min.y),
        Math.abs(q.y - max.y), Math.abs(q.z - min.z), Math.abs(q.z - max.z),
    );
}

const R = 2, H = 4;
const body = (mesh: HalfEdgeMesh, world: Matrix4 | null): SectionCutBody[] => [{ mesh, matrix: world }];

function cylinderBodies(f: Frame, baked: boolean): { bodies: SectionCutBody[]; world: Matrix4 } {
    const world = worldOf(f);
    if (!baked) return { bodies: body(monogonHost('cyl', { radius: R, height: H }).mesh, world), world };
    const center = v3(0, 0, 0).applyMatrix4(world);
    const axis = v3(0, 0, 1).transformDirection(world);
    const mesh = monogonHost('cyl', { radius: R * f.scale, height: H * f.scale, center, axis }).mesh;
    return { bodies: body(mesh, null), world };
}

const boxMesh = (min: Vector3, max: Vector3) => {
    const m = new HalfEdgeMesh();
    addCuboidShell(m, { min, max });
    return m;
};

// ─── Every solid kind, in every frame ────────────────────────────────

for (const f of FRAMES) {
    const s = f.scale;
    const world = worldOf(f);

    describe(`section cut — a right cylinder: ${f.name}`, () => {
        for (const baked of [false, true]) {
            const how = baked ? 'built in place' : 'placed';
            it(`[${how}] square to the axis: one circle, πR²`, () => {
                const { bodies, world: w } = cylinderBodies(f, baked);
                const fr = frameIn(w, v3(0.3, -0.2, 1.3), v3(0, 0, 1));
                const cut = cutSection(bodies, fr);
                expect(kinds(cut)).toEqual(['circle']);
                expectOnSolidAndPlane(cut, fr, w, s, revolutionSolid(R, R, H), H * s);
                expectArea(cut, fr, Math.PI * R * R * s * s);
            });
            it(`[${how}] tilted 0.3 rad: one ellipse, πR²/cos α`, () => {
                const { bodies, world: w } = cylinderBodies(f, baked);
                const al = 0.3;
                const fr = frameIn(w, v3(0, 0, 2), v3(Math.sin(al), 0, Math.cos(al)));
                const cut = cutSection(bodies, fr);
                expect(kinds(cut)).toEqual(['ellipse']);
                expectOnSolidAndPlane(cut, fr, w, s, revolutionSolid(R, R, H), H * s);
                expectArea(cut, fr, (Math.PI * R * R * s * s) / Math.cos(al));
            });
        }
        it('through both caps: two ellipse arcs and two cap chords', () => {
            const { bodies } = cylinderBodies(f, false);
            const tanA = 1.5, al = Math.atan(tanA);
            const fr = frameIn(world, v3(0, 0, 2), v3(Math.sin(al), 0, Math.cos(al)));
            const cut = cutSection(bodies, fr);
            expect(kinds(cut)).toEqual(['ellipse+ellipse+segment+segment']);
            expectOnSolidAndPlane(cut, fr, world, s, revolutionSolid(R, R, H), H * s);
            const a = 2 / tanA;
            const strip = Math.PI * R * R - 2 * (R * R * Math.acos(a / R) - a * Math.sqrt(R * R - a * a));
            expectArea(cut, fr, (strip / Math.cos(al)) * s * s);
        });
    });

    describe(`section cut — a frustum (R 2 → 1 over 4): ${f.name}`, () => {
        const R0 = 2, R1 = 1;
        const t = (R0 - R1) / H;
        const frustum = () => body(monogonHost('frustum', { radius: R0, height: H, taper: R1 / R0 }).mesh, world);
        const onSolid = revolutionSolid(R0, R1, H);
        it('square to the axis: a circle', () => {
            const fr = frameIn(world, v3(0, 0, 1.6), v3(0, 0, 1));
            const cut = cutSection(frustum(), fr);
            expect(kinds(cut)).toEqual(['circle']);
            expectOnSolidAndPlane(cut, fr, world, s, onSolid, H * s);
            const r = R0 + (R1 - R0) * (1.6 / H);
            expectArea(cut, fr, Math.PI * r * r * s * s);
        });
        it('tilted: an ellipse', () => {
            const al = 0.3, zc = 2;
            const fr = frameIn(world, v3(0, 0, zc), v3(Math.sin(al), 0, Math.cos(al)));
            const cut = cutSection(frustum(), fr);
            expect(kinds(cut)).toEqual(['ellipse']);
            expectOnSolidAndPlane(cut, fr, world, s, onSolid, H * s);
            const z0 = R0 / t - zc, m = Math.tan(al);
            const area = (Math.PI * t * t * z0 * z0 * Math.sqrt(1 + m * m)) / (1 - t * t * m * m) ** 1.5;
            expectArea(cut, fr, area * s * s);
        });
        it('parallel to the axis: a hyperbola and two cap chords', () => {
            const c = 0.6;
            const fr = frameIn(world, v3(c, 0, 2), v3(1, 0, 0));
            const cut = cutSection(frustum(), fr);
            const recs = cut.loops.flatMap((l) => l.curves.map((cv) => cv.record));
            expect(recs.some((r) => r.kind === 'conic-rational-bezier' && r.conic === 'hyperbola')).toBe(true);
            expectOnSolidAndPlane(cut, fr, world, s, onSolid, H * s);
            const F = (r: number) => 0.5 * (r * Math.sqrt(r * r - c * c) - c * c * Math.log(r + Math.sqrt(r * r - c * c)));
            expectArea(cut, fr, (2 / t) * (F(R0) - F(R1)) * s * s);
        });
        it('parallel to a generator: a parabola', () => {
            const fr = frameIn(world, v3(0.5, 0, 2), v3(4, 0, 1));
            const cut = cutSection(frustum(), fr);
            const recs = cut.loops.flatMap((l) => l.curves.map((cv) => cv.record));
            expect(recs.some((r) => r.kind === 'conic-rational-bezier' && r.conic === 'parabola')).toBe(true);
            expectOnSolidAndPlane(cut, fr, world, s, onSolid, H * s);
            expectArea(cut, fr, Math.sqrt(17) * (2 / 3) * (3 * Math.sqrt(3) - 1) * s * s);
        });
    });

    describe(`section cut — a digon band and a trimmed-rail wall: ${f.name}`, () => {
        it('a digon band square to the axis: two half circles stitched at the seams', () => {
            const fr = frameIn(world, v3(0, 0, 2.5), v3(0, 0, 1));
            const cut = cutSection(body(digonHost(R, H).mesh, world), fr);
            expect(kinds(cut)).toEqual(['circle+circle']);
            expectOnSolidAndPlane(cut, fr, world, s, revolutionSolid(R, R, H), H * s);
            expectArea(cut, fr, Math.PI * R * R * s * s);
        });
        it('a slot cut through a cylinder: the wall\'s arc and the slot\'s three sides', () => {
            const host = monogonHost('cyl', { radius: R, height: H });
            const { mesh } = refit(host, localBox(host, v3(1.2, -0.8, -1), v3(3, 0.8, H + 1)));
            const fr = frameIn(world, v3(0, 0, 1.7), v3(0, 0, 1));
            const cut = cutSection(body(mesh, world), fr);
            expect(cut.loops.flatMap((l) => l.curves).some((c) => mesh.faces.get(c.faceId)?.surface.kind === 'trimmed-rail')).toBe(true);
            const cyl = revolutionSolid(R, R, H);
            expectOnSolidAndPlane(cut, fr, world, s,
                (q) => Math.min(cyl(q), Math.abs(q.x - 1.2), Math.abs(q.y - 0.8), Math.abs(q.y + 0.8)), H * s);
            const G = (y: number) => 0.5 * (y * Math.sqrt(R * R - y * y) + R * R * Math.asin(y / R));
            expectArea(cut, fr, (Math.PI * R * R - (G(0.8) - G(-0.8) - 1.2 * 1.6)) * s * s);
        });
    });

    describe(`section cut — boxes, prisms and holes: ${f.name}`, () => {
        const min = v3(0, 0, 0), max = v3(4, 4, 3);
        it('a box, square: 4 × 4; oblique: 16 / n_z', () => {
            let fr = frameIn(world, v3(2, 2, 1.1), v3(0, 0, 1));
            let cut = cutSection(body(boxMesh(min, max), world), fr);
            expect(kinds(cut)).toEqual(['segment+segment+segment+segment']);
            expectOnSolidAndPlane(cut, fr, world, s, boxSolid(min, max), 5 * s);
            expectArea(cut, fr, 16 * s * s);
            const n = v3(0.11, -0.27, 1).normalize();
            fr = frameIn(world, v3(2, 2, 1.5), n);
            cut = cutSection(body(boxMesh(min, max), world), fr);
            expectArea(cut, fr, (16 * s * s) / n.z);
        });
        it('a concave prism across both arms: two loops, two regions of 1 × 1', () => {
            const fr = frameIn(world, v3(1.5, 2, 0.5), v3(0, 1, 0));
            const cut = cutSection(body(buildPrism(U_FOOTPRINT, f), null), fr);
            expect(cut.loops).toHaveLength(2);
            expect(cut.regions).toHaveLength(2);
            for (const r of cut.regions) expect(regionArea(r) / (s * s)).toBeCloseTo(1, 9);
            const square = cutSection(body(buildPrism(U_FOOTPRINT, f), null), frameIn(world, v3(1.5, 1.5, 0.4), v3(0, 0, 1)));
            expect(kinds(square)).toEqual([Array(8).fill('segment').join('+')]);
            expect(square.regions[0].holes).toEqual([]);
            expectArea(square, frameIn(world, v3(1.5, 1.5, 0.4), v3(0, 0, 1)), footprintArea(U_FOOTPRINT) * s * s);
        });
        it('a box with a round tunnel: one region with a circular hole, 16 − πr²', () => {
            const drill = monogonHost('drill', { radius: 0.9, height: 5, center: v3(0.3, -0.2, -1) });
            const res = meshDifference(boxMesh(v3(-2, -2, 0), v3(2, 2, 3)), drill.mesh, { refitCurvedFaces: true });
            if (!res.ok) throw new Error('Boolean failed');
            const fr = frameIn(world, v3(0, 0, 1.4), v3(0, 0, 1));
            const cut = cutSection(body(res.mesh, world), fr);
            expect(cut.regions).toHaveLength(1);
            expect(cut.regions[0].holes).toHaveLength(1);
            expect(kinds(cut)).toEqual(['circle', 'segment+segment+segment+segment']);
            expect(cut.loops.map((l) => l.orientation).sort()).toEqual([-1, 1]);
            const tube = (q: Vector3) => Math.abs(Math.hypot(q.x - 0.3, q.y + 0.2) - 0.9);
            expectOnSolidAndPlane(cut, fr, world, s, (q) => Math.min(boxSolid(v3(-2, -2, 0), v3(2, 2, 3))(q), tube(q)), 5 * s);
            expectArea(cut, fr, (16 - Math.PI * 0.81) * s * s);
        });
    });

    describe(`section cut — through a face or along an edge: ${f.name}`, () => {
        const onBox = boxSolid(v3(0, 0, 0), v3(4, 4, 3));
        const box = () => body(boxMesh(v3(0, 0, 0), v3(4, 4, 3)), world);
        const exactly = (cut: SectionCutResult, fr: SectionCutFrame, onSolid: (q: Vector3) => number, area: number, regions: number) => {
            expect(cut.refused).toEqual([]);
            expect(cut.regions).toHaveLength(regions);
            expectOnSolidAndPlane(cut, fr, world, s, onSolid, 6 * s);
            expectArea(cut, fr, area * s * s);
        };
        it('in the plane of the top: nothing; of the bottom, or the top facing down: the footprint, on the plane', () => {
            const top = cutSection(box(), frameIn(world, v3(1, 1, 3), v3(0, 0, 1)));
            expect(top.refused).toEqual([]);
            expect(top.regions).toEqual([]);
            SECTION_CUT_STATS.shiftedCuts = 0;
            for (const [o, n] of [[v3(1, 1, 0), v3(0, 0, 1)], [v3(1, 1, 3), v3(0, 0, -1)]] as const) {
                const fr = frameIn(world, o, n);
                exactly(cutSection(box(), fr), fr, onBox, 16, 1);
            }
            expect(SECTION_CUT_STATS.shiftedCuts).toBe(0);
        });
        it('through two opposite vertical edges: the diagonal rectangle, 4√2 × 3, on the plane', () => {
            SECTION_CUT_STATS.shiftedCuts = 0;
            for (const n of [v3(1, -1, 0), v3(-1, 1, 0)]) {
                const fr = frameIn(world, v3(0, 0, 0), n);
                exactly(cutSection(box(), fr), fr, onBox, 12 * Math.SQRT2, 1);
            }
            expect(SECTION_CUT_STATS.shiftedCuts).toBe(0);
        });
        it('along the U\'s inner wall: the two arms facing into the notch, the whole width facing away', () => {
            const onU = (q: Vector3): number => {
                let d = Math.min(Math.abs(q.z), Math.abs(q.z - 1));
                for (const x of [0, 1, 2, 3]) d = Math.min(d, Math.abs(q.x - x));
                for (const y of [0, 1, 3]) d = Math.min(d, Math.abs(q.y - y));
                return d;
            };
            SECTION_CUT_STATS.shiftedCuts = 0;
            const cases = [
                [v3(1.5, 1, 0.5), v3(0, 1, 0), 2, 2],
                [v3(1.5, 1, 0.5), v3(0, -1, 0), 3, 1],
                [v3(1, 1.5, 0.5), v3(1, 0, 0), 1, 1],
                [v3(1, 1.5, 0.5), v3(-1, 0, 0), 3, 1],
            ] as const;
            for (const [o, n, area, regions] of cases) {
                const fr = frameIn(world, o, n);
                exactly(cutSection(body(buildPrism(U_FOOTPRINT, f), null), fr), fr, onU, area, regions);
            }
            expect(SECTION_CUT_STATS.shiftedCuts).toBe(0);
        });
        it('in the plane of a cylinder\'s cap: the disc facing in, nothing facing out; tangent to its wall: nothing', () => {
            const cyl = () => body(monogonHost('c', { radius: R, height: H }).mesh, world);
            const onCyl = revolutionSolid(R, R, H);
            SECTION_CUT_STATS.shiftedCuts = 0;
            for (const [o, n] of [[v3(0, 0, 0), v3(0, 0, 1)], [v3(0, 0, H), v3(0, 0, -1)]] as const) {
                const fr = frameIn(world, o, n);
                exactly(cutSection(cyl(), fr), fr, onCyl, Math.PI * R * R, 1);
            }
            for (const [o, n] of [[v3(0, 0, 0), v3(0, 0, -1)], [v3(0, 0, H), v3(0, 0, 1)]] as const) {
                expect(cutSection(cyl(), frameIn(world, o, n)).regions).toEqual([]);
            }
            expect(SECTION_CUT_STATS.shiftedCuts).toBe(0);
            for (const n of [v3(1, 0, 0), v3(-1, 0, 0)]) {
                const cut = cutSection(cyl(), frameIn(world, v3(R, 0, 1), n));
                expect(cut.refused).toEqual([]);
                expect(cut.regions).toEqual([]);
            }
        });
    });
}

// ─── Placement, strips and open sheets ───────────────────────────────

describe('section cut — placement, strips and open sheets', () => {
    it('a cylinder placed with scale 1 × 2 × 1 cuts to an ellipse of semi-axes R and 2R, carried exactly', () => {
        const m = new Matrix4().makeTranslation(40, -12, 3).multiply(new Matrix4().makeScale(1, 2, 1));
        const fr = frameAt(v3(0, 0, 4.5), v3(0, 0, 1));
        const cut = cutSection(body(monogonHost('c', { radius: R, height: H }).mesh, m), fr);
        expect(kinds(cut)).toEqual(['circle']);
        const conic = cut.loops[0].curves[0].conic!;
        expect(Math.abs(conic.axisU.clone().cross(conic.axisV).length() - R * 2 * R)).toBeLessThan(1e-12);
        for (const P of cut.loops[0].points) {
            const q = P.clone().sub(v3(40, -12, 0));
            expect(Math.abs(Math.hypot(q.x / R, q.y / (2 * R)) - 1)).toBeLessThan(1e-12);
        }
        expectArea(cut, fr, Math.PI * R * 2 * R);
    });

    it('a strip keeps each run of a stepped cut, and the step between them closes it', () => {
        const mesh = boxMesh(v3(0, 0, 0), v3(4, 4, 3));
        const area = (c: SectionCutResult) => c.regions.reduce((a, r) => a + regionArea(r), 0);
        // Facing +y: x = −X (Z × y), y = Z. Run 1 at y = 1 for X ≤ 2, run 2
        // at y = 3 for X ≥ 2; the step on X = 2 between them.
        const run1 = cutSection(body(mesh, null), { ...frameAt(v3(4, 1, 0), v3(0, 1, 0)), xFrom: 2 });
        const run2 = cutSection(body(mesh, null), { ...frameAt(v3(4, 3, 0), v3(0, 1, 0)), xTo: 2 });
        const step = cutSection(body(mesh, null), { origin: v3(2, 0, 0), x: v3(0, 0, 1), y: v3(0, 1, 0), z: v3(1, 0, 0), yFrom: 1, yTo: 3 });
        expect(area(run1)).toBeCloseTo(6, 12);
        expect(area(run2)).toBeCloseTo(6, 12);
        expect(area(step)).toBeCloseTo(6, 12);
    });

    it('a strip through a hole opens the hole into the outline', () => {
        const drill = monogonHost('drill', { radius: 1, height: 6, center: v3(4, 2, -1), axis: v3(0, 0, 1) });
        const res = meshDifference(boxMesh(v3(0, 0, 0), v3(8, 4, 3)), drill.mesh, { refitCurvedFaces: true });
        if (!res.ok) throw new Error('Boolean failed');
        const base = frameAt(v3(0, 0, 1.5), v3(0, 0, 1));
        const left = cutSection(body(res.mesh, null), { ...base, xTo: 4 });
        const right = cutSection(body(res.mesh, null), { ...base, xFrom: 4 });
        const total = [left, right].reduce((a, c) => a + c.regions.reduce((b, r) => b + regionArea(r), 0), 0);
        const per = [left, right].reduce((a, c) => a + c.regions.reduce((b, r) => b + perimeter(r), 0), 0);
        expect(Math.abs(total - (32 - Math.PI))).toBeLessThanOrEqual(per * DEV);
        for (const c of [left, right]) {
            expect(c.regions).toHaveLength(1);
            expect(c.regions[0].holes).toEqual([]);
        }
    });

    it('an open sheet across the plane refuses its body; the solid beside it is still filled', () => {
        const mesh = boxMesh(v3(0, 0, 0), v3(4, 4, 3));
        const a = mesh.addVertex(v3(6, 0, 0)), b = mesh.addVertex(v3(6, 3, 0));
        const c = mesh.addVertex(v3(6, 3, 2)), d = mesh.addVertex(v3(6, 0, 2));
        mesh.makeFaceEdge(a, b); mesh.makeFaceEdge(b, c); mesh.makeFaceEdge(c, d); mesh.makeFaceEdge(d, a);
        const cut = cutSection(body(mesh, null), frameAt(v3(0, 1.5, 0), v3(0, -1, 0)));
        expect(cut.refused).toEqual([0]);
        expect(regionArea(cut.regions[0])).toBeCloseTo(12, 12);
    });
});

describe('section cut — clipping oriented rings to a half-plane', () => {
    const sq = (x0: number, y0: number, x1: number, y1: number, ccw = true) => {
        const r = [new Vector2(x0, y0), new Vector2(x1, y0), new Vector2(x1, y1), new Vector2(x0, y1)];
        return ccw ? r : r.reverse();
    };
    it('a hole the line crosses opens into the outline (area exact)', () => {
        const out = clipRingsToHalfPlane([sq(0, 0, 4, 4), sq(1.5, 1, 2.5, 3, false)], new Vector2(1, 0), 2);
        expect(out).toHaveLength(1);
        expect(ringArea(out[0])).toBeCloseTo(8 - 1, 14);
    });
    it('keeps a ring wholly inside, drops one wholly outside, and keeps a hole clear of the line', () => {
        const out = clipRingsToHalfPlane([sq(0, 0, 4, 4), sq(2.5, 1, 3.5, 3, false), sq(-5, 0, -4, 1)], new Vector2(1, 0), 2);
        expect(out.map(ringArea).sort((a, b) => a - b)).toEqual([-2, 8]);
    });
    it('a concave outline crossed twice gives two pieces', () => {
        const u = [[0, 0], [3, 0], [3, 3], [2, 3], [2, 1], [1, 1], [1, 3], [0, 3]].map(([x, y]) => new Vector2(x, y));
        const out = clipRingsToHalfPlane([u], new Vector2(0, 1), 2);
        expect(out).toHaveLength(2);
        expect(out.map(ringArea)).toEqual([1, 1]);
    });
});

// ─── Cost and the cache ──────────────────────────────────────────────

/** Ten by ten boxes in one mesh, and ten more as their own bodies. */
function grid(): { mesh: HalfEdgeMesh; bodies: SectionCutBody[] } {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < 10; i++) for (let j = 0; j < 10; j++) addCuboidShell(mesh, { min: v3(3 * i, 3 * j, 0), max: v3(3 * i + 1, 3 * j + 1, 1) });
    const bodies: SectionCutBody[] = [{ mesh }];
    for (let k = 0; k < 10; k++) bodies.push({ mesh: monogonHost(`c${k}`, { radius: 0.4, height: 1 }).mesh, matrix: new Matrix4().makeTranslation(3 * k + 0.5, 40, 0) });
    return { mesh, bodies };
}

/** Everything a cut hands back, as plain numbers (for exact comparison). */
function plain(cut: SectionCutResult) {
    return {
        refused: cut.refused,
        regions: cut.regions.map((r) => [r.outer, ...r.holes].map((ring) => ring.map((p) => [p.x, p.y]))),
        loops: cut.loops.map((l: SectionLoop) => ({
            body: l.body, orientation: l.orientation,
            faces: l.curves.map((c) => [c.faceId, c.reversed]), points: l.points.map((p) => [p.x, p.y, p.z]),
        })),
    };
}

describe('section cut — cost (counts, not time) and the cache', () => {
    it('solves only the faces whose bounds reach the plane', () => {
        const { mesh } = grid();
        SECTION_CUT_STATS.faceSolves = 0;
        const cut = cutSection([{ mesh }], frameAt(v3(0, 12.5, 0), v3(0, 1, 0)));
        expect(cut.regions).toHaveLength(10);
        expect(SECTION_CUT_STATS.faceSolves).toBeLessThanOrEqual(10 * 6);
        expect(SECTION_CUT_STATS.faceSolves).toBeGreaterThanOrEqual(10 * 4);
    });

    it('samples a circle within the deviation and no further', () => {
        const { bodies, world } = cylinderBodies(FRAMES[2], false);
        const cut = cutSection(bodies, frameIn(world, v3(0, 0, 2), v3(0, 0, 1)));
        const r = R * FRAMES[2].scale;
        const least = Math.ceil(Math.PI / Math.acos(1 - renderDeviationFor(r) / r));
        expect(cut.loops[0].points.length).toBeGreaterThanOrEqual(least);
        expect(cut.loops[0].points.length).toBeLessThanOrEqual(2 * least + 8);
    });

    it('a cut through a cache is the cut without one, plane after plane, and the same faces are solved', () => {
        const { bodies } = grid();
        const cache = new SectionCutCache();
        const versions = bodies.map(() => 1);
        for (const [o, n] of [
            [v3(0, 12.5, 0), v3(0, 1, 0)], [v3(0, 40, 0.5), v3(0, 1, 0)], [v3(0, 0, 0.5), v3(0, 0, 1)],
            [v3(4.5, 0, 0), v3(1, 0.3, 0)], [v3(0, 0, 0), v3(0, 0, 1)], [v3(0, 0, 9), v3(0, 0, 1)],
        ] as const) {
            const fr = frameAt(o, n);
            SECTION_CUT_STATS.faceSolves = 0;
            const fresh = cutSection(bodies, fr);
            const solves = SECTION_CUT_STATS.faceSolves;
            SECTION_CUT_STATS.faceSolves = 0;
            const cached = cutSection(bodies, fr, { cache, versions });
            expect(SECTION_CUT_STATS.faceSolves).toBe(solves);
            expect(plain(cached)).toEqual(plain(fresh));
        }
    });

    it('a body whose version changes is read again', () => {
        const mesh = boxMesh(v3(0, 0, 0), v3(4, 4, 3));
        const cache = new SectionCutCache();
        const fr = frameAt(v3(2, 2, 1), v3(0, 0, 1));
        expect(cutSection([{ mesh }], fr, { cache, versions: [1] }).regions).toHaveLength(1);
        addCuboidShell(mesh, { min: v3(10, 0, 0), max: v3(12, 2, 3) });
        expect(cutSection([{ mesh }], fr, { cache, versions: [1] }).regions).toHaveLength(1); // stale, as asked
        expect(cutSection([{ mesh }], fr, { cache, versions: [2] }).regions).toHaveLength(2);
    });
});
