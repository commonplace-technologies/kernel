/**
 * A vertex whose outgoing edges are all wires and do NOT lie
 * in one plane (a 3D wire corner: a roof ridge, any corner of a solid drawn
 * edge by edge before its faces close) used to be sorted around the plane
 * of whichever two edges the rotation walk listed first. That plane's SIGN
 * followed edge order, which followed `v.halfEdge`, which followed the last
 * sort's world-Z-up angle reference — so it varied with draw order, draw
 * direction and frame. A reversed sense turns the walk into the wrong
 * sector: the face that should close does not, or a skew loop closes in its
 * place, and `validateMesh` stays clean either way.
 *
 * The fix has two parts (`HalfEdgeMesh`):
 *
 *  - **Default (sort time).** A free corner whose edges span a pointed cone
 *    is sorted around the cone's outward axis (`outwardConeAxis`): the
 *    cone's own cyclic order, counter-clockwise seen from outside — frame-
 *    free, and the rotation an outward-wound convex corner has.
 *  - **Closure (face-detection time).** Before a new edge's sides are
 *    walked, `orientFreeWireCornersForClosure` enumerates the walks each
 *    free corner's two senses allow and keeps the best compatible pair:
 *    most planar loops closed, no skew loop minted through a free corner,
 *    then the geometric default. So the sense agrees with whatever faces are
 *    already built — the ridge closes its gable whichever way the floor was
 *    drawn.
 *
 * This file is the probe matrix: two solids, several authoring orders, each
 * drawn as listed, with every edge reversed, and with alternate edges
 * reversed; three frames (identity; rotated off-origin; rotated, scaled ×40
 * and far off-origin); both entry points. Every case must reach the SAME
 * face census, a closed χ = 2 shell, `validateMesh`-clean, consistently
 * wound (`validateMesh(mesh, sign)` clean for the sign it closed with).
 *
 * What is NOT asserted here, and why (see the limitations list):
 *  - the WINDING of a shell whose first face is a flat polygon of fresh
 *    vertices still follows that polygon's draw direction —
 *    only shells whose first face closes through a free corner are pinned
 *    right-side-out below;
 *  - orders that close two flat faces independently with opposite windings
 *    (a floor and a top both drawn counter-clockwise) cannot join them —
 *    a sheet-orientation conflict, not a fan-sort one;
 *  - the tetrahedron: its last face is rejected by `detectFace`'s
 *    outer-boundary rule at every acute dihedral, whatever the fan order.
 */
import { describe, it, expect } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { HalfEdge, Vertex } from './HalfEdgeMesh';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';
import { kernelLine } from './KernelLine.testutil';

type P3 = readonly [number, number, number];
type E = readonly [number, number];

const FRAMES: { name: string; m: Matrix4 }[] = [
    { name: 'identity', m: new Matrix4() },
    {
        name: 'rotated off-origin',
        m: new Matrix4().makeRotationAxis(new Vector3(0.3, -0.5, 0.81).normalize(), 1.1).setPosition(7.3, -4.1, 2.9),
    },
    {
        name: 'rotated, ×40, far off-origin',
        m: new Matrix4()
            .makeRotationAxis(new Vector3(-0.7, 0.2, 0.4).normalize(), 2.3)
            .scale(new Vector3(40, 40, 40))
            .setPosition(-300, 120, 55),
    },
];

const ENTRIES: { name: string; draw: (m: HalfEdgeMesh, a: Vertex, b: Vertex) => void }[] = [
    { name: 'kernelLine', draw: (m, a, b) => { kernelLine(m, a, b); } },
    { name: 'sketchDrawSegment', draw: (m, a, b) => { sketchDrawSegment(m, a, b); } },
];

// ── The solids ──────────────────────────────────────────────────────────

