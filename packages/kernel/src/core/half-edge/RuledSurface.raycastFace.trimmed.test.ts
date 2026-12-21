/**
 * `raycastFace` picks the face's TRUE trimmed region — not the triangle
 * fan of its corner vertices.
 *
 * Until 2026-09-20 every planar face that was not a monogon or digon fell
 * to a fan of the corner vertices from `vertices[0]`. Three defects, all
 * reproduced on main and pinned here:
 *
 *  1. arc boundary edges ignored when n ≥ 3 (pac-man: body unpickable,
 *     MOUTH — outside the face — reported on-face);
 *  2. inner loops ignored (a ray through a window hit the holed wall);
 *  3. concave polygons wrong, and wrong DIFFERENTLY per starting corner
 *     (L-face: the notch registered as on-face for 4 of 6 loop starts).
 *
 * Every fixture is built twice: in the XY plane, and in a TILTED plane far
 * from the origin with an OBLIQUE ray. Axis-aligned boxes with axis-aligned
 * rays are this repo's documented fixture blind spot: a drop-axis
 * projection, a Newell sum, or a plane-distance band can each be right on
 * `z = 0` and wrong everywhere else.
 *
 * Nothing here re-implements the production predicate: expectations are
 * closed-form facts about the authored shapes ("(1.6, 0.4) is in the
 * mouth"), and the unit under test is always the real `raycastFace`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3, Ray } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { raycastFace } from './RuledSurface';
import type { ArcCurve } from './EdgeCurve';

// ─── Plane frames ───────────────────────────────────────────────────────

interface Frame {
    name: string;
    o: Vector3;
    u: Vector3;
    v: Vector3;
    n: Vector3;
    /** Direction every probe ray travels (unit, pointing INTO the plane). */
    rayDir: Vector3;
}

function makeFrames(): Frame[] {
    const xy: Frame = {
        name: 'XY plane, perpendicular ray',
        o: new Vector3(0, 0, 0),
        u: new Vector3(1, 0, 0),
        v: new Vector3(0, 1, 0),
        n: new Vector3(0, 0, 1),
        rayDir: new Vector3(0, 0, -1),
    };
    const n = new Vector3(1, 2, 3).normalize();
    const u = new Vector3().crossVectors(n, new Vector3(0, 0, 1)).normalize();
    const v = new Vector3().crossVectors(n, u).normalize();
    const tilted: Frame = {
        name: 'tilted plane off-origin, oblique ray',
        o: new Vector3(40, -25, 17),
        u, v, n,
        rayDir: n.clone().multiplyScalar(-1)
            .addScaledVector(u, -0.35).addScaledVector(v, 0.2).normalize(),
    };
    return [xy, tilted];
}

const at = (f: Frame, x: number, y: number): Vector3 =>
    f.o.clone().addScaledVector(f.u, x).addScaledVector(f.v, y);

/** A ray that pierces the fixture's plane at in-plane coordinates (x, y). */
function rayThrough(f: Frame, x: number, y: number): Ray {
    const target = at(f, x, y);
    return new Ray(target.clone().addScaledVector(f.rayDir, -9), f.rayDir.clone());
}

function arcIn(
    f: Frame, cx: number, cy: number, radius: number,
    startDeg: number, sweepDeg: number, flip = false,
): ArcCurve {
    // refAxis points from the center toward t = 0; the arc then sweeps
    // counter-clockwise about `normal` (clockwise in-frame when flipped).
    const a = (startDeg * Math.PI) / 180;
    return {
        type: 'arc',
        center: at(f, cx, cy),
        normal: flip ? f.n.clone().multiplyScalar(-1) : f.n.clone(),
        radius,
        startAngle: 0,
        sweepAngle: (sweepDeg * Math.PI) / 180,
        refAxis: f.u.clone().multiplyScalar(Math.cos(a)).addScaledVector(f.v, Math.sin(a)),
    };
}

function hits(mesh: HalfEdgeMesh, face: Face, f: Frame, x: number, y: number): boolean {
    const out = new Vector3(NaN, NaN, NaN);
    const hit = raycastFace(face, mesh.getFaceVertices(face), rayThrough(f, x, y), out);
    if (hit) {
        // A reported hit must BE the piercing point — not merely "true".
        expect(out.distanceTo(at(f, x, y))).toBeLessThan(1e-6);
    }
    return hit;
}

