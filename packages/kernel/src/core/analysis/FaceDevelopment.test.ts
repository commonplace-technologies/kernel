/**
 * FaceDevelopment — curved faces flattened through the kernel's own
 * development, every boundary loop included.
 *
 * The regressions this locks, each against an INDEPENDENT closed-form
 * measure (the host's radius, height, sweep, never the kernel's
 * development map):
 *  - a rail was measured along a 16-point polyline, so a cylinder's
 *    pattern came out ≈ 0.2 % narrow — now exact;
 *  - holes (windows, decals) in a curved wall vanished from its pattern;
 *  - a decal disc or window pane on a curved wall (`host-patch`) had no
 *    pattern at all;
 *  - an oblique cone went through the RIGHT-cone closed form and came out
 *    the wrong shape, silently — now it is the strip unroll, flagged
 *    approximate.
 * Hosts: monogon cylinder, digon band, frustum, rotated + off-origin
 * cylinder, building-scale cylinder (the ADR-026 4c fixtures).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import type { RulingFamily } from '../math/BezierMath';
import { sampleHalfEdgeAtParameters } from '../half-edge/EdgeTessellation';
import { hasRails } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { tagWindowPanesAsHostPatch } from '../half-edge/WindowPaneHostPatch';
import { buildMonogonSolid, shearTopRail } from '../half-edge/DevelopedArcTrim.testutil';
import { HOSTS, imprint, type Host } from '../half-edge/DevelopedDiscBump.testutil';
import { digonBand, surfaceAt, type Wall } from '../bsp/TessellationGateway.hostPatch.testutil';
import { flatPieceOfFace, patternDeviation, unwrapNet, type FlatPiece } from './FlatPattern';
import { retagEdgeAsSurfaceTrim } from '../half-edge/MeshSurfaceTrimEdges';

beforeAll(async () => { await loadHostPatchImpl(); });

/**
 * The most area a polygon inscribed at the flat pattern's chord sag (its
 * budget for the host's part) can miss from a circle of radius `r`:
 * `(4/3)·(sag / r)` of it, to first order.
 */
const inscribedDeficit = (h: Wall, r: number, face: Face = h.host) => (4 / 3) * (patternDeviation(h.mesh, face) / r);

function piece(host: Wall, face: Face): FlatPiece {
    const p = flatPieceOfFace(host.mesh, face);
    if (typeof p === 'string') throw new Error(`no pattern: ${p}`);
    return p;
}

function ringArea(ring: readonly Vector2[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p.x * q.y - q.x * p.y;
    }
    return Math.abs(a / 2);
}

function pieceArea(p: FlatPiece): number {
    return p.loops.reduce((s, ring, i) => s + (i === 0 ? 1 : -1) * ringArea(ring), 0);
}

/** Lateral area of the host, from its own geometry: 2π·R̄·slant. */
function lateralArea(h: Host, height: number): number {
    const r0 = h.rAt(0), r1 = h.rAt(height);
    const slant = Math.hypot(height, r1 - r0);
    return Math.PI * (r0 + r1) * slant;
}

/** Axial height of a host fixture (its rails' separation along the axis). */
function axialHeight(h: Host): number {
    if (!hasRails(h.host.surface)) throw new Error('no rails');
    const a = h.host.surface.railA.vertex.position.clone().sub(h.center).dot(h.axis);
    const b = h.host.surface.railB.vertex.position.clone().sub(h.center).dot(h.axis);
    return Math.abs(b - a);
}

/** The fraction of a full turn the host's rail sweeps (1 for a monogon). */
function sweepFraction(h: Host): number {
    return h.name.startsWith('digon') ? 0.5 : 1;
}

