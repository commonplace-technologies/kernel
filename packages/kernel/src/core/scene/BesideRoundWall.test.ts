/**
 * A flat face pushed or pulled past the first event of its slide on a part that
 * has a round wall: the faces beside it hold their surfaces and it goes on
 * (kernel decision 2026-12-23), to the line it narrows to and no farther.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { exactBoolean } from '../bsp/ExactBoolean';
import { loadExactCarve } from '../bsp/TrimmedRailDrill';
import { meshVerbContext } from '../commands/MeshHistory';
import { addCuboidShell, addCurvedPolygonPrismShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import type { EdgeCurveJSON } from '../half-edge/EdgeCurve';
import { flatFaceNormal } from '../half-edge/FaceRegion';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { loadKernel } from '../kernelLoad';
import { Vector3 } from '../math/linear';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { arcJSON } from './RoundPart';

const LINE: EdgeCurveJSON = { type: 'line' };

/** The flat face through `at` whose normal is `n`. */
function faceOn(mesh: HalfEdgeMesh, at: Vector3, n: Vector3): Face {
    const found = [...mesh.faces.values()].find((f) => flatFaceNormal(mesh, f)?.normalize().distanceTo(n) as number < 1e-6
        && mesh.getFaceVertices(f, 'outer').every((v) => Math.abs(v.position.clone().sub(at).dot(n)) < 1e-6));
    if (!found) throw new Error('no such face');
    return found;
}

async function pull(mesh: HalfEdgeMesh, face: Face, distance: number) {
    const r = await pushFaceVerb(meshVerbContext(mesh), { faceId: face.id, distance });
    expect(validateMesh(mesh, '+1', { expectClosed: true, checkFacesMeet: true })).toEqual([]);
    return r;
}

beforeAll(async () => { await loadKernel(); await loadExactCarve(); });

