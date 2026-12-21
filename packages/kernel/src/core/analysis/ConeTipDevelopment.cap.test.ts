/**
 * Cone pieces round the apex (#437), loaded from a document as a caller
 * writes one:
 *
 * - a cap: an outline of `trim-rim` edges once round the axis, and the
 *   seam, a straight line from the outline up to the apex with the face on
 *   both sides (the part is closed; the pattern is cut along the seam). Its
 *   page was right only when the seam lay on the rim's own start (`u = 0`):
 *   elsewhere the outline jumped a whole turn on the page where it crossed
 *   the rim's start, and the seam was read as a fold inside the piece.
 * - wedges that meet only at the apex: an outline that reaches the apex
 *   twice. Before, `developConeTip` read only one wedge (one side out of the
 *   apex, the rim, one side back) and the piece had no flat pattern.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector2, Vector3 } from '../math/linear';
import { newEntityId } from '../half-edge/EntityId';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import type { ArcCurve, EdgeCurve } from '../half-edge/EdgeCurve';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { writeRingFromThreading } from '../half-edge/VertexRing';
import { loadMesh } from '../half-edge/MeshDocument';
import { validateMesh } from '../half-edge/MeshValidator';
import { cloneRailPair, railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import type { RailSegment, RailTrimRim } from '../math/RailPairEval';
import { flatPieceOfFace, patternDeviation } from './FlatPattern';
import { unfoldFaces } from './Unfolding';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** The cone: rim radius 2 at z = 0, apex at z = 1; slant √5. */
const RIM_R = 2, APEX = new Vector3(0, 0, 1), SLANT = Math.sqrt(5);
const SIN_HALF = RIM_R / SLANT;

const rimArc = (sweep: number): ArcCurve => ({
    type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: RIM_R,
    startAngle: 0, sweepAngle: sweep, refAxis: new Vector3(1, 0, 0),
});
const apexPoint = (): RailSegment => ({ type: 'segment', a: APEX.clone(), b: APEX.clone() });

function half(mesh: HalfEdgeMesh, to: Vertex, curve: EdgeCurve): HalfEdge {
    const h: HalfEdge = { id: newEntityId(), vertex: to, twin: null, next: null, prev: null, rotationNext: null, radialNext: null, face: null, curve };
    mesh.halfEdges.set(h.id, h);
    return h;
}

function thread(loop: HalfEdge[]): void {
    loop.forEach((x, i) => { x.next = loop[(i + 1) % loop.length]; x.prev = loop[(i + loop.length - 1) % loop.length]; });
}

/**
 * A face on `rails` whose loop runs through `steps`: each `[from, to,
 * curve]`, in order. The other side of each edge is left open (its
 * half-edges in one loop per run between apex visits, reversed). The
 * document round-trips through `loadMesh`.
 */
function pieceOf(rails: RailPairValue, build: (mesh: HalfEdgeMesh) => { loop: HalfEdge[]; outside: HalfEdge[][] }) {
    const mesh = new HalfEdgeMesh();
    const { loop, outside } = build(mesh);
    thread(loop);
    for (const o of outside) thread(o);
    for (const v of mesh.vertices.values()) v.halfEdge = loop.find((h) => h.twin!.vertex === v)!;
    const face = {
        id: newEntityId(), outerLoop: loop[0], innerLoops: [],
        surface: { kind: 'trimmed-rail', rails: cloneRailPair(rails), sourceKind: 'ruled' },
    } as unknown as Face;
    for (const x of loop) x.face = face;
    mesh.faces.set(face.id, face);
    writeRingFromThreading([...loop, ...outside.flat()]);
    const loaded = loadMesh(JSON.parse(JSON.stringify(mesh.toJSON())));
    if (!loaded.ok) throw new Error(loaded.error.message);
    return { mesh: loaded.mesh, face: [...loaded.mesh.faces.values()][0] };
}

const trim = (rails: RailPairValue, a: [number, number], b: [number, number]): RailTrimRim => ({
    type: 'trim-rim', host: cloneRailPair(rails), uvCurve: { type: 'uv-line', start: a, end: b }, offset: 0,
});