/** 2×2 plan, walls to z=2, ridge along Y at x=1, z=3 (HousePrimitive.test.ts). */
const HOUSE_PTS: P3[] = [
    [0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0],
    [0, 0, 2], [2, 0, 2], [2, 2, 2], [0, 2, 2],
    [1, 0, 3], [1, 2, 3],
];
const HOUSE_FACES = ['0123', '01458', '0347', '1256', '23679', '4789', '5689'];
const HOUSE_VOLUME = 10;
const HOUSE_ORDERS: Record<string, E[]> = {
    // The issue's two named orders.
    natural: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7], [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9]],
    ridgeFirst: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7], [4, 7], [5, 6], [8, 9], [4, 8], [8, 5], [7, 9], [9, 6]],
    // Top down: the first face (a roof slope) closes through the ridge.
    roofFirst: [[8, 9], [4, 8], [8, 5], [7, 9], [9, 6], [4, 7], [5, 6], [0, 4], [1, 5], [2, 6], [3, 7], [0, 1], [1, 2], [2, 3], [3, 0]],
};
/** Posts before the outline: the floor closes through four free corners. */
const HOUSE_POSTS_FIRST: E[] = [[0, 4], [1, 5], [2, 6], [3, 7], [0, 1], [1, 2], [2, 3], [3, 0], [4, 7], [5, 6], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9]];
const HOUSE_GABLES_FIRST: E[] = [[0, 1], [1, 5], [5, 8], [8, 4], [4, 0], [3, 2], [2, 6], [6, 9], [9, 7], [7, 3], [1, 2], [0, 3], [5, 6], [4, 7], [8, 9]];
const HOUSE_SIDES_FIRST: E[] = [[0, 3], [3, 7], [7, 4], [4, 0], [1, 2], [2, 6], [6, 5], [5, 1], [0, 1], [3, 2], [4, 8], [8, 5], [7, 9], [9, 6], [8, 9]];
/**
 * Further orders that close consistently. Excluded (file doc and
 * the limitation regressions): posts-first drawn backwards, and gables-first
 * and sides-first as drawn — each closes two flat faces (floor and roof
 * slopes; the two gables; the two side walls) independently, with opposite
 * windings, before anything joins them.
 */
const HOUSE_EXTRA: Record<string, E[]> = {
    postsFirst: HOUSE_POSTS_FIRST,
    'postsFirst (every edge reversed)': reversed(HOUSE_POSTS_FIRST),
    'postsFirst (alternate edges reversed)': alternate(HOUSE_POSTS_FIRST),
    'gablesFirst (alternate edges reversed)': alternate(HOUSE_GABLES_FIRST),
    'gablesFirst (drawn backwards)': backwards(HOUSE_GABLES_FIRST),
    'sidesFirst (drawn backwards)': backwards(HOUSE_SIDES_FIRST),
};

/** A 3 × 2 × 1.5 box. */
const CUBOID_PTS: P3[] = [
    [0, 0, 0], [3, 0, 0], [3, 2, 0], [0, 2, 0],
    [0, 0, 1.5], [3, 0, 1.5], [3, 2, 1.5], [0, 2, 1.5],
];
const CUBOID_FACES = ['0123', '0145', '0347', '1256', '2367', '4567'];
const CUBOID_VOLUME = 9;
const CUBOID_ORDERS: Record<string, E[]> = {
    floorPostsTop: [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7], [4, 5], [5, 6], [6, 7], [7, 4]],
    wallByWall: [[0, 1], [1, 5], [5, 4], [4, 0], [1, 2], [2, 6], [6, 5], [2, 3], [3, 7], [7, 6], [3, 0], [7, 4]],
};
const CUBOID_EXTRA: Record<string, E[]> = {
    'posts-first': [[0, 4], [1, 5], [2, 6], [3, 7], [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4]],
    'posts-first (every edge reversed)': reversed([[0, 4], [1, 5], [2, 6], [3, 7], [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4]]),
    'posts-first (alternate edges reversed)': alternate([[0, 4], [1, 5], [2, 6], [3, 7], [0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4]]),
    'top, posts, floor': ([[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]] as E[]).slice().reverse(),
};

function reversed(o: E[]): E[] { return o.map(([a, b]) => [b, a] as const); }
function alternate(o: E[]): E[] { return o.map(([a, b], i) => (i % 2 ? [b, a] as const : [a, b] as const)); }
function backwards(o: E[]): E[] { return o.slice().reverse(); }

/** Each named order as drawn, every edge reversed, alternate edges reversed, and drawn last-to-first. */
function withVariants(orders: Record<string, E[]>): [string, E[]][] {
    return Object.entries(orders).flatMap(([n, o]) => [
        [n, o],
        [`${n} (every edge reversed)`, reversed(o)],
        [`${n} (alternate edges reversed)`, alternate(o)],
        [`${n} (drawn backwards)`, backwards(o)],
    ] as [string, E[]][]);
}

// ── Harness ─────────────────────────────────────────────────────────────

interface Built { mesh: HalfEdgeMesh; census: string[]; volume: number }

function build(pts: P3[], order: E[], frame: Matrix4, draw: (m: HalfEdgeMesh, a: Vertex, b: Vertex) => void): Built {
    const mesh = new HalfEdgeMesh();
    const vs = pts.map((p) => mesh.addVertex(new Vector3(p[0], p[1], p[2]).applyMatrix4(frame)));
    const index = new Map(vs.map((v, i) => [v.id, i]));
    for (const [a, b] of order) draw(mesh, vs[a], vs[b]);
    const census = [...mesh.faces.values()]
        .map((f) => mesh.getFaceVertices(f, 'outer').map((v) => index.get(v.id)!).sort((x, y) => x - y).join(''))
        .sort();
    return { mesh, census, volume: computeSignedVolume(mesh) };
}

