/**
 * ADR-108 K7, the leftovers of the general imprint: fewer refusals.
 *
 * - An open curve that stops inside a face lies there as a wire (ADR-109:
 *   detached, in no face loop) instead of being refused; runs of such
 *   curves that join the outline divide the face, and a ring of them clear
 *   of the outline is an island.
 * - A stretch that ends on the rim of a hole is a bridge (a wire), and two
 *   that cross a hole divide the face.
 * - A curve all the way round a closed band divides it into two bands.
 * - Two faces overlapping on one plane each take the other's outline, so
 *   the region they share is a face of its own in each (D3).
 *
 * Every test runs in three frames (axis-aligned; skew and off-origin;
 * building scale, tilted and off-origin), through a `SnapshotCommand` with
 * the W13 gate armed, and checks validator rules 20, 22 and 23, the
 * Euler–Poincaré count with the effective hole count (ADR-109), undo and
 * redo byte for byte, and a save / load round trip. Areas are closed forms
 * in the fixture's local units.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { faceRegionWires } from './FaceRegion';
import { isDetachedWire } from './VertexRing';
import { pointOnArc } from '../math/ArcMath';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
import type { ArcCurve } from './EdgeCurve';
import {
    IntersectAndImprintRejection, imprint, intersectAndImprint, type ImprintCurve,
} from './Imprint';

const T = 60_000;
beforeAll(async () => {
    await Promise.all([loadDevelopedArcEvaluator(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver()]);
}, T);

let refusals: MeshPostconditionRefusal[] = [];
beforeEach(() => {
    refusals = [];
    setMeshPostconditionGate(true);
    setMeshPostconditionRefusalHandler((r) => { refusals.push(r); });
});
afterEach(() => {
    setMeshPostconditionRefusalHandler(null);
    _resetMeshPostconditionGate();
});

// ─── Helpers ─────────────────────────────────────────────────────────

const OPTS = { checkCoplanarFold: true, checkLoopMembership: true, checkFaceLiveness: true } as const;
const v3 = (x: number, y: number, z: number) => new Vector3(x, y, z);
const bytes = (m: HalfEdgeMesh): string => JSON.stringify(m.toJSON());

function components(mesh: HalfEdgeMesh): number {
    const parent = new Map<string, string>();
    const find = (x: string): string => {
        while (parent.get(x) !== x) x = parent.get(x)!;
        return x;
    };
    for (const v of mesh.vertices.keys()) parent.set(v, v);
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin) continue;
        const a = find(h.vertex.id), b = find(h.twin.vertex.id);
        if (a !== b) parent.set(a, b);
    }
    return new Set([...parent.keys()].map(find)).size;
}

/** V, E, F, the stored inner loops H, and edge components C. */
function topo(mesh: HalfEdgeMesh) {
    let H = 0;
    for (const f of mesh.faces.values()) H += f.innerLoops.length;
    return { V: mesh.vertices.size, E: mesh.halfEdges.size / 2, F: mesh.faces.size, H, C: components(mesh) };
}

function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(
        q.dot(f.dir(v3(1, 0, 0))), q.dot(f.dir(v3(0, 1, 0))), q.dot(f.dir(v3(0, 0, 1))),
    ).divideScalar(f.k);
}

const plate = (mesh: HalfEdgeMesh, f: Frame, pts: Vector3[], holes: Vector3[][] = []): Face =>
    handFace(mesh, pts.map((p) => f.map(p)), () => ({ kind: 'planar' }), { holes: holes.map((h) => h.map((p) => f.map(p))) });

const SQUARE = (z = 0): Vector3[] => [v3(-3, -3, z), v3(3, -3, z), v3(3, 3, z), v3(-3, 3, z)];

const line = (f: Frame, a: Vector3, b: Vector3): ImprintCurve => ({ curve: { type: 'line' }, start: f.map(a), end: f.map(b) });