/** A pair of half-edges `p → q`; the first is the face's. */
function edge(mesh: HalfEdgeMesh, p: Vertex, q: Vertex, c: EdgeCurve): [HalfEdge, HalfEdge] {
    const h = half(mesh, q, c), t = half(mesh, p, c);
    h.twin = t; t.twin = h;
    return [h, t];
}

/** The outline's `v` at `u`. */
const capV = (u: number) => 0.3 + 0.1 * Math.sin(2 * Math.PI * u);

/**
 * A cap of a whole cone: `n` outline corners at `u = i/n`, the seam from
 * corner `seam` up to the apex and back.
 */
function cap(n: number, seam: number) {
    const rails: RailPairValue = { railA: rimArc(2 * Math.PI), railB: apexPoint() };
    const corners: [number, number][] = [];
    for (let i = 0; i <= n; i++) corners.push([i / n, capV(i / n)]);
    return {
        corners,
        ...pieceOf(rails, (mesh) => {
            const vs = corners.slice(0, n).map(([u, v]) => mesh.addVertex(railPairPoint(rails, u, v)));
            const apex = mesh.addVertex(APEX.clone());
            const rim = corners.slice(0, n).map((_, i) => edge(mesh, vs[i], vs[(i + 1) % n], trim(rails, corners[i], corners[i + 1])));
            const walk = [...rim.slice(seam), ...rim.slice(0, seam)];
            const [up, down] = edge(mesh, vs[seam], apex, { type: 'line' });
            return { loop: [...walk.map(([h]) => h), up, down], outside: [walk.map(([, t]) => t).reverse()] };
        }),
    };
}

/** `½∮ρ² dθ` along straight `(u, v)` segments, `ρ = (1 − v)·slant`, `θ = u·sweep·sin(half-angle)`. */
function developedArea(sweep: number, uv: [number, number][]): number {
    let sum = 0;
    for (let i = 0; i + 1 < uv.length; i++) {
        const [ua, va] = uv[i], [ub, vb] = uv[i + 1];
        const a = 1 - va, b = 1 - vb;
        sum += (ub - ua) * (a * a + a * b + b * b) / 3;
    }
    return 0.5 * SLANT * SLANT * sweep * SIN_HALF * Math.abs(sum);
}

function loopArea(loop: readonly Vector2[]): number {
    let s = 0;
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
}

const perimeter = (loop: readonly Vector2[]) => loop.reduce((acc, p, i) => acc + p.distanceTo(loop[(i + 1) % loop.length]), 0);

/** The smaller angle at the origin from `a` to `b`, counter-clockwise, in `[0, 2π)`. */
function ccw(a: Vector2, b: Vector2): number {
    const t = Math.atan2(a.x * b.y - a.y * b.x, a.x * b.x + a.y * b.y);
    return t < 0 ? t + 2 * Math.PI : t;
}

describe('ConeTipDevelopment: a cap round the apex, cut along its seam', () => {
    for (const seam of [0, 3, 7]) {
        it(`lays flat exactly with the seam as the cut: seam at corner ${seam} of 12`, () => {
            const n = 12;
            const { mesh, face, corners } = cap(n, seam);
            if (seam === 0) expect(validateMesh(mesh).map(String)).toEqual([]);
            const piece = flatPieceOfFace(mesh, face);
            if (typeof piece === 'string') throw new Error(`no flat pattern: ${piece}`);
            expect(piece.kind).toBe('unrolled');
            expect(piece.exact).toBe(true);
            const loop = piece.loops[0];
            expect(Math.abs(loopArea(loop) - developedArea(2 * Math.PI, corners))).toBeLessThan(patternDeviation(mesh) * perimeter(loop));

            // The seam is cut: its two halves leave the apex a sector of
            // 2π·sin(half-angle) apart, each as long as the seam.
            const pattern = unfoldFaces(mesh, undefined, { exactOnly: true, curves: false });
            expect(pattern.refused).toEqual([]);
            const edges = pattern.islands.flatMap((i) => i.pieces).flatMap((p) => p.edges);
            const lines = edges.filter((e) => e.path.length === 2);
            expect(lines.length).toBe(2);
            expect(lines.every((e) => e.role === 'cut' && e.mateFaceIds.length === 1 && e.mateFaceIds[0] === face.id)).toBe(true);
            const feet = lines.map((e) => {
                const [a, b] = e.path.map(([x, y]) => new Vector2(x, y));
                return a.length() < 1e-12 ? b : a;
            });
            const seamLength = (1 - capV(seam / n)) * SLANT;
            for (const f of feet) expect(f.length()).toBeCloseTo(seamLength, 9);
            const sector = 2 * Math.PI * SIN_HALF;
            const opening = Math.max(ccw(feet[0], feet[1]), ccw(feet[1], feet[0]));
            expect(opening).toBeCloseTo(sector, 8);
            // The seam's foot lands in two places, so it anchors nothing.
            expect(piece.anchors.size).toBe(n);
        });
    }
});