// ─── Fixtures ───────────────────────────────────────────────────────────

/** Center C, A at 0°, B at 30°; lips C→B and A→C; a 330° arc B→A. */
function buildPacman(f: Frame, R = 2): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const th = Math.PI / 6;
    const C = mesh.addVertex(at(f, 0, 0));
    const A = mesh.addVertex(at(f, R, 0));
    const B = mesh.addVertex(at(f, R * Math.cos(th), R * Math.sin(th)));
    mesh.makeFaceEdge(C, B, true);
    mesh.makeFaceEdge(A, C, true);
    mesh.makeArcEdge(B, A, arcIn(f, 0, 0, R, 30, 330));
    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    expect(mesh.getFaceVertices(faces[0]).length).toBe(3);
    return { mesh, face: faces[0] };
}

const L_RAW: ReadonlyArray<readonly [number, number]> =
    [[0, 0], [4, 0], [4, 1], [1, 1], [1, 4], [0, 4]];

function buildL(f: Frame, startCorner: number): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const q = L_RAW.map((_, i) => L_RAW[(i + startCorner) % 6])
        .map(([x, y]) => mesh.addVertex(at(f, x, y)));
    for (let i = 0; i < 6; i++) mesh.makeFaceEdge(q[i], q[(i + 1) % 6]);
    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    return { mesh, face: faces[0] };
}

