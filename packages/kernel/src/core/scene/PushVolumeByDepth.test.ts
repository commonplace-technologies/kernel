/**
 * One face pushed to several depths: the volume follows from the shape at
 * every one of them, past each event of the slide as before it. Each part here
 * is the plain form of one where it jumped (ABC 00064646, 00065144, 00066658,
 * 00067494 and 00068728, Thingi10K 58877, 68645 and 129110).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell, addCurvedPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { buildMonogonSolid } from '../half-edge/DevelopedArcTrim.testutil';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Box3, Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { arcJSON } from './RoundPart';

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

const LINE: EdgeCurveJSON = { type: 'line' };
const UP = new Vector3(0, 0, 1);

/** The prism `high` on an outline of corners, each with the center and turn of the arc to the next, if it is one. */
function prism(outline: readonly (readonly [number, number, (readonly [x: number, y: number, turn: 1 | -1])?])[], high: number, from = 0): HalfEdgeMesh {
    const at = outline.map(([x, y]) => new Vector3(x, y, from)), mesh = new HalfEdgeMesh();
    addCurvedPolygonPrismShell(mesh, at, outline.map(([, , arc], i) => (arc ? arcJSON(new Vector3(arc[0], arc[1], from), UP, at[i], at[(i + 1) % at.length], arc[2]) : LINE)), high);
    return mesh;
}

function subtract(a: HalfEdgeMesh, b: HalfEdgeMesh): HalfEdgeMesh {
    const cut = exactBoolean(a, b, 'difference');
    if (cut.kind !== 'exact') throw new Error(`subtract: ${cut.stage} ${cut.reason}`);
    return cut.mesh;
}

const only = (mesh: HalfEdgeMesh, is: (f: Face) => boolean): Face => {
    const found = [...mesh.faces.values()].filter(is);
    if (found.length !== 1) throw new Error(`${found.length} such faces`);
    return found[0];
};
const round = (mesh: HalfEdgeMesh) => only(mesh, (f) => !flatFaceNormal(mesh, f));
const facing = (mesh: HalfEdgeMesh, n: Vector3, at: number) => only(mesh, (f) => (flatFaceNormal(mesh, f)?.normalize().dot(n) ?? 0) > 1 - 1e-12
    && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.dot(n) - at) < 1e-9));

async function pushed(mesh: HalfEdgeMesh, face: Face, distance: number): Promise<number> {
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance });
    expect(r.ok ? null : r.error).toBeNull();
    expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    return computeSignedVolume(mesh);
}

/** The integral of `f` from `a` to `b`, by the midpoint rule. */
function integral(f: (x: number) => number, a: number, b: number): number {
    const n = 400_000;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += f(a + ((i + 0.5) * (b - a)) / n);
    return (sum * (b - a)) / n;
}

describe('a rounded corner between two flat sides', () => {
    const R = Math.sqrt(17), REACH = Math.sqrt(32) - R;
    /** A block 10 × 10 × 3 with one corner rounded about (6, 6), not tangent to its sides. */
    const block = () => prism([[0, 0], [10, 0], [10, 7, [6, 6, 1]], [7, 10], [0, 10]], 3);
    /** An L whose inner corner, at (4, 4), is filled to a circle about (8, 8). */
    const ell = () => prism([[0, 0], [12, 0], [12, 4], [7, 4, [8, 8, -1]], [4, 7], [4, 12], [0, 12]], 3);
    /** The area between the corner and the circle of radius `r` about the point 4 in from both sides. */
    const corner = (r: number) => { const a = Math.sqrt(r * r - 16); return integral((x) => 4 - Math.sqrt(r * r - x * x), a, 4); };

    it.each([[0.5], [1.5], [REACH]])('pulled out by %s, to the sharp corner', async (d) => {
        const mesh = block();
        expect(await pushed(mesh, round(mesh), d)).toBeCloseTo(3 * (100 - (d === REACH ? 0 : corner(R + d))), 5);
        if (d === REACH) expect(mesh.faces.size).toBe(6);
    });
    it.each([[0.5], [1.5], [REACH]])('pushed in by %s, to the sharp inner corner', async (d) => {
        const mesh = ell();
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(3 * (80 + (d === REACH ? 0 : corner(R + d))), 5);
        if (d === REACH) expect(mesh.faces.size).toBe(8);
    });
    it.each([['pulled out', block, 1], ['pushed in', ell, -1]] as const)('is refused past it, %s', async (_name, part, way) => {
        const mesh = part();
        for (const d of [1.6, 3]) {
            expect(await pushFaceVerb(meshVerbContext(mesh), { faceId: round(mesh).id, distance: way * d }))
                .toMatchObject({ ok: false, error: { code: 'too-far', stops: [expect.closeTo(way * REACH, 9)] } });
        }
    });
});