describe('ConeTipDevelopment: wedges that meet only at the apex', () => {
    for (const [name, sweep] of [['part of a turn', 4], ['a whole turn', 2 * Math.PI]] as const) {
        it(`lays flat exactly, both wedges: ${name}`, () => {
            const rails: RailPairValue = { railA: rimArc(sweep), railB: apexPoint() };
            const wedges: [number, number][][] = [];
            for (const [u0, u1] of [[0.1, 0.4], [0.6, 0.9]]) {
                const cs: [number, number][] = [];
                for (let i = 0; i <= 5; i++) cs.push([u0 + ((u1 - u0) * i) / 5, 0.3 + 0.05 * Math.sin(i)]);
                wedges.push(cs);
            }
            const { mesh, face } = pieceOf(rails, (m) => {
                const apex = m.addVertex(APEX.clone());
                const loop: HalfEdge[] = [], outside: HalfEdge[][] = [];
                for (const cs of wedges) {
                    const vs = cs.map(([u, v]) => m.addVertex(railPairPoint(rails, u, v)));
                    const es = [edge(m, apex, vs[0], { type: 'line' })];
                    for (let i = 0; i + 1 < vs.length; i++) es.push(edge(m, vs[i], vs[i + 1], trim(rails, cs[i], cs[i + 1])));
                    es.push(edge(m, vs[vs.length - 1], apex, { type: 'line' }));
                    loop.push(...es.map(([h]) => h));
                    outside.push(es.map(([, t]) => t).reverse());
                }
                return { loop, outside };
            });
            expect(validateMesh(mesh).map(String)).toEqual([]);
            const piece = flatPieceOfFace(mesh, face);
            if (typeof piece === 'string') throw new Error(`no flat pattern: ${piece}`);
            expect(piece.exact).toBe(true);
            // The apex anchors at the origin, once; every corner a slant share from it.
            const tip = [...piece.anchors.values()].filter((p) => p.length() < 1e-12);
            expect(tip.length).toBe(1);
            const want = wedges.flat().map(([, v]) => (1 - v) * SLANT).sort((a, b) => a - b);
            const got = [...piece.anchors.values()].filter((p) => p.length() >= 1e-12).map((p) => p.length()).sort((a, b) => a - b);
            expect(got.length).toBe(want.length);
            got.forEach((r, i) => expect(r).toBeCloseTo(want[i], 9));
            // Each wedge's area, and the gap between them at the apex kept.
            const loop = piece.loops[0];
            const area = wedges.reduce((acc, cs) => acc + developedArea(sweep, cs), 0);
            expect(Math.abs(loopArea(loop) - area)).toBeLessThan(patternDeviation(mesh) * perimeter(loop));
            // The corners as placed by the cone's isometry, up to a rigid
            // motion of the page: the same distances between every two,
            // across the gap between the wedges too.
            const ends = wedges.flat().map(([u, v]) => {
                const rho = (1 - v) * SLANT, t = u * sweep * SIN_HALF;
                return new Vector2(rho * Math.cos(t), rho * Math.sin(t));
            });
            const pairs = (ps: Vector2[]) => ps.flatMap((p, i) => ps.slice(i + 1).map((q) => p.distanceTo(q))).sort((x, y) => x - y);
            const placed = pairs([...piece.anchors.values()].filter((p) => p.length() >= 1e-12));
            pairs(ends).forEach((d, i) => expect(placed[i]).toBeCloseTo(d, 8));
        });
    }
});