const euler = (m: HalfEdgeMesh) => m.vertices.size - m.halfEdges.size / 2 + m.faces.size;

function expectClosedShell(b: Built, faces: string[], volume: number, frame: Matrix4) {
    expect(b.census).toEqual([...faces].sort());
    expect(euler(b.mesh)).toBe(2);
    expect(validateMesh(b.mesh)).toEqual([]);
    // Consistently wound: the shell's own sign passes rule 10, and its
    // signed volume is the solid's volume (a mixed winding would not be).
    const sign = b.volume > 0 ? '+1' : '-1';
    expect(validateMesh(b.mesh, sign)).toEqual([]);
    expect(Math.abs(b.volume)).toBeCloseTo(volume * Math.abs(frame.determinant()), 3);
}

// ── The sort default ────────────────────────────────────────────────────

/** Outgoing edges of `v` in `.twin.next` rotation order. */
function rotation(v: Vertex): HalfEdge[] {
    const out: HalfEdge[] = [];
    let h = v.halfEdge!;
    do { out.push(h); h = h.rotationNext!; } while (h !== v.halfEdge && out.length < 16);
    return out;
}

describe('a free 3D wire corner sorts around its tangent cone', () => {
    const TIPS: P3[] = [[1, 0, 0], [0.2, 1, 0.1], [0.1, 0.3, 1]];
    const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];

    for (const frame of FRAMES) {
        for (const perm of PERMS) {
            for (const outward of [true, false]) {
                it(`three wires, inserted ${perm.join('')} ${outward ? 'from' : 'into'} the corner — ${frame.name}`, { repeats: 3 }, () => {
                    const mesh = new HalfEdgeMesh();
                    const c = mesh.addVertex(new Vector3(0, 0, 0).applyMatrix4(frame.m));
                    const tips = TIPS.map((p) => mesh.addVertex(new Vector3(...p).applyMatrix4(frame.m)));
                    for (const k of perm) {
                        if (outward) kernelLine(mesh, c, tips[k]);
                        else kernelLine(mesh, tips[k], c);
                    }
                    // The sort lists the fan counter-clockwise about the
                    // outward axis (−mean of the unit edge directions);
                    // the `.twin.next` walk visits that list backwards, so
                    // it turns CLOCKWISE about the outward axis.
                    const dirs = rotation(c).map((h) => h.vertex.position.clone().sub(c.position).normalize());
                    expect(dirs).toHaveLength(3);
                    const outwardAxis = dirs.reduce((s, d) => s.add(d), new Vector3()).negate().normalize();
                    let turn = 0;
                    for (let k = 0; k < 3; k++) turn += dirs[k].clone().cross(dirs[(k + 1) % 3]).dot(outwardAxis);
                    expect(turn).toBeLessThan(0);
                });
            }
        }
    }

    it('a four-wire apex lists its edges in cone order, whatever the insertion order', { repeats: 5 }, () => {
        for (const frame of FRAMES) {
            for (const order of [[0, 2, 1, 3], [3, 1, 0, 2], [1, 3, 2, 0]]) {
                const mesh = new HalfEdgeMesh();
                const base: P3[] = [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]];
                const apex = mesh.addVertex(new Vector3(1, 1, 1.7).applyMatrix4(frame.m));
                const corners = base.map((p) => mesh.addVertex(new Vector3(...p).applyMatrix4(frame.m)));
                for (const k of order) kernelLine(mesh, apex, corners[k]);
                const walk = rotation(apex).map((h) => corners.indexOf(h.vertex));
                // Consecutive entries are adjacent base corners (the
                // square's cyclic order), never a diagonal.
                for (let i = 0; i < 4; i++) {
                    const d = Math.abs(walk[i] - walk[(i + 1) % 4]);
                    expect(d === 1 || d === 3, `${frame.name} ${order.join('')}: ${walk.join(',')}`).toBe(true);
                }
            }
        }
    });
});