describe('a round end that stands across its two sides', () => {
    /** A bar 2 wide from x = -10 to a round end about the origin, which meets its sides at a corner (as the grooves of ABC-0007 00077020 do). */
    const bar = () => prism([[-10, -1], [Math.sqrt(24), -1, [0, 0, 1]], [Math.sqrt(24), 1], [-10, 1]], 1);
    it.each([[1], [3.9]])('pushed in by %s moves about its axis', async (d) => {
        const mesh = bar(), r = 5 - d;
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(integral((y) => 10 + Math.sqrt(r * r - y * y), -1, 1), 6);
    });
    it.each([[4], [4.5], [9]])('pushed in by %s, past a half circle as wide as the bar, goes straight on', async (d) => {
        const mesh = bar();
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(2 * (14 - d) + Math.PI / 2, 6);
        expect(mesh.faces.size).toBe(6);
    });
    it.each([[3.5], [4], [6]])('pushed in by %s, one side nearer the axis, goes straight on along the other', async (d) => {
        const mesh = prism([[-10, -1], [Math.sqrt(24), -1, [0, 0, 1]], [Math.sqrt(21), 2], [-10, 2]], 1), on = Math.max(0, d - 3), r = Math.max(2, 5 - d);
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(integral((y) => 10 - on + Math.sqrt(r * r - y * y), -1, 2), 5);
    });
});

describe('the rounded inner corner of a scan', () => {
    const REACH = Math.sqrt(32) - Math.sqrt(17), OFF = 1e-9;
    /** The L again, its round wall wider at the top by next to nothing, as one read from triangles is (Thingi10K 129110). */
    const scanned = () => {
        const mesh = prism([[0, 0], [12, 0], [12, 4], [7, 4, [8, 8, -1]], [4, 7], [4, 12], [0, 12]], 3), wall = round(mesh);
        const rim = mesh.getFaceHalfEdges(wall).find((h) => h.curve.type === 'arc' && h.vertex.position.z > 2)!;
        const [a, b] = [rim.vertex, rim.twin!.vertex].sort((p, q) => q.position.x - p.position.x);
        a.position.x -= OFF;
        b.position.y -= OFF;
        const curve = rim.curve as Extract<HalfEdge['curve'], { type: 'arc' }>;
        rim.curve = rim.twin!.curve = { ...curve, radius: a.position.distanceTo(curve.center) };
        return { mesh, wall };
    };
    it.each([[1.5], [REACH * (1 - 1e-6)], [REACH * (1 - 2e-7)], [REACH]])('pushed in by %s, loses no more than the corner', async (d) => {
        const { mesh, wall } = scanned();
        const r = Math.sqrt(17) + d;
        expect(await pushed(mesh, wall, -d)).toBeCloseTo(3 * (80 + integral((x) => 4 - Math.sqrt(r * r - x * x), Math.sqrt(r * r - 16), 4)), 4);
    });
    it('is refused past it', async () => {
        const { mesh, wall } = scanned();
        expect(await pushFaceVerb(meshVerbContext(mesh), { faceId: wall.id, distance: -1.6 }))
            .toMatchObject({ ok: false, error: { code: 'too-far', stops: [expect.closeTo(-REACH, 7)] } });
    });
});

describe('a round wall longer than a half turn, or just that long, pulled out', () => {
    /** A disc of radius 2 on a neck that tapers to a plate below y = -4; the neck's two sides would meet at (0, -6). */
    const neck = (y: number) => (6 + y) / (6 - Math.sqrt(3));
    const disc = () => prism([[-5, -8], [5, -8], [5, -4], [neck(-4), -4], [1, -Math.sqrt(3), [0, 0, 1]], [-1, -Math.sqrt(3)], [-neck(-4), -4], [-5, -4]], 1);
    // It meets the plate at 2, and at 4 it is a whole circle: it closes there, it does not narrow.
    it.each([[1], [2.5], [3.9], [4.1], [5]])('by %s: a disc on a tapering neck grows to a whole circle and on', async (d) => {
        const mesh = disc(), r = 2 + d, half = (y: number) => Math.sqrt(Math.max(0, r * r - y * y));
        const area = integral((y) => 2 * Math.max(5, half(y)), -8, -4) + integral((y) => 2 * Math.max(half(y), y < -Math.sqrt(3) ? neck(y) : 0), -4, r);
        expect(await pushed(mesh, round(mesh), d)).toBeCloseTo(area, 3);
    });
    it.each([[0.5], [2]])('by %s: a half-round bump on a flat side', async (d) => {
        const mesh = prism([[-9, -3], [9, -3], [9, 0], [2, 0, [0, 0, 1]], [-2, 0], [-9, 0]], 1);
        expect(await pushed(mesh, round(mesh), d)).toBeCloseTo(54 + (Math.PI * (2 + d) ** 2) / 2, 6);
    });
});