describe.each(HOSTS.map((c) => [c.make().name, c] as const))('FaceDevelopment — %s', (_name, c) => {
    it('a plain wall unrolls to its exact lateral area and rail length', () => {
        const h = c.make();
        const p = piece(h, h.host);
        expect(p.kind).toBe('unrolled');
        expect(p.exact).toBe(true);
        const H = axialHeight(h);
        const want = lateralArea(h, H) * sweepFraction(h);
        const r0 = h.rAt(0), r1 = h.rAt(H);
        if (h.slope === 0) {
            // A cylinder develops to a rectangle: exact, not a 16-chord
            // polyline (which read ≈ 0.2 % narrow).
            expect(Math.abs(pieceArea(p) - want) / want).toBeLessThan(1e-9);
        } else {
            // A cone's rails develop to circular arcs, drawn at the chord
            // budget: short by at most the inscribed-polygon deficit of
            // the arc about the apex.
            const slant = Math.hypot(H, r1 - r0);
            const rhoMin = (Math.min(r0, r1) * slant) / Math.abs(r1 - r0);
            const err = (want - pieceArea(p)) / want;
            expect(err).toBeGreaterThanOrEqual(-1e-9);
            expect(err).toBeLessThan(inscribedDeficit(h, rhoMin));
        }
        // The rail lengths are exact on both.
        const rails = [p.railALength!, p.railBLength!].sort((a, b) => a - b);
        const want2 = [r0, r1].map((r) => 2 * Math.PI * r * sweepFraction(h)).sort((a, b) => a - b);
        rails.forEach((l, i) => expect(Math.abs(l - want2[i]) / want2[i]).toBeLessThan(1e-9));
    });

    it('a decal is a hole in the wall and a disc of its own, both exact', () => {
        const h = c.make();
        const { disc } = imprint(h, c.center, c.r);
        const circle = Math.PI * c.r * c.r;
        const wall = piece(h, h.host);
        expect(wall.loops).toHaveLength(2);
        // The hole is the developed circle: πr², inscribed at the chord budget.
        const holeErr = (circle - ringArea(wall.loops[1])) / circle;
        expect(holeErr).toBeGreaterThanOrEqual(-1e-9);
        expect(holeErr).toBeLessThan(inscribedDeficit(h, c.r));
        const H = axialHeight(h);
        const want = lateralArea(h, H) * sweepFraction(h) - circle;
        expect(Math.abs(pieceArea(wall) - want) / want).toBeLessThan(2e-4);
        // The hole sits inside the outer boundary.
        const [outer, hole] = wall.loops;
        const xs = outer.map((q) => q.x), ys = outer.map((q) => q.y);
        const bx = [Math.min(...xs), Math.max(...xs)], by = [Math.min(...ys), Math.max(...ys)];
        for (const q of hole) {
            expect(q.x).toBeGreaterThanOrEqual(bx[0] - 1e-9);
            expect(q.x).toBeLessThanOrEqual(bx[1] + 1e-9);
            expect(q.y).toBeGreaterThanOrEqual(by[0] - 1e-9);
            expect(q.y).toBeLessThanOrEqual(by[1] + 1e-9);
        }
        // The disc (a host-patch) has a pattern: the same circle.
        expect(disc.surface.kind).toBe('host-patch');
        const d = piece(h, disc);
        expect(d.exact).toBe(true);
        const discErr = (circle - pieceArea(d)) / circle;
        expect(discErr).toBeGreaterThanOrEqual(-1e-9);
        expect(discErr).toBeLessThan(inscribedDeficit(h, c.r, disc));
        // Round: every rim point the same distance from the centroid.
        const ctr = d.loops[0].reduce((s, q) => s.add(q), new Vector2()).divideScalar(d.loops[0].length);
        for (const q of d.loops[0]) expect(Math.abs(q.distanceTo(ctr) - c.r) / c.r).toBeLessThan(2e-3);
    });
});

// ─────────────────────────────────────────────────────────────────────
// Windows on a monogon cylinder wall
// ─────────────────────────────────────────────────────────────────────

const R = 5, H = 8;

/**
 * Draw a window with straight edges between on-wall corners. The jambs
 * are rulings; the sill and head are chords INSIDE the wall. Returns the
 * wall and the pane.
 */
