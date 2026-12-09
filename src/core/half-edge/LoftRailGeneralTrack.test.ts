/**
 * ADR-027 L4 — a rail loft whose rails do not share a denominator (an arc
 * beside a cubic Bézier rail, two arcs turning by different angles) is
 * exact: each wall edge away from the rails a rational Bézier of general
 * degree (`LoftRailGeneralTrack.ts`), each wall beside an arc rail a
 * `trimmed-rail` on the arc and that track, no station added.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import Module from 'manifold-3d';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { meshFromJSON, meshToJSON } from './HalfEdgeMeshIO';
import { normalizeArcBasis, type ArcCurve, type BezierCurve, type BezierGeneralEdgeCurve, type RationalBezierCubic } from './EdgeCurve';
import { loftAlongRails, type LoftRailInput } from './LoftRails';
import { trackCurvePoint, type TrackCurve } from './LoftRailMath';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { pointOnBezier } from '../math/BezierMath';
import { railPairPoint, railPoint } from '../math/RailPairEval';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let wasm: any;
beforeAll(async () => {
    const mod = await Module();
    mod.setup();
    wasm = mod;
    await loadDevelopedArcEvaluator();
});

const SQUARE = [[0, 0], [2, 0], [2, 2], [0, 2]].map(([x, y]) => new Vector3(x, y, 0));
const TARGET = SQUARE.map((p) => p.clone().multiplyScalar(0.5).setZ(3));

/** The half circle from corner 0 up to its target corner, bulging toward −x. */
const HALF_CIRCLE: ArcCurve = normalizeArcBasis({
    type: 'arc', center: new Vector3(0, 0, 1.5), normal: new Vector3(0, 1, 0), radius: 1.5,
    startAngle: 0, sweepAngle: Math.PI, refAxis: new Vector3(0, 0, -1),
});

/** A cubic from corner 2 to its target corner, bowing out. */
const BOW: BezierCurve = { type: 'bezier-cubic', controls: [SQUARE[2].clone(), new Vector3(2.6, 2.6, 1), new Vector3(1.8, 1.8, 2.4), TARGET[2].clone()] };

/**
 * An arc from `a` to `b` turning by `sweep`, in the plane through both
 * that holds the horizontal `side`.
 */
function arcThrough(a: Vector3, b: Vector3, side: Vector3, sweep: number): ArcCurve {
    const d = b.clone().sub(a);
    const n = d.clone().cross(side).normalize();
    const half = d.length() / 2;
    const radius = half / Math.sin(sweep / 2);
    const toCenter = n.clone().cross(d).normalize().multiplyScalar(radius * Math.cos(sweep / 2));
    for (const s of [1, -1]) {
        const center = a.clone().add(b).multiplyScalar(0.5).addScaledVector(toCenter, s);
        for (const sign of [1, -1]) {
            const arc = normalizeArcBasis({ type: 'arc', center, normal: n.clone(), radius, startAngle: 0, sweepAngle: sign * sweep, refAxis: a.clone().sub(center).normalize() });
            const end = center.clone().addScaledVector(arc.refAxis, radius * Math.cos(arc.startAngle + arc.sweepAngle))
                .addScaledVector(n.clone().cross(arc.refAxis), radius * Math.sin(arc.startAngle + arc.sweepAngle));
            if (end.distanceTo(b) < 1e-9) return arc;
        }
    }
    throw new Error('arcThrough: no arc');
}

function build(rails: LoftRailInput[]) {
    const mesh = new HalfEdgeMesh();
    const v0 = mesh.addVertex(SQUARE[0]);
    let prev = v0;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, SQUARE[i]).vertex;
    const face = mesh.makeFaceEdge(prev, v0).face!;
    const cmds = new MeshHistory();
    let result: ReturnType<typeof loftAlongRails> | null = null;
    expect(cmds.execute(new SnapshotCommand(mesh, () => { result = loftAlongRails(mesh, face, [TARGET], rails); }, 'Loft'))).toBe(true);
    const rec = [...mesh.records.loftRails.values()][0];
    const edge = (k: number, c: number) => mesh.findHalfEdge(mesh.vertices.get(rec.rings[k][c])!, mesh.vertices.get(rec.rings[k + 1][c])!)!;
    return { mesh, cmds, result: result!, rec, edge };
}