describe('a hub on a handle narrower than it, pushed in (ABC-0007 00071269)', () => {
    // A hub of radius 3 about the origin; the handle's sides are at x = ±(1 + k·y), up to y = 12.
    const cases = [0, 1 / 10].flatMap((k) => [1, 1.9, 2.1, 2.9, 3, 3.1, 6, 11].map((d) => [k, d] as const));
    it.each(cases)('sides that open by %s, by %s: its round end shrinks to touch both sides, then goes straight on', async (k, d) => {
        const sq = 1 + k * k, y = (-k + Math.sqrt(9 * sq - 1)) / sq, x = 1 + k * y;
        const mesh = prism([[x, y], [1 + 12 * k, 12], [-1 - 12 * k, 12], [-x, y, [0, 0, 1]]], 1);
        const lean = k / Math.sqrt(sq), foot = 1 / Math.sqrt(sq), on = Math.max(0, d - 3 + foot);
        const up = on / (1 - lean), r = on > 0 ? foot + up * lean : 3 - d, corner = on > 0 ? up - r * lean : (-k + Math.sqrt(r * r * sq - 1)) / sq;
        const area = integral((t) => 2 * (t > corner ? 1 + k * t : Math.sqrt(Math.max(0, r * r - (t - up) ** 2))), up - r, 12);
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(area, 5);
    });
});

describe('the round end of a slot with parallel sides, pushed in', () => {
    // It meets both sides smoothly at x = 4; the plate ends at 10, which it touches at 5 and leaves whole past 5.09.
    it.each([[0.5], [4.9], [5.05], [5.5], [7]])('by %s moves about its own axis, and out through the plate\'s edge', async (d) => {
        const plate = prism([[-4, -5], [10, -5], [10, 5], [-4, 5]], 1);
        const mesh = subtract(plate, prism([[-2, -1], [4, -1, [4, 0, 1]], [4, 1], [-2, 1]], 3, -1)), r = 1 + d;
        const slot = integral((y) => Math.min(10, 4 + Math.sqrt(r * r - y * y)) + 2, -1, 1);
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(140 - slot, 6);
    });
});

describe('the round end of a slot that widens, pushed in', () => {
    const half = (x: number) => 1 + (4 - x) / 30;
    /** A plate 14 × 10 × 1 with a slot from x = -2 to 4, its end round about (4, 0). */
    const plate = () => subtract(prism([[-4, -5], [10, -5], [10, 5], [-4, 5]], 1), prism([[4, -1, [4, 0, 1]], [4, 1], [-2, half(-2)], [-2, -half(-2)]], 3, -1));
    // The circle passes the plate's edge at 4, and the slot's own far end at 5.1.
    it.each([[0.5], [3], [4.3], [5], [5.5], [7]])('by %s moves about its own axis, past the plate\'s edge and the slot\'s far end', async (d) => {
        const r = 1 + d, mesh = plate();
        const gone = integral((x) => {
            const under = r * r - (x - 4) * (x - 4), y = under > 0 ? Math.min(5, Math.sqrt(under)) : 0, side = half(x);
            if (x > 4) return 2 * y;
            return 2 * (Math.max(0, y - side) + (x > -2 ? side : 0));
        }, -4, 10);
        expect(await pushed(mesh, round(mesh), -d)).toBeCloseTo(140 - gone, 3);
    });
});

describe('a narrow flat between two round walls it opens between, pushed in', () => {
    /** The heights of the two walls at `x`: circles that cross again 0.003 in, on the far half of the upper one, which ends at 1. */
    const above = (x: number) => Math.sqrt(25.0625 - (x - 5) ** 2) - 0.05, below = (x: number) => 0.1 - Math.sqrt(400.09 - (x - 20) ** 2);
    it.each([[0.002], [0.01], [0.5], [1.5]])('by %s cuts both walls back, however their circles cross', async (d) => {
        const mesh = prism([[0, 0.2], [0, -0.2, [20, 0.1, 1]], [2, below(2)], [15, below(2)], [15, above(1)], [1, above(1), [5, -0.05, 1]]], 3);
        const before = computeSignedVolume(mesh);
        expect(before - await pushed(mesh, facing(mesh, new Vector3(-1, 0, 0), 0), -d)).toBeCloseTo(3 * integral((x) => above(Math.min(x, 1)) - below(x), 0, d), 5);
    });
});