function drawWindow(w: Wall, u0: number, u1: number, v0: number, v1: number): Face {
    const { mesh, host } = w;
    const corners = [surfaceAt(host, u0, v0), surfaceAt(host, u1, v0), surfaceAt(host, u1, v1), surfaceAt(host, u0, v1)];
    const before = new Set(mesh.faces.keys());
    const loopsBefore = host.innerLoops.length;
    const first = mesh.addVertex(corners[0]);
    let prev = first;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, corners[i]).vertex;
    mesh.makeFaceEdge(prev, first);
    const pane = [...mesh.faces.values()].find((f) => !before.has(f.id));
    if (!pane) throw new Error('drawWindow: no pane');
    if (host.innerLoops.length === loopsBefore) mesh.punchHole(host, pane.outerLoop!.twin!);
    expect(host.innerLoops.length).toBe(loopsBefore + 1);
    return pane;
}

function monogonWall(center = new Vector3(), axis = new Vector3(0, 0, 1)): Wall {
    const { mesh, wall } = buildMonogonSolid({ center, axis, radius: R, height: H });
    return { name: 'monogon', mesh, host: wall, offSurface: () => 0, scale: H };
}

describe('FaceDevelopment — windows', () => {
    it('a straight-edged window is a rectangle in the wall: R·Δθ × Δz', () => {
        const w = monogonWall(new Vector3(13.7, -4.2, 6.9), new Vector3(0.31, -0.52, 0.79));
        const [u0, u1, v0, v1] = [0.2, 0.3, 0.25, 0.75];
        drawWindow(w, u0, u1, v0, v1);
        const p = piece(w, w.host);
        expect(p.loops).toHaveLength(2);
        const hole = p.loops[1];
        const want = R * 2 * Math.PI * (u1 - u0) * H * (v1 - v0);
        // The sill and head are chords inside the wall; the pattern reads
        // them on the wall (where the band draws its rim), so the hole is
        // the developed rectangle.
        expect(Math.abs(ringArea(hole) - want) / want).toBeLessThan(1e-6);
    });

    it('a trimmed window (surface trims + host-patch pane) flattens both sides', () => {
        const w = monogonWall();
        const [u0, u1, v0, v1] = [0.55, 0.7, 0.2, 0.6];
        const pane = drawWindow(w, u0, u1, v0, v1);
        // What the Line tool does on a wall: re-tag the chords as trims,
        // then the pane as a host-patch.
        for (const e of w.mesh.getFaceEdges(pane)) retagEdgeAsSurfaceTrim(w.mesh, e, w.host);
        // The Line tool re-tags each chord as it is drawn, so face
        // detection classifies the closing loop with its trims in it —
        // `planar` (FaceSurface: a quad carrying a trim is never ruled).
        // This fixture re-tags after the pane exists, so say the same.
        pane.surface = { kind: 'planar' };
        tagWindowPanesAsHostPatch(w.mesh, w.host, [pane]);
        expect(pane.surface.kind).toBe('host-patch');
        const want = R * 2 * Math.PI * (u1 - u0) * H * (v1 - v0);
        const wallPiece = piece(w, w.host);
        expect(Math.abs(ringArea(wallPiece.loops[1]) - want) / want).toBeLessThan(1e-6);
        const panePiece = piece(w, pane);
        expect(Math.abs(pieceArea(panePiece) - want) / want).toBeLessThan(1e-6);
    });
});

// ─────────────────────────────────────────────────────────────────────
// Torsal faces: no closed form, developed by quadrature (4c-T forward)
// ─────────────────────────────────────────────────────────────────────

/** `S(u, v)` in the surface convention (rail B read at `1 − u`). */
function surface(face: Face): (u: number, v: number) => Vector3 {
    if (!hasRails(face.surface)) throw new Error('no rails');
    const { railA, railB } = face.surface;
    return (u, v) => {
        const [a] = sampleHalfEdgeAtParameters(railA, [u]);
        const [b] = sampleHalfEdgeAtParameters(railB, [1 - u]);
        return a.multiplyScalar(1 - v).addScaledVector(b, v);
    };
}