function buildHoledSquare(f: Frame): { mesh: HalfEdgeMesh; holed: Face; pane: Face } {
    const mesh = new HalfEdgeMesh();
    const sq = (h: number) =>
        [[-h, -h], [h, -h], [h, h], [-h, h]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
    const o = sq(3);
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(o[i], o[(i + 1) % 4]);
    const inn = sq(1);
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(inn[i], inn[(i + 1) % 4]);
    const faces = [...mesh.faces.values()];
    const holed = faces.find((x) => x.innerLoops.length === 1);
    const pane = faces.find((x) => x.innerLoops.length === 0);
    expect(faces.length).toBe(2);
    if (!holed || !pane) throw new Error('fixture: expected one holed face and one pane');
    return { mesh, holed, pane };
}

/**
 * A 6 × 6 square sheet carrying a D-shaped hole: the rectangle
 * (−1,−0.5) (1,−0.5) (1,0) (−1,0) whose top side is replaced by a 180° arc
 * over (0, 1). Read by its CORNERS the hole is just the thin rectangle; the
 * half-disc above it exists only in the arc.
 */
function buildSquareWithArcHole(f: Frame): { mesh: HalfEdgeMesh; holed: Face; pane: Face } {
    const mesh = new HalfEdgeMesh();
    const o = [[-3, -3], [3, -3], [3, 3], [-3, 3]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
    for (let i = 0; i < 4; i++) mesh.makeFaceEdge(o[i], o[(i + 1) % 4]);
    const sheet = [...mesh.faces.values()][0];
    const h = [[-1, -0.5], [1, -0.5], [1, 0], [-1, 0]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
    mesh.makeFaceEdge(h[0], h[1]);
    mesh.makeFaceEdge(h[1], h[2]);
    mesh.makeFaceEdge(h[3], h[0]);
    mesh.makeArcEdge(h[2], h[3], arcIn(f, 0, 0, 1, 0, 180));
    const pane = [...mesh.faces.values()].find((x) => x !== sheet);
    if (!pane) throw new Error('fixture: the D-shaped pane face was not detected');
    // Face detection routes a drawn loop as an inner loop of its enclosing
    // face; fall back to the explicit `punchHole` idiom the BSP holed-face
    // fixtures use if it did not.
    const holed = mesh.faces.get(sheet.id);
    if (!holed) throw new Error('fixture: the sheet did not survive');
    const paneTwin = pane.outerLoop?.twin;
    if (holed.innerLoops.length === 0 && paneTwin) mesh.punchHole(holed, paneTwin);
    expect(holed.innerLoops.length).toBe(1);
    return { mesh, holed, pane };
}

/**
 * A pentagon (0,0) (2,0) (2,2) (1,2) (0,2) whose (2,0)→(2,2) side is a
 * semicircle about (2,1). Five edges ⇒ a `planar` descriptor (no rails),
 * so this is the n ≥ 3 arc-edge case in its plainest form.
 *  - `bulge`: the arc bows OUT to x = 3 (a D-shape);
 *  - `bite`:  the arc bows IN to x = 1 (a bite out of the rectangle).
 */
function buildArcSided(f: Frame, kind: 'bulge' | 'bite'): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const p = [[0, 0], [2, 0], [2, 2], [1, 2], [0, 2]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
    mesh.makeFaceEdge(p[0], p[1], true);
    mesh.makeFaceEdge(p[2], p[3], true);
    mesh.makeFaceEdge(p[3], p[4], true);
    mesh.makeFaceEdge(p[4], p[0], true);
    // From (2,0): −90° about (2,1). CCW for the bulge, CW for the bite.
    mesh.makeArcEdge(p[1], p[2], arcIn(f, 2, 1, 1, -90, 180, kind === 'bite'));
    const faces = [...mesh.faces.values()];
    expect(faces.length).toBe(1);
    expect(faces[0].surface.kind).toBe('planar');
    return { mesh, face: faces[0] };
}

// ─── Tests ──────────────────────────────────────────────────────────────

for (const f of makeFrames()) {
    describe(`raycastFace — trimmed planar region [${f.name}]`, () => {
        describe('pac-man: two lips + a 330° major arc (defect 1)', () => {
            it('hits the body, including the far side from the corners', () => {
                const { mesh, face } = buildPacman(f);
                for (const [x, y] of [[1, -0.5], [0, -1], [-1, 1], [0.3, 1.2], [-1.5, 0], [-1.9, 0.1], [0, 1.95]]) {
                    expect(hits(mesh, face, f, x, y), `body (${x}, ${y})`).toBe(true);
                }
            });

            it('misses the mouth — the corner fan IS the mouth', () => {
                const { mesh, face } = buildPacman(f);
                for (const [x, y] of [[1.6, 0.4], [1, 0.25], [1.8, 0.2], [0.5, 0.1]]) {
                    expect(hits(mesh, face, f, x, y), `mouth (${x}, ${y})`).toBe(false);
                }
            });

            it('misses outside the disc', () => {
                const { mesh, face } = buildPacman(f);
                for (const [x, y] of [[-2.2, 0], [0, 2.2], [1.6, -1.6], [2.5, 0.5]]) {
                    expect(hits(mesh, face, f, x, y), `outside (${x}, ${y})`).toBe(false);
                }
            });
        });

        describe('holed face (defect 2)', () => {
            it('a ray through a square hole misses the holed face and hits the pane', () => {
                const { mesh, holed, pane } = buildHoledSquare(f);
                for (const [x, y] of [[0.3, 0.2], [-0.9, 0.9], [0, 0]]) {
                    expect(hits(mesh, holed, f, x, y), `hole (${x}, ${y}) vs holed`).toBe(false);
                    expect(hits(mesh, pane, f, x, y), `hole (${x}, ${y}) vs pane`).toBe(true);
                }
            });

            it('the annulus still hits, and only the holed face', () => {
                const { mesh, holed, pane } = buildHoledSquare(f);
                for (const [x, y] of [[2, 0], [0, -2], [-2.5, 2.5], [1.1, 1.1]]) {
                    expect(hits(mesh, holed, f, x, y), `annulus (${x}, ${y}) vs holed`).toBe(true);
                    expect(hits(mesh, pane, f, x, y), `annulus (${x}, ${y}) vs pane`).toBe(false);
                }
                expect(hits(mesh, holed, f, 3.2, 0)).toBe(false);
            });

            it('an ARC-bounded hole is trimmed along the arc, not its corners', () => {
                const { mesh, holed, pane } = buildSquareWithArcHole(f);
                // Inside the D — mostly ABOVE its corner rectangle.
                for (const [x, y] of [[0, 0.5], [0.6, 0.6], [-0.9, 0.2], [0, 0.95], [0, -0.3]]) {
                    expect(hits(mesh, holed, f, x, y), `arc hole (${x}, ${y})`).toBe(false);
                    expect(hits(mesh, pane, f, x, y), `pane (${x}, ${y})`).toBe(true);
                }
                // Beside the arc (inside its bounding box) and below the D.
                for (const [x, y] of [[0.8, 0.8], [-0.9, 0.9], [0, 1.05], [0, -0.6], [1.1, -0.2]]) {
                    expect(hits(mesh, holed, f, x, y), `sheet (${x}, ${y})`).toBe(true);
                    expect(hits(mesh, pane, f, x, y), `not pane (${x}, ${y})`).toBe(false);
                }
            });
        });

        describe('concave L-face, authored from each of its six corners (defect 3)', () => {
            for (let start = 0; start < 6; start++) {
                it(`start corner ${start}: the notch misses, both arms hit`, () => {
                    const { mesh, face } = buildL(f, start);
                    let notchHits = 0;
                    for (let i = 0; i < 12; i++) for (let j = 0; j < 12; j++) {
                        if (hits(mesh, face, f, 1.2 + i * 0.22, 1.2 + j * 0.22)) notchHits++;
                    }
                    expect(notchHits, 'on-face samples in the notch (of 144)').toBe(0);
                    let armMisses = 0;
                    for (let i = 0; i < 12; i++) {
                        if (!hits(mesh, face, f, 0.5, 1.3 + i * 0.2)) armMisses++; // vertical arm
                        if (!hits(mesh, face, f, 1.3 + i * 0.2, 0.5)) armMisses++; // horizontal arm
                    }
                    expect(armMisses, 'missed samples inside the arms (of 24)').toBe(0);
                    expect(hits(mesh, face, f, 0.5, 0.5), 'the elbow').toBe(true);
                });
            }
        });

        describe('arc-sided pentagon (n ≥ 3 with one arc edge)', () => {
            it('D-shape: the bulge past the corner rectangle hits', () => {
                const { mesh, face } = buildArcSided(f, 'bulge');
                for (const [x, y] of [[2.8, 1], [2.5, 0.4], [2.5, 1.6], [1, 1]]) {
                    expect(hits(mesh, face, f, x, y), `D (${x}, ${y})`).toBe(true);
                }
                // Inside the arc's bounding box, outside the arc.
                for (const [x, y] of [[2.9, 0.2], [2.9, 1.8], [3.1, 1]]) {
                    expect(hits(mesh, face, f, x, y), `past D (${x}, ${y})`).toBe(false);
                }
            });

            it('bite: the region the arc removes misses', () => {
                const { mesh, face } = buildArcSided(f, 'bite');
                for (const [x, y] of [[1.5, 1], [1.2, 1], [1.8, 0.5], [1.9, 1.5]]) {
                    expect(hits(mesh, face, f, x, y), `bite (${x}, ${y})`).toBe(false);
                }
                for (const [x, y] of [[0.5, 1], [0.9, 1], [1.3, 0.1], [1.5, 1.9]]) {
                    expect(hits(mesh, face, f, x, y), `kept (${x}, ${y})`).toBe(true);
                }
            });
        });

        describe('unchanged behavior', () => {
            it('a convex quad', () => {
                const mesh = new HalfEdgeMesh();
                const p = [[0, 0], [3, 0], [3, 2], [0, 2]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
                for (let i = 0; i < 4; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 4]);
                const face = [...mesh.faces.values()][0];
                expect(hits(mesh, face, f, 1.5, 1)).toBe(true);
                expect(hits(mesh, face, f, 2.99, 1.99)).toBe(true);
                expect(hits(mesh, face, f, 3.01, 1)).toBe(false);
                expect(hits(mesh, face, f, -0.01, 1)).toBe(false);
            });

            it('a triangle', () => {
                const mesh = new HalfEdgeMesh();
                const p = [[0, 0], [2, 0], [1, 2]].map(([x, y]) => mesh.addVertex(at(f, x, y)));
                for (let i = 0; i < 3; i++) mesh.makeFaceEdge(p[i], p[(i + 1) % 3]);
                const face = [...mesh.faces.values()][0];
                expect(hits(mesh, face, f, 1, 0.5)).toBe(true);
                expect(hits(mesh, face, f, 0.2, 1.5)).toBe(false);
            });

            it('a monogon disc', () => {
                const mesh = new HalfEdgeMesh();
                const { face } = mesh.makeCircleEdge(at(f, 1, 1), 2, f.n.clone());
                expect(mesh.getFaceVertices(face).length).toBe(1);
                expect(hits(mesh, face, f, 1, 1)).toBe(true);
                expect(hits(mesh, face, f, 1 - 1.99, 1)).toBe(true); // far from the lone vertex
                expect(hits(mesh, face, f, 1, 1 + 1.99)).toBe(true);
                expect(hits(mesh, face, f, 1 + 1.45, 1 + 1.45)).toBe(false); // r ≈ 2.05
                expect(hits(mesh, face, f, 3.1, 1)).toBe(false);
            });

            it('a digon lens (two arcs sharing endpoints)', () => {
                const mesh = new HalfEdgeMesh();
                // Two unit-ish arcs through (−1, 0) and (1, 0): centers (0, ∓1), r = √2.
                const a = mesh.addVertex(at(f, -1, 0));
                const b = mesh.addVertex(at(f, 1, 0));
                const r = Math.SQRT2;
                mesh.makeArcEdge(a, b, arcIn(f, 0, 1, r, 225, 90)); // lower bow, apex y = 1 − √2
                mesh.makeArcEdge(b, a, arcIn(f, 0, -1, r, 45, 90), false, true); // upper bow
                const face = [...mesh.faces.values()][0];
                expect(mesh.faces.size).toBe(1);
                expect(mesh.getFaceVertices(face).length).toBe(2);
                expect(hits(mesh, face, f, 0, 0)).toBe(true);
                expect(hits(mesh, face, f, 0, 0.4)).toBe(true);
                expect(hits(mesh, face, f, 0, -0.4)).toBe(true);
                expect(hits(mesh, face, f, 0, 0.45)).toBe(false); // apex is √2 − 1 ≈ 0.414
                expect(hits(mesh, face, f, 0.9, 0.2)).toBe(false);
            });
        });
    });
}

describe('raycastFace — curved and solid faces are unchanged', () => {
    it('a cuboid side (a flat quad carrying a `ruled` descriptor) picks exactly', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(-1, -2, 0), max: new Vector3(1, 2, 3) });
        const top = [...mesh.faces.values()].find((x) =>
            mesh.getFaceVertices(x).every((v) => v.position.z > 2.5));
        if (!top) throw new Error('fixture: no top face');
        expect(top.surface.kind).toBe('ruled');
        const out = new Vector3();
        const dir = new Vector3(0.2, -0.1, -1).normalize();
        const through = (x: number, y: number) =>
            new Ray(new Vector3(x, y, 3).addScaledVector(dir, -5), dir.clone());
        expect(raycastFace(top, mesh.getFaceVertices(top), through(0.5, 1.5), out)).toBe(true);
        expect(out.distanceTo(new Vector3(0.5, 1.5, 3))).toBeLessThan(1e-9);
        expect(raycastFace(top, mesh.getFaceVertices(top), through(1.01, 0), out)).toBe(false);
        expect(raycastFace(top, mesh.getFaceVertices(top), through(0, -2.01), out)).toBe(false);
    });

    it('a cylinder wall (ruled, arc rails) hits on its bulge and misses beside it', () => {
        const mesh = new HalfEdgeMesh();
        const { face: disc } = mesh.makeCircleEdge(new Vector3(0, 0, 0), 2, new Vector3(0, 0, 1));
        mesh.extrudeFace(disc, 4);
        const wall = [...mesh.faces.values()].find((x) => x.surface.kind === 'ruled');
        if (!wall) throw new Error('fixture: no ruled wall');
        const verts = mesh.getFaceVertices(wall);
        const out = new Vector3();
        // Horizontal ray at mid-height aimed at the axis from a skew
        // direction: enters the wall at radius 2.
        const dir = new Vector3(-1, -0.5, 0).normalize();
        const ray = new Ray(new Vector3(0, 0, 2).addScaledVector(dir, -10), dir);
        expect(raycastFace(wall, verts, ray, out)).toBe(true);
        expect(Math.hypot(out.x, out.y)).toBeGreaterThan(1.99);
        expect(Math.hypot(out.x, out.y)).toBeLessThan(2.001);
        expect(out.z).toBeCloseTo(2, 6);
        // Same direction, offset sideways past the silhouette.
        const side = new Vector3(0.5, -1, 0).normalize();
        const miss = new Ray(new Vector3(0, 0, 2).addScaledVector(side, 2.2).addScaledVector(dir, -10), dir);
        expect(raycastFace(wall, verts, miss, out)).toBe(false);
        // Above the wall's height.
        const over = new Ray(new Vector3(0, 0, 4.5).addScaledVector(dir, -10), dir);
        expect(raycastFace(wall, verts, over, out)).toBe(false);
    });

    it('a half-cylinder band does not report hits on its flat SEAM plane', () => {
        // A digon band's four corners are exactly coplanar — they span the
        // seam plane, a full radius off the wall. The corner fan used to be
        // the "backstop" when the strip missed, so a ray that passed beside
        // the wall but through the seam rectangle reported a hit on a face
        // it never touched.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(-2, 0, 0));
        const b = mesh.addVertex(new Vector3(2, 0, 0));
        mesh.makeFaceEdge(a, b, true);
        const arc: ArcCurve = {
            type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1),
            radius: 2, startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(1, 0, 0),
        };
        mesh.makeArcEdge(b, a, arc, false, true);
        const half = [...mesh.faces.values()][0];
        mesh.extrudeFace(half, 3);
        const band = [...mesh.faces.values()].find((x) =>
            x.surface.kind === 'ruled' && x.outerLoop !== null &&
            mesh.getFaceEdges(x).some((h) => h.curve.type === 'arc'));
        if (!band) throw new Error('fixture: no curved band');
        const verts = mesh.getFaceVertices(band);
        const zs = verts.map((v) => v.position.z);
        const zLo = Math.min(...zs), zHi = Math.max(...zs);
        expect(zHi - zLo).toBeCloseTo(3, 9);
        const out = new Vector3();
        // Climbing steeply through the seam rectangle just under the top
        // rim: crosses y = 0 at x = 0, z = zHi − 0.4 (inside the rectangle
        // the four corners span), then leaves through the top cap at
        // y = 0.2 — it never gets near the wall, which is at y = 2 there.
        const dir = new Vector3(0, 1, 2).normalize();
        const through = new Ray(new Vector3(0, -0.2, zHi - 0.8), dir);
        expect(raycastFace(band, verts, through, out)).toBe(false);
        // Traveling along +y through the seam rectangle INTO the wall: the
        // hit is on the wall (y = +2), not on the seam plane (y = 0).
        const into = new Ray(new Vector3(0, -10, (zLo + zHi) / 2), new Vector3(0, 1, 0));
        expect(raycastFace(band, verts, into, out)).toBe(true);
        expect(out.y).toBeGreaterThan(1.99);
    });
});