describe('a slot\'s wall pulled out under the round outside of its part', () => {
    const DEEP = 3, R = 5;
    /** Half a disc of radius 5 with a slot from its round side, 1 wide and down to 4 above its axis; the slot's wall at x = 0 is pulled toward +x. */
    const slotted = (): { mesh: HalfEdgeMesh; wall: Face } => {
        const up = new Vector3(0, 0, 1), center = new Vector3();
        const ring = [[-5, 0], [5, 0], [1, Math.sqrt(24)], [1, 4], [0, 4], [0, 5]].map(([x, y]) => new Vector3(x, y, 0));
        const mesh = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(mesh, ring, [LINE, arcJSON(center, up, ring[1], ring[2], 1), LINE, LINE, LINE, arcJSON(center, up, ring[5], ring[0], 1)], DEEP);
        return { mesh, wall: faceOn(mesh, new Vector3(), new Vector3(1, 0, 0)) };
    };
    /** The area under the circle and above y = 4, from x = 0 to `x`. */
    const under = (x: number): number => (x * Math.sqrt(R * R - x * x) + R * R * Math.asin(x / R)) / 2 - 4 * x;
    const start = (Math.PI * R * R / 2 - under(1)) * DEEP;

    it.each([
        ['short of the slot\'s other wall', 0.5, start + under(0.5) * DEEP],
        ['past it: the slot is full, to the round outside', 2, Math.PI * R * R / 2 * DEEP],
        ['to the line it narrows to', 3, Math.PI * R * R / 2 * DEEP],
    ])('%s', async (_name, distance, volume) => {
        const { mesh, wall } = slotted();
        expect(computeSignedVolume(mesh)).toBeCloseTo(start, 6);
        expect((await pull(mesh, wall, distance)).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo(volume, 6);
    });

    it('is refused past that line, and says how far it can go', async () => {
        const { mesh, wall } = slotted(), before = JSON.stringify(mesh.toJSON());
        const r = await pull(mesh, wall, 4);
        expect(r).toMatchObject({ ok: false, error: { code: 'too-far', stops: [expect.closeTo(3, 6)] } });
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe('a sloped face in a corner pulled out, a round hole in the floor before it', () => {
    const WIDE = 10, out = new Vector3(0, -1, 1).normalize();
    /** A floor at z = 0, a wall at y = 5 up to a shelf at z = 4, and the slope between them from y = 3 to z = 2. */
    const corner = (): { mesh: HalfEdgeMesh; slope: Face } => {
        const mesh = new HalfEdgeMesh(), drill = new HalfEdgeMesh();
        addPolygonPrismShell(mesh, [[-10, -4], [8, -4], [8, 4], [5, 4], [5, 2], [3, 0], [-10, 0]].map(([y, z]) => new Vector3(0, y, z)), WIDE);
        const up = new Vector3(0, 0, 1), center = new Vector3(5, 0.7, -5);
        const ring = [0, 1, 2].map((k) => center.clone().add(new Vector3(Math.cos(0.3 + k * 2 * Math.PI / 3), Math.sin(0.3 + k * 2 * Math.PI / 3), 0)));
        addCurvedPolygonPrismShell(drill, ring, ring.map((p, i) => arcJSON(center, up, p, ring[(i + 1) % 3], 1)), 6);
        const cut = exactBoolean(mesh, drill, 'difference');
        if (cut.kind !== 'exact') throw new Error('the hole is not cut');
        return { mesh: cut.mesh, slope: faceOn(cut.mesh, new Vector3(0, 3, 0), out) };
    };

    // `u`: how far its foot has gone along the floor, and its head up the wall.
    it.each([
        ['short of the hole', 1],
        ['over the hole\'s rim', 1.6],
        ['past the shelf and over the whole hole', 3.5],
    ])('%s: no ledge is left', async (_name, u) => {
        const { mesh, slope } = corner(), before = computeSignedVolume(mesh);
        expect((await pull(mesh, slope, u / Math.SQRT2)).ok).toBe(true);
        const head = Math.max(0, u - 2);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(WIDE * (((2 + u) ** 2 - 4 - head * head) / 2), 6);
    });
});

describe('the narrow crest between two round grooves pulled out', () => {
    it('goes on as a straight rib, where the grooves beside it would close it in at once', async () => {
        // Grooves of radius 1.4 about (0, ±0.13), all but level with the crest between them, which is 0.16 wide (ABC-0007 00071830).
        const R = 1.4, C = 0.13, half = 0.08, DEEP = 3, up = new Vector3(0, 0, 1);
        const top = Math.sqrt(R * R - (C - half) ** 2), low = Math.sqrt(R * R - (1.2 - C) ** 2);
        const [c, d] = [new Vector3(C, 0, 0), new Vector3(-C, 0, 0)];
        const ring = [[-1.2, 2], [-1.2, low], [-half, top], [half, top], [1.2, low], [1.2, 2]].map(([x, y]) => new Vector3(x, y, 0));
        const mesh = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(mesh, ring, [LINE, arcJSON(d, up, ring[1], ring[2], -1), LINE, arcJSON(c, up, ring[3], ring[4], -1), LINE, LINE], DEEP);
        const before = computeSignedVolume(mesh);
        const crest = faceOn(mesh, new Vector3(0, top, 0), new Vector3(0, -1, 0));
        expect((await pull(mesh, crest, 0.5)).ok).toBe(true);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(2 * half * 0.5 * DEEP, 3);
    });
});

describe('a plate\'s side pulled out beside a round groove in its top', () => {
    const DEEP = 3, R = 5;
    /** A plate 4 thick, its top at y = 0, with a groove of radius 5 about (0, 3) in it that ends at its side, x = 4. */
    const grooved = (): { mesh: HalfEdgeMesh; side: Face } => {
        const ring = [[-9, -4], [4, -4], [4, 0], [-4, 0], [-9, 0]].map(([x, y]) => new Vector3(x, y, 0));
        const mesh = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(mesh, ring, [LINE, LINE, arcJSON(new Vector3(0, 3, 0), new Vector3(0, 0, 1), ring[2], ring[3], -1), LINE, LINE], DEEP);
        return { mesh, side: faceOn(mesh, new Vector3(4, 0, 0), new Vector3(1, 0, 0)) };
    };
    /** The area from y = −4 up to the groove, from x = 4 to `x`. */
    const below = (x: number): number => {
        const lower = (u: number): number => (u * Math.sqrt(R * R - u * u) + R * R * Math.asin(u / R)) / 2;
        return 7 * (x - 4) - (lower(x) - lower(4));
    };

    it.each([
        ['follows the groove', 0.5, below(4.5)],
        ['to where the groove is upright', 1, below(5)],
        ['and goes straight on from there', 4, below(5) + 7 * 3],
    ])('%s', async (_name, distance, more) => {
        const { mesh, side } = grooved(), before = computeSignedVolume(mesh);
        expect((await pull(mesh, side, distance)).ok).toBe(true);
        expect(computeSignedVolume(mesh) - before).toBeCloseTo(more * DEEP, 6);
    });
});

describe('a flat side of a round hole pushed out', () => {
    const DEEP = 3, R = 5, FLAT = 3;
    /** A block 12 × 12 × 3 with a hole of radius 5 through it, cut off flat at x = −3: the flat is 8 wide. */
    const holed = (): { mesh: HalfEdgeMesh; flat: Face } => {
        const up = new Vector3(0, 0, 1), [low, right, high] = [[-FLAT, -4], [R, 0], [-FLAT, 4]].map(([x, y]) => new Vector3(x, y, -1));
        const block = new HalfEdgeMesh(), tool = new HalfEdgeMesh(), center = new Vector3(0, 0, -1);
        addCuboidShell(block, { min: new Vector3(-6, -6, 0), max: new Vector3(6, 6, DEEP) });
        addCurvedPolygonPrismShell(tool, [low, right, high], [arcJSON(center, up, low, right, 1), arcJSON(center, up, right, high, 1), LINE], DEEP + 2);
        const cut = exactBoolean(block, tool, 'difference');
        if (cut.kind !== 'exact') throw new Error(cut.reason);
        return { mesh: cut.mesh, flat: faceOn(cut.mesh, new Vector3(-FLAT, 0, 0), new Vector3(1, 0, 0)) };
    };
    /** The area of the disc past x = −`x`. */
    const past = (x: number): number => R * R * Math.acos(x / R) - x * Math.sqrt(R * R - x * x);

    /** The same block with half of that hole, its other side the flat wall y = 0 through the axis. */
    const halfHoled = (): { mesh: HalfEdgeMesh; flat: Face } => {
        const { mesh } = holed(), fill = new HalfEdgeMesh();
        addCuboidShell(fill, { min: new Vector3(-6, -6, 0), max: new Vector3(6, 0, DEEP) });
        const filled = exactBoolean(mesh, fill, 'union');
        if (filled.kind !== 'exact') throw new Error(filled.reason);
        return { mesh: filled.mesh, flat: faceOn(filled.mesh, new Vector3(-FLAT, 0, 0), new Vector3(1, 0, 0)) };
    };

    it.each([['short of the line', 1.5], ['to the line', 2]])('of half a hole, %s', async (_name, distance) => {
        const { mesh, flat } = halfHoled(), before = computeSignedVolume(mesh);
        expect((await pull(mesh, flat, -distance)).ok).toBe(true);
        expect(before - computeSignedVolume(mesh)).toBeCloseTo(((past(FLAT) - past(FLAT + distance)) * DEEP) / 2, 6);
    });

    it.each([['before the end of a piece of its wall', 1], ['past it', 3.5]])('of a round bar, pushed in %s: no sliver of the wall is left', async (_name, distance) => {
        const up = new Vector3(0, 0, 1), center = new Vector3();
        // The wall in pieces that end at x = 0, y = ±5 and at x = −5.
        const ring = [[3, 4], [0, 5], [-5, 0], [0, -5], [3, -4]].map(([x, y]) => new Vector3(x, y, 0)), mesh = new HalfEdgeMesh();
        addCurvedPolygonPrismShell(mesh, ring, ring.map((p, i) => (i === 4 ? LINE : arcJSON(center, up, p, ring[i + 1], 1))), DEEP);
        expect((await pull(mesh, faceOn(mesh, new Vector3(3, 0, 0), new Vector3(1, 0, 0)), -distance)).ok).toBe(true);
        expect(computeSignedVolume(mesh)).toBeCloseTo((Math.PI * R * R - past(FLAT - distance)) * DEEP, 6);
    });

    it.each([['short of the circle', 1.5], ['to where it closes to a line on the circle', 2]])('%s', async (_name, distance) => {
        const { mesh, flat } = holed(), before = computeSignedVolume(mesh);
        expect((await pull(mesh, flat, -distance)).ok).toBe(true);
        expect(before - computeSignedVolume(mesh)).toBeCloseTo((past(FLAT) - past(FLAT + distance)) * DEEP, 6);
    });

    it('no farther: refused, and says how far it can go', async () => {
        const { mesh, flat } = holed(), before = computeSignedVolume(mesh);
        const r = await pull(mesh, flat, -2.5);
        expect(r.ok).toBe(false);
        expect(r.error?.code).toBe('too-far');
        expect(r.error?.stops?.[0]).toBeCloseTo(-2, 9);
        expect(computeSignedVolume(mesh)).toBe(before);
    });
});

const DEEP = 3, up = new Vector3(0, 0, 1);
const at = (x: number, y: number) => new Vector3(x, y, 0);
/** The area between two curves over 0 ≤ u ≤ d, by the midpoint rule. */
const between = (d: number, gap: (u: number) => number): number => {
    const n = 200_000;
    let sum = 0;
    for (let i = 0; i < n; i++) sum += gap((i + 0.5) / n * d);
    return sum * d / n;
};

describe('a face between a round wall and a flat one that leans, pulled out', () => {
    /**
     * Three quarters of a ring round the axis (0.5, 1.5), 3.5 outside, its end at x = 0.5 beside a cut that leans 45 degrees
     * out (hunt case `verbs/revolve-push` 1790031518, 35). Pulled out, that end goes on round the outside, and up the cut until it
     * runs into the ring's other end.
     */
    const ring = (): { mesh: HalfEdgeMesh; end: Face } => {
        const mesh = new HalfEdgeMesh(), center = at(0.5, 1.5), inner = Math.sqrt(1.25);
        const ps = [at(4, 1.5), at(0.5, 5), at(-3, 1.5), at(0.5, -2), at(0.5, 1), at(0, 0.5), at(0.5 - inner, 1.5), at(0.5, 1.5 + inner), at(0.5 + inner, 1.5)];
        const arc = (i: number, turn: 1 | -1) => arcJSON(center, up, ps[i], ps[i + 1], turn);
        addCurvedPolygonPrismShell(mesh, ps, [arc(0, 1), arc(1, 1), arc(2, 1), LINE, LINE, arc(5, -1), arc(6, -1), arc(7, -1), LINE], DEEP);
        return { mesh, end: faceOn(mesh, ps[3], new Vector3(1, 0, 0)) };
    };
    it.each([
        ['short of the ring\'s other end', 0.8],
        ['into it', 1.5],
        ['through it, out of the ring\'s outside', 2.9],
    ])('%s: what it sweeps is joined on', async (_name, d) => {
        const { mesh, end } = ring(), start = computeSignedVolume(mesh);
        const grown = between(d, (u) => {
            const outside = Math.sqrt(12.25 - u * u), top = u + 1;
            const inRing = Math.max(0, Math.min(top, 1.5 + outside) - 1.5 - Math.sqrt(Math.max(0, 1.25 - u * u)));
            return top - (1.5 - outside) - inRing;
        });
        expect((await pull(mesh, end, d)).ok).toBe(true);
        expect((computeSignedVolume(mesh) - start) / DEEP).toBeCloseTo(grown, 6);
    });

    /** A face at x = 0 over the round side of a part about the origin, 3 outside, under a slope that leans in: 2.87 on, the two meet. */
    const wedge = (): { mesh: HalfEdgeMesh; face: Face } => {
        const mesh = new HalfEdgeMesh(), ps = [at(0, -3), at(0, 2), at(-2, 4), at(-3, 4), at(-3, 0)];
        addCurvedPolygonPrismShell(mesh, ps, [LINE, LINE, LINE, LINE, arcJSON(new Vector3(), up, ps[4], ps[0], 1)], DEEP);
        return { mesh, face: faceOn(mesh, ps[0], new Vector3(1, 0, 0)) };
    };
    const meet = 1 + Math.sqrt(3.5);
    it.each([['short of the line it narrows to', 2], ['to that line', meet]])('%s', async (_name, d) => {
        const { mesh, face } = wedge(), start = computeSignedVolume(mesh);
        expect((await pull(mesh, face, d)).ok).toBe(true);
        expect((computeSignedVolume(mesh) - start) / DEEP).toBeCloseTo(between(d, (u) => 2 - u + Math.sqrt(9 - u * u)), 6);
    });
    it('is refused past that line, and says how far it can go', async () => {
        const { mesh, face } = wedge(), before = JSON.stringify(mesh.toJSON());
        expect(await pull(mesh, face, 2.95)).toMatchObject({ ok: false, error: { code: 'too-far', stops: [expect.closeTo(meet, 6)] } });
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    /** A top at y = 4 over 1 ≤ x ≤ 3, the round side of a part about the origin, 5 outside, on its right; `left` of it the outline on from (1, 4). */
    const topped = (left: readonly Vector3[]): { mesh: HalfEdgeMesh; top: Face } => {
        const mesh = new HalfEdgeMesh(), ps = [at(-6, 0), at(5, 0), at(3, 4), at(1, 4), ...left];
        addCurvedPolygonPrismShell(mesh, ps, ps.map((p, i) => (i === 1 ? arcJSON(new Vector3(), up, p, ps[2], 1) : LINE)), DEEP);
        return { mesh, top: faceOn(mesh, ps[3], new Vector3(0, 1, 0)) };
    };
    const right = (u: number): number => Math.sqrt(25 - (4 - u) ** 2);

    const fall = 7 * Math.tan(0.05 * Math.PI / 180);
    it.each([0.5, 0.9])('beside a slope of 0.05 degrees it is made straight (by %s), not refused as past where the two meet', async (d) => {
        const { mesh, top } = topped([at(-6, 4 - fall)]), start = computeSignedVolume(mesh);
        expect((await pull(mesh, top, d)).ok).toBe(true);
        expect((computeSignedVolume(mesh) - start) / DEEP).toBeCloseTo(2 * d, 6);
    });
    it('pushed in beside that slope with a slot at its end, the part past the slot stays', async () => {
        // The slope falls to x = -2; a slot 1 wide and 3 deep, and a post beyond it as high as the slope's end.
        const low = 4 - fall * 3 / 7, { mesh, top } = topped([at(-2, low), at(-2, 1), at(-3, 1), at(-3, low), at(-6, low)]), start = computeSignedVolume(mesh);
        expect((await pull(mesh, top, -0.5)).ok).toBe(true);
        const gone = between(0.5, (u) => right(u) - 1) + 3 * 0.5 - 3 * (4 - low) / 2;
        expect((start - computeSignedVolume(mesh)) / DEEP).toBeCloseTo(gone, 6);
    });
    it('pushed in past the floor a slope falls to, its side goes on in the slope', async () => {
        const { mesh, top } = topped([at(0, 3), at(-6, 3)]), start = computeSignedVolume(mesh);
        expect((await pull(mesh, top, -1.5)).ok).toBe(true);
        expect((start - computeSignedVolume(mesh)) / DEEP).toBeCloseTo(between(1.5, (u) => right(u) - 1 + u), 6);
    });
});

describe('a foot of an arch with a blind hole in it, between the arch\'s two round sides', () => {
    /** The outside round (6.5, -7.2) and the inside round (6.5, -32/11), both through the feet at y = 0; the hole is 1 deep (DeepCAD 0009-00097593). */
    const OUT = { center: at(6.5, -7.2), radius: 9.7 }, IN = { center: at(6.5, -32 / 11), radius: Math.hypot(4.2, 32 / 11) };
    const HOLE = { x: 1.7, radius: 0.1, deep: 1 };
    const arch = (): { mesh: HalfEdgeMesh; foot: Face } => {
        const whole = new HalfEdgeMesh(), rod = new HalfEdgeMesh();
        const ps = [at(0, 0), at(2.3, 0), at(6.5, IN.center.y + IN.radius), at(10.7, 0), at(13, 0), at(6.5, 2.5)];
        addCurvedPolygonPrismShell(whole, ps, [LINE, arcJSON(IN.center, up, ps[1], ps[2], -1), arcJSON(IN.center, up, ps[2], ps[3], -1), LINE, arcJSON(OUT.center, up, ps[4], ps[5], 1), arcJSON(OUT.center, up, ps[5], ps[0], 1)], DEEP);
        const axis = new Vector3(HOLE.x, -1, DEEP / 2), y = new Vector3(0, 1, 0);
        const ring = [[1, 0], [0, -1], [-1, 0], [0, 1]].map(([a, b]) => axis.clone().add(new Vector3(a * HOLE.radius, 0, b * HOLE.radius)));
        addCurvedPolygonPrismShell(rod, ring, ring.map((p, i) => arcJSON(axis, y, p, ring[(i + 1) % 4], 1)), 1 + HOLE.deep);
        const drilled = exactBoolean(whole, rod, 'difference');
        if (drilled.kind !== 'exact') throw new Error(drilled.message);
        return { mesh: drilled.mesh, foot: faceOn(drilled.mesh, new Vector3(), new Vector3(0, -1, 0)) };
    };
    const xOf = (c: typeof OUT, v: number) => c.center.x - Math.sqrt(c.radius * c.radius - (v - c.center.y) ** 2);
    /** The hole's section left of the inside, at the height `v`. */
    const holeAt = (v: number) => {
        const t = Math.max(-1, Math.min(1, (xOf(IN, v) - HOLE.x) / HOLE.radius));
        return HOLE.radius ** 2 * (t * Math.sqrt(1 - t * t) + Math.asin(t) + Math.PI / 2);
    };

    it.each([['short of the hole\'s floor', 0.9], ['past it, and the hole is gone', 1.185], ['far past it', 2]])('pushed in %s', async (_name, d) => {
        const { mesh, foot } = arch(), start = computeSignedVolume(mesh);
        expect((await pull(mesh, foot, -d)).ok).toBe(true);
        const cut = DEEP * between(d, (u) => xOf(IN, u) - xOf(OUT, u)) - Math.PI * HOLE.radius ** 2 * Math.min(d, HOLE.deep);
        expect(start - computeSignedVolume(mesh)).toBeCloseTo(cut, 6);
        expect([...mesh.faces.values()].some((f) => f.innerLoops.length > 0)).toBe(d < HOLE.deep);
    });
    it.each([['where the inside comes near the hole', 0.2], ['on through the hole, which opens to the inside', 1.185]])('pulled out to %s', async (_name, d) => {
        const { mesh, foot } = arch(), start = computeSignedVolume(mesh);
        expect((await pull(mesh, foot, d)).ok).toBe(true);
        const grown = DEEP * between(d, (u) => xOf(IN, -u) - xOf(OUT, -u)) - between(d, (u) => holeAt(-u));
        expect(computeSignedVolume(mesh) - start).toBeCloseTo(grown, 5);
    });
});