/**
 * Surface area of `S` over `[u0, u1] × [v0, v1]`, by composite Simpson on
 * `|S_u × S_v|` with central differences — the 3D surface itself, not
 * the development.
 */
function surfaceArea(S: (u: number, v: number) => Vector3, u0 = 0, u1 = 1, v0 = 0, v1 = 1, nu = 800, nv = 8): number {
    const h = 1e-6;
    const du = (u: number, v: number) => S(Math.min(1, u + h), v).sub(S(Math.max(0, u - h), v)).divideScalar(Math.min(1, u + h) - Math.max(0, u - h));
    const dv = (u: number) => S(u, 1).sub(S(u, 0));
    const f = (u: number, v: number) => du(u, v).cross(dv(u)).length();
    const w = (i: number, n: number) => (i === 0 || i === n ? 1 : i % 2 ? 4 : 2);
    let sum = 0;
    for (let i = 0; i <= nu; i++) {
        const u = u0 + ((u1 - u0) * i) / nu;
        for (let j = 0; j <= nv; j++) sum += w(i, nu) * w(j, nv) * f(u, v0 + ((v1 - v0) * j) / nv);
    }
    return (sum * (u1 - u0) * (v1 - v0)) / (9 * nu * nv);
}

/** 3D arc length of `t ↦ S(t, v)` by a dense polyline. */
function railArcLength(S: (u: number, v: number) => Vector3, v: number, n = 20000): number {
    let len = 0;
    let prev = S(0, v);
    for (let i = 1; i <= n; i++) { const p = S(i / n, v); len += p.distanceTo(prev); prev = p; }
    return len;
}

interface TorsalCase { name: string; build: () => { mesh: HalfEdgeMesh; face: Face } }

function obliqueMonogon(scale: number, shift: Vector3, center = new Vector3(), axis = new Vector3(0, 0, 1)) {
    return () => {
        const { mesh, wall } = buildMonogonSolid({ center, axis, radius: 5, height: 8, scale });
        shearTopRail(wall, center, shift);
        return { mesh, face: wall };
    };
}

function bezierPatch(family: RulingFamily) {
    return () => {
        const mesh = new HalfEdgeMesh();
        const curve: BezierCurve = {
            type: 'bezier-cubic',
            controls: [new Vector3(0, 0, 0), new Vector3(1, 2, 0), new Vector3(2, 2, 0), new Vector3(3, 0, 0)],
        };
        const v0 = mesh.addVertex(curve.controls[0].clone());
        const v3 = mesh.addVertex(curve.controls[3].clone());
        const rail = mesh.makeBezierEdge(v0, v3, curve);
        const face = mesh.makeDevelopableBezierFaceFromRail(rail, family);
        if (!face) throw new Error('no patch');
        return { mesh, face };
    };
}

const TORSAL: TorsalCase[] = [
    { name: 'oblique cylinder', build: obliqueMonogon(1, new Vector3(2, 0.7, 0)) },
    { name: 'oblique cone', build: obliqueMonogon(0.6, new Vector3(1.5, 0.5, 0)) },
    {
        name: 'oblique cylinder, rotated + off-origin',
        build: () => {
            const axis = new Vector3(0.31, -0.52, 0.79).normalize();
            const e1 = new Vector3(1, 0, 0).addScaledVector(axis, -axis.x).normalize();
            return obliqueMonogon(1, e1.multiplyScalar(2), new Vector3(13.7, -4.2, 6.9), axis)();
        },
    },
    { name: 'cylinder over a Bézier (developable-bezier)', build: bezierPatch({ kind: 'cylindrical', offset: new Vector3(0.4, 0.3, 1) }) },
    { name: 'cone over a Bézier (developable-bezier)', build: bezierPatch({ kind: 'conic', apex: new Vector3(1.5, 0, 5), scale: 0.4 }) },
];