describe('ADR-080 W23 — the line route orders a free 3D corner round its cone too', () => {
    it('a four-wire apex drawn through the line route lists its edges in cone order', () => {
        for (const frame of FRAMES) {
            for (const order of [[0, 1, 2, 3], [0, 2, 1, 3], [3, 1, 0, 2], [1, 3, 2, 0]]) {
                const mesh = new HalfEdgeMesh();
                const base: P3[] = [[0, 0, 0], [2, 0, 0], [2, 2, 0], [0, 2, 0]];
                const apex = mesh.addVertex(new Vector3(1, 1, 1.7).applyMatrix4(frame.m));
                const corners = base.map((p) => mesh.addVertex(new Vector3(...p).applyMatrix4(frame.m)));
                // (A plane through two of the wires would order them in that plane.)
                for (const k of order) sketchDrawSegment(mesh, apex, corners[k]);
                const walk = rotation(apex).map((h) => corners.indexOf(h.vertex));
                for (let i = 0; i < 4; i++) {
                    const d = Math.abs(walk[i] - walk[(i + 1) % 4]);
                    expect(d === 1 || d === 3, `${frame.name} ${order.join('')}: ${walk.join(',')}`).toBe(true);
                }
            }
        }
    });
});

// ── Closure picks the sense the built faces require ──────────────────────

describe('the ridge closes its gable whichever way the floor was drawn', () => {
    // The original repro: ridge drawn as a free wire, then the front rakes.
    // Drawing 8→5 makes the ridge vertex a free degree-3 corner AND closes
    // the front gable through it; the floor (and so every wall) is wound
    // by its draw direction, so the ridge's sense must follow the walls.
    const PREFIX: E[] = [[0, 1], [1, 2], [2, 3], [3, 0], [0, 4], [1, 5], [2, 6], [3, 7], [4, 7], [5, 6], [8, 9], [4, 8], [8, 5]];
    for (const frame of FRAMES) {
        for (const [label, order] of [['floor counter-clockwise', PREFIX], ['floor clockwise', reversed(PREFIX)]] as const) {
            it(`${label} — ${frame.name}`, { repeats: 5 }, () => {
                const b = build(HOUSE_PTS, order, frame.m, (m, x, y) => { kernelLine(m, x, y); });
                expect(b.census).toEqual(['0123', '01458', '0347', '1256']);
                expect(validateMesh(b.mesh)).toEqual([]);
            });
        }
    }
});

// ── The probe matrix ────────────────────────────────────────────────────

describe('hand-drawn house: same census for every order, direction, frame and entry point', () => {
    const cases = [...withVariants(HOUSE_ORDERS), ...Object.entries(HOUSE_EXTRA)];
    for (const entry of ENTRIES) {
        for (const frame of FRAMES) {
            it.each(cases)(`%s — ${frame.name} — ${entry.name}`, { repeats: 2 }, (_label, order) => {
                expectClosedShell(build(HOUSE_PTS, order, frame.m, entry.draw), HOUSE_FACES, HOUSE_VOLUME, frame.m);
            });
        }
    }
});

describe('hand-drawn cuboid: same census for every order, direction, frame and entry point', () => {
    const cases = [...withVariants(CUBOID_ORDERS), ...Object.entries(CUBOID_EXTRA)];
    for (const entry of ENTRIES) {
        for (const frame of FRAMES) {
            it.each(cases)(`%s — ${frame.name} — ${entry.name}`, { repeats: 2 }, (_label, order) => {
                expectClosedShell(build(CUBOID_PTS, order, frame.m, entry.draw), CUBOID_FACES, CUBOID_VOLUME, frame.m);
            });
        }
    }
});

// ── Winding, where the first face closes through a free corner ──────────

describe('a shell whose first face closes through free corners closes right-side-out', () => {
    // The first face's winding is inherited by every later face. When that
    // face closes through free corners, the closure takes their geometric
    // default (outward), so the shell comes out +1 — independent of draw
    // direction and frame. (A first face that is a flat polygon of fresh
    // vertices still takes its draw direction.)
    const cases: [string, P3[], E[]][] = [
        ...([['postsFirst', HOUSE_POSTS_FIRST], ['roofFirst', HOUSE_ORDERS.roofFirst]] as const).flatMap(([n, o]) => [
            [`house ${n}`, HOUSE_PTS, o],
            [`house ${n} (every edge reversed)`, HOUSE_PTS, reversed(o)],
            [`house ${n} (alternate edges reversed)`, HOUSE_PTS, alternate(o)],
        ] as [string, P3[], E[]][]),
        ['cuboid posts-first', CUBOID_PTS, CUBOID_EXTRA['posts-first']],
        ['cuboid posts-first (every edge reversed)', CUBOID_PTS, CUBOID_EXTRA['posts-first (every edge reversed)']],
    ];
    for (const frame of FRAMES) {
        it.each(cases)(`%s — ${frame.name}`, { repeats: 2 }, (_label, pts, order) => {
            const b = build(pts, order, frame.m, (m, x, y) => { kernelLine(m, x, y); });
            expect(validateMesh(b.mesh, '+1')).toEqual([]);
        });
    }
});