/** Shoelace area of a straight-edged flat face (local units), outer minus holes, on local x / y. */
function flatArea(mesh: HalfEdgeMesh, f: Frame, face: Face): number {
    const ring = (edges: HalfEdge[]): number => {
        const pts = edges.map((h) => toLocal(f, h.vertex.position));
        let a = 0;
        for (let i = 0; i < pts.length; i++) {
            const p = pts[i], q = pts[(i + 1) % pts.length];
            a += p.x * q.y - q.x * p.y;
        }
        return Math.abs(a / 2);
    };
    let total = ring(mesh.getFaceHalfEdges(face));
    for (let i = 0; i < face.innerLoops.length; i++) total -= ring(mesh.getFaceHalfEdges(face, i));
    return total;
}

/** V − E + F − H, with ADR-109's effective hole count. */
function chi(mesh: HalfEdgeMesh): number {
    const c = computeEulerPoincareCounts(mesh);
    return c.V - c.E + c.F - c.H;
}

/**
 * Run `act` as one command with the W13 gate armed; then check: no
 * refusal, the validator (rules 20, 22, 23; with `closed`, rule 14's
 * Euler–Poincaré count as a closed solid), the Euler characteristic with
 * the effective hole count (ADR-109) moved by `chiDelta`, undo and redo
 * byte for byte, and a save / load round trip.
 */
function asCommand<R>(mesh: HalfEdgeMesh, act: () => R, chiDelta: number, closed = false): R {
    const cm = new MeshHistory();
    const before = bytes(mesh);
    const chi0 = chi(mesh);
    const sign = closed ? '+1' : undefined;
    const opts = { ...OPTS, expectClosed: closed };
    let out: R | undefined;
    expect(cm.execute(new SnapshotCommand(mesh, () => { out = act(); }, 'Imprint'))).toBe(true);
    expect(refusals).toEqual([]);
    expect(validateMesh(mesh, sign, opts)).toEqual([]);
    expect(chi(mesh) - chi0).toBe(chiDelta);
    const after = bytes(mesh);
    cm.undo();
    expect(bytes(mesh)).toBe(before);
    cm.redo();
    expect(bytes(mesh)).toBe(after);
    const copy = new HalfEdgeMesh();
    copy.fromJSON(JSON.parse(after));
    expect(bytes(copy)).toBe(after);
    expect(validateMesh(copy, sign, opts)).toEqual([]);
    return out as R;
}

// ─── An open curve that stops inside a face ──────────────────────────