describe.each(TORSAL.map((c) => [c.name, c] as const))('FaceDevelopment — torsal: %s', (_name, c) => {
    it('develops exactly: true area, rail lengths and ruling lengths', () => {
        const { mesh, face } = c.build();
        const p = flatPieceOfFace(mesh, face);
        if (typeof p === 'string') throw new Error(`no pattern: ${p}`);
        expect(p.kind).toBe('unrolled');
        expect(p.exact).toBe(true);
        const S = surface(face);
        const area = surfaceArea(S);
        // Boundary polylines hold a 1 mm chord budget; the development
        // itself is exact to the quadrature tolerance.
        expect(Math.abs(pieceArea(p) - area) / area).toBeLessThan(2e-4);
        for (const [v, got] of [[0, p.railALength!], [1, p.railBLength!]] as const) {
            const want = railArcLength(S, v);
            expect(Math.abs(got - want) / want).toBeLessThan(1e-6);
        }
        // The guide rulings are drawn at u = i/8, and a ruling develops to
        // a segment of its own 3D length.
        p.rulings.forEach(([a, b], i) => {
            const u = i / (p.rulings.length - 1);
            const want = S(u, 1).distanceTo(S(u, 0));
            expect(Math.abs(a.distanceTo(b) - want) / want).toBeLessThan(1e-6);
        });
    });
});

describe('FaceDevelopment — torsal windows', () => {
    it('a trimmed window on an oblique cylinder is a hole of the true area, and its pane flattens too', () => {
        const { mesh, face } = obliqueMonogon(1, new Vector3(2, 0.7, 0))();
        const w: Wall = { name: 'oblique', mesh, host: face, offSurface: () => 0, scale: 8 };
        const [u0, u1, v0, v1] = [0.3, 0.45, 0.25, 0.7];
        const pane = drawWindow(w, u0, u1, v0, v1);
        for (const e of mesh.getFaceEdges(pane)) retagEdgeAsSurfaceTrim(mesh, e, face);
        pane.surface = { kind: 'planar' };
        tagWindowPanesAsHostPatch(mesh, face, [pane]);
        const want = surfaceArea(surface(face), u0, u1, v0, v1, 200, 8);
        const p = flatPieceOfFace(mesh, face);
        if (typeof p === 'string') throw new Error(p);
        expect(p.loops).toHaveLength(2);
        expect(Math.abs(ringArea(p.loops[1]) - want) / want).toBeLessThan(1e-4);
        // Re-read: the fixture set `planar` above, the tagger re-tags it.
        expect((pane.surface as Face['surface']).kind).toBe('host-patch');
        const q = flatPieceOfFace(mesh, pane);
        if (typeof q === 'string') throw new Error(q);
        expect(Math.abs(pieceArea(q) - want) / want).toBeLessThan(1e-4);
    });
});

// ─────────────────────────────────────────────────────────────────────
// Nets
// ─────────────────────────────────────────────────────────────────────

describe('FaceDevelopment — nets', () => {
    it("a digon cylinder's two bands hinge on a shared seam into one strip 2πR wide", () => {
        const w = digonBand(R, H);
        const bands = [...w.mesh.faces.values()].filter((f) => hasRails(f.surface) && f.surface.kind === 'ruled'
            && w.mesh.getFaceEdges(f).some((e) => e.curve.type === 'arc'));
        expect(bands).toHaveLength(2);
        const net = unwrapNet(w.mesh, bands);
        expect(net.islands).toHaveLength(1);
        expect(net.islands[0].folds).toHaveLength(1);
        const pts = net.islands[0].pieces.flatMap((p) => p.loops[0]);
        const xs = pts.map((q) => q.x), ys = pts.map((q) => q.y);
        const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
        expect(span).toBeCloseTo(2 * Math.PI * R, 9);
        const total = net.islands[0].pieces.reduce((s, p) => s + pieceArea(p), 0);
        expect(total).toBeCloseTo(2 * Math.PI * R * H, 6);
    });
});