/** Closed, valid, a closed soup manifold-3d takes; its volume. */
function solidVolume(mesh: HalfEdgeMesh): number {
    expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
    const { Manifold, Mesh } = wasm;
    return Math.abs(new Manifold(new Mesh(halfEdgeToMeshGL(mesh, 1))).volume());
}

/** The point of a track edge at its parameter `t`, walked from `from`. */
function trackAt(c: TrackCurve, from: Vector3, t: number): Vector3 {
    const fwd = trackCurvePoint(c, 0).distanceTo(from) <= trackCurvePoint(c, 1).distanceTo(from);
    return trackCurvePoint(c, fwd ? t : 1 - t);
}

const arcRail = (curve: ArcCurve): LoftRailInput => ({ corner: 0, pieces: [{ a: SQUARE[0], b: TARGET[0], curve }] });
const bowRail: LoftRailInput = { corner: 2, pieces: [{ a: SQUARE[2], b: TARGET[2], curve: BOW }] };

describe('ADR-027 L4 — rails that do not share a denominator', () => {
    it('an arc rail beside a cubic rail: no station added, every corner\'s point an affine mix of the rails at one parameter', () => {
        const { mesh, result, rec, edge } = build([arcRail(HALF_CIRCLE), bowRail]);
        expect(result.faceted).toBe(0);
        // The half circle in two quarter pieces; the cubic cut at the same fractions.
        expect(rec.rings.length).toBe(3);
        for (let k = 0; k < 2; k++) {
            expect(edge(k, 0).curve.type).toBe('arc');
            expect(edge(k, 2).curve.type).toBe('bezier-cubic');
            for (const i of [1, 3]) expect(edge(k, i).curve.type).toBe('rational-bezier-general');
            // Corner 1 takes half of each rail's move (the perimeter is
            // split evenly): at the cubic's parameter t, corner 1 minus half
            // the cubic, minus the linear part, is half a point of the arc.
            const ring = (j: number) => rec.rings[j].map((id) => mesh.vertices.get(id)!.position.clone());
            const r0 = ring(k), r1 = ring(k + 1);
            const lin = (i: number, t: number) => r0[i].clone().lerp(r1[i], t)
                .addScaledVector(r0[0].clone().lerp(r1[0], t), -0.5).addScaledVector(r0[2].clone().lerp(r1[2], t), -0.5);
            const bow = edge(k, 2).curve as BezierCurve;
            for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
                const p1 = trackAt(edge(k, 1).curve as TrackCurve, r0[1], t);
                const onArc = p1.sub(lin(1, t)).addScaledVector(pointOnBezierFrom(bow, r0[2], t), -0.5).multiplyScalar(2);
                const d = onArc.clone().sub(HALF_CIRCLE.center);
                const h = d.dot(HALF_CIRCLE.normal);
                expect(Math.hypot(h, d.addScaledVector(HALF_CIRCLE.normal, -h).length() - HALF_CIRCLE.radius)).toBeLessThan(1e-9);
            }
        }
        // The walls beside the arc are by value; the others ruled on their own edges.
        const walls = new Set<Face>();
        for (let k = 0; k < 2; k++) for (const i of [0, 1, 2, 3]) walls.add(edge(k, i).face!).add(edge(k, i).twin!.face!);
        const kinds = [...walls].map((f) => f.surface.kind).sort();
        expect(kinds.filter((x) => x === 'trimmed-rail')).toHaveLength(4);
        expect(kinds.filter((x) => x === 'ruled')).toHaveLength(4);
        expect(solidVolume(mesh)).toBeGreaterThan(5);
    });

    it('two arc rails turning by different angles: exact, the walls by value on their surfaces', () => {
        const other = arcThrough(SQUARE[2], TARGET[2], new Vector3(1, -1, 0), (2 * Math.PI) / 3);
        const { mesh, result, rec, edge } = build([arcRail(HALF_CIRCLE), { corner: 2, pieces: [{ a: SQUARE[2], b: TARGET[2], curve: other }] }]);
        expect(result.faceted).toBe(0);
        for (let k = 0; k + 1 < rec.rings.length; k++) {
            for (const i of [1, 3]) expect(edge(k, i).curve.type).toBe('rational-bezier-general');
        }
        // Every wall's long edges lie on its surface (the validator samples
        // them too; this reads the surface by value).
        for (const f of mesh.faces.values()) {
            if (f.surface.kind !== 'trimmed-rail') continue;
            const s = f.surface.rails;
            for (const u of [0, 0.25, 0.5, 0.75, 1]) {
                for (const v of [0, 1]) {
                    const p = railPairPoint(s, u, v);
                    const near = Math.min(...mesh.getFaceHalfEdges(f, 'outer').map((h) => {
                        let best = Infinity;
                        for (let q = 0; q <= 400; q++) best = Math.min(best, sampleEdge(h.curve as TrackCurve, h.twin!.vertex.position, h.vertex.position, q / 400).distanceTo(p));
                        return best;
                    }));
                    expect(near).toBeLessThan(5e-3);
                }
            }
        }
        expect(solidVolume(mesh)).toBeGreaterThan(5);
    });

    it('a rational cubic rail beside a quartic one (Béziers of any kind): exact, each corner the mix at one parameter', () => {
        const rat: RationalBezierCubic = {
            type: 'rational-bezier-cubic',
            controls: [SQUARE[0].clone(), new Vector3(-1, -0.5, 1), new Vector3(-0.5, 0.2, 2.5), TARGET[0].clone()],
            weights: [1, 2, 0.7, 1],
        };
        const quartic: BezierGeneralEdgeCurve = {
            type: 'bezier-general',
            controls: [SQUARE[2].clone(), new Vector3(2.5, 2.2, 0.8), new Vector3(2.8, 2.6, 1.5), new Vector3(1.6, 1.9, 2.4), TARGET[2].clone()],
        };
        const { mesh, result, rec, edge } = build([
            { corner: 0, pieces: [{ a: SQUARE[0], b: TARGET[0], curve: rat }] },
            { corner: 2, pieces: [{ a: SQUARE[2], b: TARGET[2], curve: quartic }] },
        ]);
        expect(result.faceted).toBe(0);
        expect(rec.rings.length).toBe(2);
        expect(edge(0, 0).curve.type).toBe('rational-bezier-cubic');
        expect(edge(0, 2).curve.type).toBe('bezier-general');
        expect(edge(0, 1).curve.type).toBe('rational-bezier-general');
        const lin = (i: number, t: number) => SQUARE[i].clone().lerp(TARGET[i], t)
            .addScaledVector(SQUARE[0].clone().lerp(TARGET[0], t), -0.5).addScaledVector(SQUARE[2].clone().lerp(TARGET[2], t), -0.5);
        for (const t of [0.1, 0.3, 0.5, 0.7, 0.9]) {
            const want = lin(1, t).addScaledVector(railPoint(rat, t), 0.5).addScaledVector(railPoint(quartic, t), 0.5);
            expect(trackAt(edge(0, 1).curve as TrackCurve, SQUARE[1], t).distanceTo(want)).toBeLessThan(1e-9);
        }
        expect(solidVolume(mesh)).toBeGreaterThan(5);
    });

    it('save and load byte for byte; a profile corner moved re-fits the walls (the record kept)', () => {
        const { mesh, cmds, rec, edge } = build([arcRail(HALF_CIRCLE), bowRail]);
        const json = JSON.stringify(meshToJSON(mesh));
        const back = new HalfEdgeMesh();
        meshFromJSON(back, JSON.parse(json));
        expect(JSON.stringify(meshToJSON(back))).toBe(json);
        const corner = mesh.vertices.get(rec.rings[0][1])!;
        expect(cmds.execute(new SnapshotCommand(mesh, () => { corner.position.x += 0.3; }, 'Move'))).toBe(true);
        expect(mesh.records.loftRails.size).toBe(1);
        expect(edge(0, 1).curve.type).toBe('rational-bezier-general');
        expect(validateMesh(mesh, undefined, { expectClosed: true })).toEqual([]);
        cmds.undo();
        expect(JSON.stringify(meshToJSON(mesh))).toBe(json);
    });
});

/** A cubic edge's point at its `t`, walked from `from`. */
function pointOnBezierFrom(c: BezierCurve, from: Vector3, t: number): Vector3 {
    return c.controls[0].distanceTo(from) <= c.controls[3].distanceTo(from) ? pointOnBezier(c, t) : pointOnBezier(c, 1 - t);
}

/** A wall edge's point: a line's lerp, else its curve. */
function sampleEdge(c: TrackCurve | { type: 'line' }, a: Vector3, b: Vector3, t: number): Vector3 {
    return c.type === 'line' ? a.clone().lerp(b, t) : trackCurvePoint(c, t);
}