describe.each(FRAMES)('an open curve that stops inside a face lies there as a wire — $name', (f) => {
    it('from the outline into the face: a wire hanging off the outline, the face whole', () => {
        const mesh = new HalfEdgeMesh();
        const p = plate(mesh, f, SQUARE());
        const t0 = topo(mesh);
        const r = asCommand(mesh, () => imprint(mesh, [line(f, v3(-4, 0.5, 0), v3(0.7, 0.5, 0))], [p]), 0);
        expect(r.faces[0].skipped).toEqual([]);
        // The outline is split at (−3, 0.5); the wire runs from there to (0.7, 0.5).
        expect(topo(mesh)).toEqual({ ...t0, V: t0.V + 2, E: t0.E + 2 });
        const [w] = r.faces[0].wires;
        expect(isDetachedWire(w)).toBe(true);
        expect(faceRegionWires(mesh, p).has(w)).toBe(true);
        const ends = [w.twin!.vertex.position, w.vertex.position].map((q) => toLocal(f, q));
        expect(ends.map((q) => [q.x, q.y, q.z].map((x) => Math.round(x * 1e9) / 1e9 + 0))).toEqual([[-3, 0.5, 0], [0.7, 0.5, 0]]);
        expect(flatArea(mesh, f, p)).toBeCloseTo(36, 9);
        expect(computeEulerPoincareCounts(mesh).H).toBe(0);
    }, T);

    it('wholly inside the face: a loose wire lying in it, the face untouched', () => {
        const mesh = new HalfEdgeMesh();
        const p = plate(mesh, f, SQUARE());
        const loop = JSON.stringify(mesh.getFaceHalfEdges(p).map((h) => h.id));
        const t0 = topo(mesh);
        const r = asCommand(mesh, () => imprint(mesh, [line(f, v3(-1, -1, 0), v3(2, 1, 0))], [p]), 1);
        expect(r.faces[0].skipped).toEqual([]);
        expect(topo(mesh)).toEqual({ ...t0, V: t0.V + 2, E: t0.E + 1, C: t0.C + 1 });
        expect(JSON.stringify(mesh.getFaceHalfEdges(p).map((h) => h.id))).toBe(loop);
        expect(r.faces[0].wires).toHaveLength(1);
    }, T);

    it('two curves that meet inside the face and end on its outline divide it', () => {
        const mesh = new HalfEdgeMesh();
        const p = plate(mesh, f, SQUARE());
        // (−4, 0) → (0, 0), then (0, 0) → (0, 4): the top-left quadrant is cut off.
        const r = asCommand(mesh, () => imprint(mesh, [
            line(f, v3(-4, 0, 0), v3(0, 0, 0)),
            line(f, v3(0, 0, 0), v3(0, 4, 0)),
        ], [p]), 0);
        expect(r.faces[0].pieces).toHaveLength(2);
        expect(r.faces[0].wires).toEqual([]);
        const areas = r.faces[0].pieces.map((x) => flatArea(mesh, f, x)).sort((a, b) => a - b);
        expect(areas[0]).toBeCloseTo(9, 9);
        expect(areas[1]).toBeCloseTo(27, 9);
        expect(topo(mesh)).toMatchObject({ F: 2, H: 0, C: 1 });
    }, T);

    it('the same, given in the other order (the free stretch first)', () => {
        const mesh = new HalfEdgeMesh();
        const p = plate(mesh, f, SQUARE());
        const r = asCommand(mesh, () => imprint(mesh, [
            line(f, v3(1, 1, 0), v3(0, 0, 0)),
            line(f, v3(0, 0, 0), v3(0, -4, 0)),
            line(f, v3(1, 1, 0), v3(4, 1, 0)),
        ], [p]), 0);
        // (0, −3) → (0, 0) → (1, 1) → (3, 1): the bottom-right part is cut off.
        const areas = r.faces[0].pieces.map((x) => flatArea(mesh, f, x)).sort((a, b) => a - b);
        expect(areas).toHaveLength(2);
        // Below the run: the square [0, 3] × [−3, 1] less the triangle (0,0)(1,1)(0,1).
        expect(areas[0]).toBeCloseTo(12 - 0.5, 9);
        expect(areas[1]).toBeCloseTo(36 - 11.5, 9);
    }, T);

    it('a ring of curves clear of the outline is an island', () => {
        const mesh = new HalfEdgeMesh();
        const p = plate(mesh, f, SQUARE());
        const t0 = topo(mesh);
        const q = [v3(-1, -1, 0), v3(2, -1, 0), v3(2, 1.5, 0), v3(-1, 1.5, 0)];
        const r = asCommand(mesh, () => imprint(mesh, q.map((a, i) => line(f, a, q[(i + 1) % 4])), [p]), 0);
        expect(topo(mesh)).toEqual({ V: t0.V + 4, E: t0.E + 4, F: t0.F + 1, H: t0.H + 1, C: t0.C + 1 });
        const island = r.faces[0].pieces.find((x) => x !== p)!;
        expect(flatArea(mesh, f, island)).toBeCloseTo(7.5, 9);
        expect(flatArea(mesh, f, p)).toBeCloseTo(36 - 7.5, 9);
        expect(p.innerLoops).toHaveLength(1);
    }, T);

    it('on a twisted sheet: a ruling that stops inside is a wire hanging off its edge', () => {
        const mesh = new HalfEdgeMesh();
        const Z = (x: number, y: number): number => {
            const s = (x + 2) / 4, t = (y + 2) / 4;
            return 0.9 * s * (1 - t) - 0.7 * s * t + 0.5 * (1 - s) * t;
        };
        const P = (x: number, y: number) => f.map(v3(x, y, Z(x, y)));
        const sheet = handFace(mesh, [P(-2, -2), P(2, -2), P(2, 2), P(-2, 2)], (ring) => ({ kind: 'ruled', railA: ring[0], railB: ring[2] }));
        // The ruling x = 0.5 is straight on the bilinear sheet; from its
        // edge (y = −2) it runs to y = 0.3 and stops.
        const ruling = (y: number) => f.map(v3(0.5, y, Z(0.5, y)));
        const r = asCommand(mesh, () => imprint(mesh, [{ curve: { type: 'line' }, start: ruling(-2), end: ruling(0.3) }], [sheet]), 0);
        expect(r.faces[0].skipped).toEqual([]);
        expect(r.faces[0].wires).toHaveLength(1);
        expect(sheet.surface.kind).toBe('trimmed-rail');
        const w = r.faces[0].wires[0];
        const q = toLocal(f, w.vertex.position);
        expect(Math.abs(q.z - Z(q.x, q.y))).toBeLessThan(1e-9);
    }, T);

    it('Imprint Intersections: a plate standing on a sheet is cut; on the sheet the line lies as a wire', () => {
        const mesh = new HalfEdgeMesh();
        const s = plate(mesh, f, SQUARE());
        const w = plate(mesh, f, [v3(-1, 0.4, -1), v3(1.5, 0.4, -1), v3(1.5, 0.4, 1), v3(-1, 0.4, 1)]);
        const r = asCommand(mesh, () => intersectAndImprint(mesh, s, w), 1);
        expect(r.notCut).toEqual([]);
        const sheetCut = r.cut.find((c) => c.faceId === s.id)!;
        const wallCut = r.cut.find((c) => c.faceId === w.id)!;
        expect(sheetCut.wires).toHaveLength(1);
        expect(sheetCut.pieces).toEqual([s]);
        expect(wallCut.pieces).toHaveLength(2);
        const areas = wallCut.pieces.map((x) => computeFaceSurfaceArea(mesh, x) / (f.k * f.k)).sort((a, b) => a - b);
        expect(areas[0]).toBeCloseTo(2.5, 9);
        expect(areas[1]).toBeCloseTo(2.5, 9);
    }, T);
});

