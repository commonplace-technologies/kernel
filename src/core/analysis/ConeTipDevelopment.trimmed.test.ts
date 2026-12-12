/**
 * A piece of a right circular cone cut to an outline that reaches the
 * apex (issue 264): a `trimmed-rail` face whose one rail is the apex
 * point, its rim an outline of `trim-rim` edges on its own cone, loaded
 * from a document as a caller writes one. Before, `developConeTip` read
 * the rim as runs of the rail only, found the outline's corners off it,
 * and the piece had no flat pattern (`'failed'`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { setEdgeCurve } from '../half-edge/RadialRingCore';
import { loadMesh } from '../half-edge/MeshDocument';
import { validateMesh } from '../half-edge/MeshValidator';
import { cloneRailPair, railPairPoint, type RailPairValue } from '../math/RailPairSurface';
import type { RailSegment, RailTrimRim } from '../math/RailPairEval';
import type { ArcCurve } from '../half-edge/EdgeCurve';
import { flatPieceOfFace, patternDeviation } from './FlatPattern';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

/** The cone: rim radius 2 at z = 0, apex at z = 1; slant √5. */
const RIM_R = 2, APEX = new Vector3(0, 0, 1), SLANT = Math.sqrt(5);
const SIN_HALF = RIM_R / SLANT;

const rimArc = (sweep: number): ArcCurve => ({
    type: 'arc', center: new Vector3(0, 0, 0), normal: new Vector3(0, 0, 1), radius: RIM_R,
    startAngle: 0, sweepAngle: sweep, refAxis: new Vector3(1, 0, 0),
});
const apexPoint = (): RailSegment => ({ type: 'segment', a: APEX.clone(), b: APEX.clone() });

/**
 * The piece as a loaded document: the apex, then the outline's corners
 * at `(u, v)`, joined by `trim-rim` lines in `(u, v)`; the first and last
 * corners join the apex along rulings. `apexIsB` puts the apex on rail B
 * (`v` = 1 at the apex) or rail A (`v` = 0 there; the outline's `v` is
 * mirrored to keep the same piece, and walked the other way).
 */
function conePiece(sweep: number, uv: [number, number][], apexIsB = true, hostOf?: (r: RailPairValue) => RailPairValue) {
    const rails: RailPairValue = apexIsB
        ? { railA: rimArc(sweep), railB: apexPoint() }
        : { railA: apexPoint(), railB: rimArc(sweep) };
    // Mirrored in `v`, so walked the other way to keep the loop
    // counter-clockwise in `(u, v)`.
    const corners: [number, number][] = apexIsB ? uv : uv.map(([u, v]): [number, number] => [u, 1 - v]).reverse();
    const mesh = new HalfEdgeMesh();
    const at = [APEX.clone(), ...corners.map(([u, v]) => railPairPoint(rails, u, v))];
    // Drawn flat first (a face needs a flat loop to be made), then placed.
    const vs = at.map((_, i) => mesh.addVertex(new Vector3(Math.cos((6 * i) / at.length), Math.sin((6 * i) / at.length), 0)));
    for (let i = 0; i < vs.length; i++) mesh.makeFaceEdge(vs[i], vs[(i + 1) % vs.length]);
    const face = [...mesh.faces.values()][0];
    vs.forEach((x, i) => x.position.copy(at[i]));
    face.surface = { kind: 'trimmed-rail', rails: cloneRailPair(rails), sourceKind: 'ruled' };
    const host = hostOf ? hostOf(rails) : rails;
    for (let i = 1; i + 1 < vs.length; i++) {
        const h = [...mesh.halfEdges.values()].find((x) => x.twin?.vertex === vs[i] && x.vertex === vs[i + 1])!;
        const rim: RailTrimRim = {
            type: 'trim-rim', host: cloneRailPair(host),
            uvCurve: { type: 'uv-line', start: corners[i - 1], end: corners[i] }, offset: 0,
        };
        setEdgeCurve(h, rim);
    }
    const loaded = loadMesh(JSON.parse(JSON.stringify(mesh.toJSON())));
    if (!loaded.ok) throw new Error(loaded.error.message);
    return { mesh: loaded.mesh, face: [...loaded.mesh.faces.values()][0] };
}