describe('a round wall whose two rims are not quite on one axis, as read off triangles', () => {
    it.each([[-0.5], [0.5]])('pushed by %s moves both rims', async (d) => {
        const { mesh } = buildMonogonSolid({ center: new Vector3(), radius: 5, height: 4 });
        const corner = [...mesh.vertices.values()].find((v) => v.position.z > 2)!, aside = corner.position.clone().setZ(0).normalize().cross(UP).multiplyScalar(3e-8);
        const moved = new Set<HalfEdge>();
        for (const h of mesh.halfEdges.values()) {
            if (h.vertex !== corner || h.curve.type !== 'arc') continue;
            moved.add(h);
            // The circle still starts at its corner.
            const center = h.curve.center.clone().add(aside), refAxis = corner.position.clone().sub(center), radius = refAxis.length();
            h.curve = { ...h.curve, center, radius, refAxis: refAxis.divideScalar(radius), startAngle: 0 };
        }
        expect(moved.size).toBeGreaterThan(0);
        expect(await pushed(mesh, round(mesh), d)).toBeCloseTo(Math.PI * (5 + d) ** 2 * 4, 5);
    });
});

describe('a groove\'s floor pushed through the bottom', () => {
    /** A block 12 × 12 × 5 with a groove round an island 6 × 6, its floor at z = 2; `r` rounds the groove's outer corners. */
    function grooved(r: number): HalfEdgeMesh {
        const outline = r === 0 ? [[-5, -5], [5, -5], [5, 5], [-5, 5]] as const
            : [[-5 + r, -5], [5 - r, -5, [5 - r, -5 + r, 1]], [5, -5 + r], [5, 5 - r, [5 - r, 5 - r, 1]], [5 - r, 5], [-5 + r, 5, [-5 + r, 5 - r, 1]], [-5, 5 - r], [-5, -5 + r, [-5 + r, -5 + r, 1]]] as const;
        const island = new HalfEdgeMesh();
        addCuboidShell(island, new Box3(new Vector3(-3, -3, 1), new Vector3(3, 3, 7)));
        return subtract(prism([[-6, -6], [6, -6], [6, 6], [-6, 6]], 5), subtract(prism(outline, 4, 2), island));
    }
    it.each([[0, -1], [0, -2.5], [0, -4], [1, -1], [1, -2.5], [1, -4]])('its corners rounded by %s, by %s: the island keeps the ground under it', async (r, d) => {
        const mesh = grooved(r), floor = facing(mesh, UP, 2), area = 100 - (4 - Math.PI) * r * r - 36;
        expect(computeSignedVolume(mesh)).toBeCloseTo(720 - 3 * area, 6);
        expect(await pushed(mesh, floor, d)).toBeCloseTo(720 - (3 + Math.min(2, -d)) * area, 6);
    });
});

describe('a flat face beside a round wall', () => {
    /** The volume 2 deep of a part whose side at x = 0, from y = -6 to -5, stands beside a groove round the origin that ends at (-4, -3). */
    const beside = () => prism([[0, -6], [5, -6], [5, 0], [-9, 0], [-9, -3], [-4, -3, [0, 0, 1]], [0, -5]], 2);
    it.each([[1], [3.9], [4.1], [6], [8]])('pulled out by %s follows it, past where the round wall ends', async (d) => {
        const mesh = beside(), start = computeSignedVolume(mesh);
        const added = integral((x) => 6 - Math.sqrt(25 - x * x), 0, Math.min(d, 4)) + 3 * Math.max(0, d - 4);
        expect(await pushed(mesh, facing(mesh, new Vector3(-1, 0, 0), 0), d) - start).toBeCloseTo(2 * added, 5);
    });

    /** A part 4 high whose top is level over 0 ≤ x ≤ 8, rises by 0.05 degrees to x = -5, and ends in a round side about (3, 2). */
    const nearlyLevel = () => prism([[-5, 0], [8, 0, [3, 2, 1]], [8, 4], [0, 4], [-5, 4 + 5 * Math.tan((0.05 * Math.PI) / 180)]], 2);
    it.each([[-0.003], [-0.5], [-1.5]])('pushed by %s beside one all but level with it on its other side cuts a step there', async (d) => {
        const mesh = nearlyLevel(), start = computeSignedVolume(mesh);
        const gone = integral((y) => 3 + Math.sqrt(29 - (y - 2) * (y - 2)), 4 + d, 4);
        expect(start - await pushed(mesh, facing(mesh, new Vector3(0, 1, 0), 4), d)).toBeCloseTo(2 * gone, 6);
    });
});