// ─── A stretch that ends on a hole's rim ─────────────────────────────

describe.each(FRAMES)('a stretch that ends on the rim of a hole — $name', (f) => {
    const holed = (mesh: HalfEdgeMesh) => plate(mesh, f, SQUARE(), [[v3(-1, -1, 0), v3(1, -1, 0), v3(1, 1, 0), v3(-1, 1, 0)]]);

    it('a wall across the hole divides the plate in two; on the wall the line lies as two wires', () => {
        const mesh = new HalfEdgeMesh();
        const p = holed(mesh);
        const wall = plate(mesh, f, [v3(0, -3, -1), v3(0, 3, -1), v3(0, 3, 1), v3(0, -3, 1)]);
        const r = asCommand(mesh, () => intersectAndImprint(mesh, p, wall), 0);
        expect(r.notCut).toEqual([]);
        const pieces = r.cut.find((c) => c.faceId === p.id)!.pieces;
        expect(pieces).toHaveLength(2);
        // Each half: 3 × 6 less half the 2 × 2 hole, as a notch in its outline.
        for (const x of pieces) {
            expect(x.innerLoops).toHaveLength(0);
            expect(flatArea(mesh, f, x)).toBeCloseTo(16, 9);
        }
        expect(r.cut.find((c) => c.faceId === wall.id)!.wires).toHaveLength(2);
    }, T);

    it('a wall that stops in the hole bridges the outline to it: one face, its hole joined to its outline', () => {
        const mesh = new HalfEdgeMesh();
        const p = holed(mesh);
        const wall = plate(mesh, f, [v3(0.3, -3, -1), v3(0.3, 0, -1), v3(0.3, 0, 1), v3(0.3, -3, 1)]);
        const before = topo(mesh);
        const r = asCommand(mesh, () => intersectAndImprint(mesh, p, wall), 0);
        const cut = r.cut.find((c) => c.faceId === p.id)!;
        expect(cut.pieces).toEqual([p]);
        expect(cut.wires).toHaveLength(1);
        expect(isDetachedWire(cut.wires[0])).toBe(true);
        expect(topo(mesh)).toMatchObject({ F: before.F, H: before.H });
        // The bridge joins the hole to the outline: H counts it no more.
        expect(computeEulerPoincareCounts(mesh).H).toBe(0);
        expect(flatArea(mesh, f, p)).toBeCloseTo(32, 9);
    }, T);
});