describe('raycastFace — fallbacks never throw', () => {
    it('a stub face with no loop falls back to its vertices (concave-correct)', () => {
        const mesh = new HalfEdgeMesh();
        const verts = L_RAW.map(([x, y]) => mesh.addVertex(new Vector3(x, y, 0)));
        const stub = { id: 'stub', outerLoop: null, innerLoops: [], surface: { kind: 'planar' } } as unknown as Face;
        const out = new Vector3();
        const down = (x: number, y: number) => new Ray(new Vector3(x, y, 5), new Vector3(0, 0, -1));
        expect(raycastFace(stub, verts, down(0.5, 3), out)).toBe(true);
        expect(raycastFace(stub, verts, down(3, 3), out)).toBe(false);
    });

    it('a ray parallel to the face, and a ray pointing away, both miss', () => {
        const f = makeFrames()[1];
        const { mesh, face } = buildL(f, 0);
        const out = new Vector3();
        const verts = mesh.getFaceVertices(face);
        expect(raycastFace(face, verts, new Ray(at(f, -5, 0.5), f.u.clone()), out)).toBe(false);
        const away = new Ray(at(f, 0.5, 0.5).addScaledVector(f.n, 2), f.n.clone());
        expect(raycastFace(face, verts, away, out)).toBe(false);
        // Two-sided: from BEHIND the face it still hits.
        const behind = new Ray(at(f, 0.5, 0.5).addScaledVector(f.n, -2), f.n.clone());
        expect(raycastFace(face, verts, behind, out)).toBe(true);
    });
});