/** A wavy outline from `u0` to `u1`, `n` segments. */
function outline(u0: number, u1: number, n: number): [number, number][] {
    const out: [number, number][] = [];
    for (let i = 0; i <= n; i++) {
        const t = i / n;
        out.push([u0 + (u1 - u0) * t, 0.3 + 0.1 * Math.sin(7 * t)]);
    }
    return out;
}

/**
 * The piece's developed area in closed form: `½∫ρ² dθ` with
 * `ρ = (1 − v)·slant`, `θ = u·sweep·sin(half-angle)`, `v` linear in `u`
 * on each outline segment.
 */
function developedArea(sweep: number, uv: [number, number][]): number {
    let sum = 0;
    for (let i = 0; i + 1 < uv.length; i++) {
        const [ua, va] = uv[i], [ub, vb] = uv[i + 1];
        const a = 1 - va, b = 1 - vb;
        sum += (ub - ua) * (a * a + a * b + b * b) / 3;
    }
    return 0.5 * SLANT * SLANT * sweep * SIN_HALF * Math.abs(sum);
}

function loopArea(loop: readonly { x: number; y: number }[]): number {
    let s = 0;
    for (let i = 0; i < loop.length; i++) {
        const p = loop[i], q = loop[(i + 1) % loop.length];
        s += p.x * q.y - q.x * p.y;
    }
    return Math.abs(s) / 2;
}

describe('ConeTipDevelopment: a cone piece cut to an outline', () => {
    for (const [name, sweep, u0, u1, apexIsB] of [
        ['part of a turn, apex on rail B', 4, 0.1, 0.8, true],
        ['part of a turn, apex on rail A', 4, 0.1, 0.8, false],
        ['a whole turn slit along one ruling', 2 * Math.PI, 0, 1, true],
    ] as const) {
        it(`lays flat exactly: ${name}`, () => {
            const uv = outline(u0, u1, 50);
            const { mesh, face } = conePiece(sweep, uv, apexIsB);
            expect(validateMesh(mesh).map(String)).toEqual([]);
            const piece = flatPieceOfFace(mesh, face);
            if (typeof piece === 'string') throw new Error(`no flat pattern: ${piece}`);
            expect(piece.kind).toBe('unrolled');
            expect(piece.exact).toBe(true);
            // Every corner a slant share from the apex, at its ruling's angle.
            const anchors = [...piece.anchors.values()];
            const tip = anchors.find((p) => p.length() < 1e-12);
            expect(tip).toBeDefined();
            const want = uv.map(([u, v]) => ({ rho: (1 - v) * SLANT, theta: u * sweep * SIN_HALF }));
            const got = anchors.filter((p) => p !== tip).map((p) => p.length()).sort((a, b) => a - b);
            const rhos = want.map((w) => w.rho).sort((a, b) => a - b);
            got.forEach((r, i) => expect(r).toBeCloseTo(rhos[i], 9));
            // The outline's area on the page: its chords are inscribed, each
            // within the chord budget of the curve it stands for.
            const area = developedArea(sweep, uv);
            const loop = piece.loops[0];
            const perimeter = loop.reduce((acc, p, i) => acc + p.distanceTo(loop[(i + 1) % loop.length]), 0);
            expect(Math.abs(loopArea(loop) - area)).toBeLessThan(patternDeviation(mesh) * perimeter);
        });
    }

    it('turns the outline by the developed angle between its two rulings', () => {
        const uv = outline(0.1, 0.8, 20);
        const { mesh, face } = conePiece(4, uv);
        const piece = flatPieceOfFace(mesh, face);
        if (typeof piece === 'string') throw new Error(piece);
        const loop = piece.loops[0];
        const first = loop[0], last = loop[loop.length - 2];
        const angle = Math.acos(first.dot(last) / (first.length() * last.length()));
        // θ is integrated (Gauss–Legendre over a rim derivative taken by
        // central differences): close to 1e-9, not to round-off.
        expect(angle).toBeCloseTo((0.8 - 0.1) * 4 * SIN_HALF, 8);
    });

    it('still refuses trims drawn on another cone', () => {
        const uv = outline(0.1, 0.8, 10);
        const other = (r: RailPairValue): RailPairValue => ({ ...cloneRailPair(r), railA: rimArc(4.5) });
        const { mesh, face } = conePiece(4, uv, true, other);
        expect(flatPieceOfFace(mesh, face)).toBe('failed');
    });
});