// ─── A cut all the way round a closed band ───────────────────────────

describe.each(FRAMES)('a curve all the way round a closed band divides it into two bands — $name', (f) => {
    const k = f.k;
    const circleAt = (z: number, r = 1): ImprintCurve => {
        const arc: ArcCurve = {
            type: 'arc', center: f.map(v3(0, 0, z)), radius: r * k, normal: f.dir(v3(0, 0, 1)),
            refAxis: f.dir(v3(0, 1, 0)), startAngle: 0, sweepAngle: 2 * Math.PI,
        };
        const p = pointOnArc(arc, 0);
        return { curve: arc, start: p, end: p.clone() };
    };

    it('a circle round a cylinder: two bands, the solid closed and watertight, the areas 2πR·z', () => {
        const { mesh, wall } = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k });
        const t0 = topo(mesh);
        const r = asCommand(mesh, () => imprint(mesh, [circleAt(0.6)], [wall]), 0, true);
        expect(r.faces[0].skipped).toEqual([]);
        expect(topo(mesh)).toEqual({ ...t0, V: t0.V + 1, E: t0.E + 2, F: t0.F + 1 });
        expect(validateMesh(mesh, '+1', { ...OPTS, expectClosed: true })).toEqual([]);
        const bands = r.faces[0].pieces;
        expect(bands).toHaveLength(2);
        const areas = bands.map((b) => computeFaceSurfaceArea(mesh, b) / (k * k)).sort((a, b) => a - b);
        expect(areas[0]).toBeCloseTo(2 * Math.PI * 0.6, 7);
        expect(areas[1]).toBeCloseTo(2 * Math.PI * 1.4, 7);
        for (const b of bands) expect(b.surface.kind).toBe('ruled');
        // The compose soup closes: every directed edge has its reverse.
        const gl = halfEdgeToMeshGL(mesh, 0);
        const count = new Map<string, number>();
        for (let t = 0; t + 2 < gl.triVerts.length; t += 3) {
            for (let j = 0; j < 3; j++) {
                const a = gl.triVerts[t + j], b = gl.triVerts[t + (j + 1) % 3];
                count.set(`${a}|${b}`, (count.get(`${a}|${b}`) ?? 0) + 1);
            }
        }
        let open = 0;
        for (const [e, n] of count) {
            const [a, b] = e.split('|');
            if (n !== 1 || count.get(`${b}|${a}`) !== 1) open++;
        }
        expect(open).toBe(0);
    }, T);

    it('a frustum cut square to its axis: two bands of one cone', () => {
        const { mesh, wall } = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k, scale: 0.5 });
        // At z = 1 the radius is 0.75.
        const r = asCommand(mesh, () => imprint(mesh, [circleAt(1, 0.75)], [wall]), 0, true);
        expect(r.faces[0].skipped).toEqual([]);
        expect(r.faces[0].pieces).toHaveLength(2);
        // Slant length s = √(0.5² + 2²); a frustum band's area is π (r1 + r2) s/2 per half.
        const s = Math.hypot(0.5, 2) / 2;
        const areas = r.faces[0].pieces.map((b) => computeFaceSurfaceArea(mesh, b) / (k * k)).sort((a, b) => a - b);
        expect(areas[0]).toBeCloseTo(Math.PI * (0.75 + 0.5) * s, 6);
        expect(areas[1]).toBeCloseTo(Math.PI * (1 + 0.75) * s, 6);
    }, T);

    it('a wall that carries a decal clear of the circle is divided into two trimmed pieces (it was refused band-hosts-features; 2026-11-28)', () => {
        const { mesh, wall } = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k });
        imprintDevelopedCircle(mesh, wall, [0.5, 0.8], 0.2 * k);
        const r = imprint(mesh, [circleAt(0.6)], [wall]);
        expect(r.faces[0].skipped).toEqual([]);
        expect(r.faces[0].pieces.map((p) => p.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail']);
        expect(validateMesh(mesh)).toEqual([]);
    }, T);

    it('a circle through the decal cuts the decal\'s disc first, then divides the wall round it (BandFeatureCut, 2026-11-29)', () => {
        const { mesh, wall } = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k });
        imprintDevelopedCircle(mesh, wall, [0.5, 0.8], 0.2 * k);
        const r = imprint(mesh, [circleAt(1.6)], [wall]);
        expect(r.faces[0].skipped).toEqual([]);
        expect(validateMesh(mesh)).toEqual([]);
        expect([...mesh.faces.values()].filter((x) => x.surface.kind === 'host-patch')).toHaveLength(2);
        expect([...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail')).toHaveLength(2);
    }, T);

    it('an ellipse on a cone, out of step with its rulings, divides the wall into two trimmed pieces (it was refused wraps-band; 2026-10-15)', () => {
        const cone = buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: k, height: 2 * k, scale: 0.5 });
        const tilted = handFace(cone.mesh, [v3(-3, -3, 0.7), v3(3, -3, 1.3), v3(3, 3, 1.3), v3(-3, 3, 0.7)].map((p) => f.map(p)),
            () => ({ kind: 'planar' }));
        const rr = asCommand(cone.mesh, () => intersectAndImprint(cone.mesh, tilted, cone.wall), 0);
        expect(rr.notCut).toEqual([]);
        const pieces = rr.cut.find((c) => c.faceId === cone.wall.id)!.pieces;
        expect(pieces.map((p) => p.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail']);
    }, T);
});

// ─── Two faces overlapping in one plane (D3) ─────────────────────────

describe.each(FRAMES)('two faces overlapping in one plane each take the other\'s outline — $name', (f) => {
    it('overlapping over a corner: each has the shared square as a face of its own', () => {
        const mesh = new HalfEdgeMesh();
        const a = plate(mesh, f, SQUARE());
        const b = plate(mesh, f, [v3(1, 1, 0), v3(5, 1, 0), v3(5, 5, 0), v3(1, 5, 0)]);
        const t0 = topo(mesh);
        const r = asCommand(mesh, () => intersectAndImprint(mesh, a, b), 0);
        expect(r.notCut).toEqual([]);
        for (const [face, whole] of [[a, 36], [b, 16]] as const) {
            const pieces = r.cut.find((c) => c.faceId === face.id)!.pieces;
            const areas = pieces.map((x) => flatArea(mesh, f, x)).sort((p, q) => p - q);
            expect(areas).toHaveLength(2);
            expect(areas[0]).toBeCloseTo(4, 9);
            expect(areas[1]).toBeCloseTo(whole - 4, 9);
        }
        // Each sheet split two edges and gained a corner inside: two sheets still.
        expect(topo(mesh)).toEqual({ V: t0.V + 6, E: t0.E + 8, F: 4, H: 0, C: 2 });
    }, T);

    it('one inside the other: its outline is an island in the larger one', () => {
        const mesh = new HalfEdgeMesh();
        const a = plate(mesh, f, SQUARE());
        const b = plate(mesh, f, [v3(-1, -1, 0), v3(2, -1, 0), v3(2, 1, 0), v3(-1, 1, 0)]);
        const r = asCommand(mesh, () => intersectAndImprint(mesh, a, b), 0);
        expect(r.cut.map((c) => c.faceId)).toEqual([a.id]);
        expect(a.innerLoops).toHaveLength(1);
        const island = r.cut[0].pieces.find((x) => x !== a)!;
        expect(flatArea(mesh, f, island)).toBeCloseTo(6, 9);
        expect(flatArea(mesh, f, a)).toBeCloseTo(30, 9);
    }, T);

    it('two faces that already match: refused faces-overlap, nothing changed', () => {
        const mesh = new HalfEdgeMesh();
        const a = plate(mesh, f, SQUARE());
        const b = plate(mesh, f, SQUARE());
        const before = bytes(mesh);
        let reason = '';
        try { intersectAndImprint(mesh, a, b); } catch (e) {
            if (e instanceof IntersectAndImprintRejection) reason = e.reason; else throw e;
        }
        expect(reason).toBe('faces-overlap');
        expect(bytes(mesh)).toBe(before);
    }, T);
});
