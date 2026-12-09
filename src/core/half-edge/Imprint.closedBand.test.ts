/**
 * ADR-108 K7 — a closed band cut by a curve that is not in step with its
 * rulings, and a stretch across its seam ruling.
 *
 * - A curve all the way round a closed band that is NOT a conic in step
 *   with the rulings (a slanted plane through a cone: an ellipse whose
 *   parameter is not the cone's angle; a curved sheet: a marched
 *   `surface-intersection`) divides the band into two `trimmed-rail`
 *   pieces, each simple in the band's `(u, v)`. It was refused
 *   `wraps-band`.
 * - A curve whose stretch on a monogon wall crosses the wall's seam pillar
 *   (a parabola or hyperbola cut through a cone, a slanted plane cutting a
 *   cylinder's rim) has the pillar moved off it first, so the region it
 *   bounds is one face, not two divided by the pillar.
 *
 * Every case runs in three frames (axis-aligned; skew and off-origin;
 * building scale, tilted and off-origin). Areas are closed forms: a right
 * cone's lateral area is its area projected along the axis over `sin α`
 * (`α` the half-angle), and a plane section `z = a + b·s` projects to the
 * conic `r = k(H₀ − a) / (1 + k b cos φ)` about the axis (a focus at it),
 * whose polar area is `π ℓ² / (1 − e²)^{3/2}` when it is an ellipse.
 * Open sections are integrated in `φ` from the same closed-form `r(φ)`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { validateMesh, computeEulerPoincareCounts } from './MeshValidator';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { computeFaceSurfaceArea } from './FaceArea';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { hasRails } from './FaceSurface';
import { facesAroundEdge } from './RadialRingCore';
import { findSolidShells } from './DisjointShells';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { faceFaceCurves, loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { FRAMES, handFace, type Frame } from '../math/CurveSurfaceIntersection.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';
import {
    _resetMeshPostconditionGate,
    setMeshPostconditionGate,
    setMeshPostconditionRefusalHandler,
    type MeshPostconditionRefusal,
} from '../commands/MeshPostconditionGate';
import {
    imprint, imprintCurveOfFaceCurve, intersectAndImprint, type ImprintCurve,
} from './Imprint';

/** A 5 mm chord: the bound this test was written against (the old absolute
 * render deviation); every curve here is drawn finer, at 1e-3 of its size. */
const CHORD_5MM = 5e-3;

const T = 120_000;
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

function toLocal(f: Frame, p: Vector3): Vector3 {
    const q = p.clone().sub(f.map(new Vector3()));
    return new Vector3(q.dot(f.dir(v3(1, 0, 0))), q.dot(f.dir(v3(0, 1, 0))), q.dot(f.dir(v3(0, 0, 1)))).divideScalar(f.k);
}

function chi(mesh: HalfEdgeMesh): number {
    const c = computeEulerPoincareCounts(mesh);
    return c.V - c.E + c.F - c.H;
}

/**
 * Run `act` as one command with the W13 gate armed; then: no refusal, the
 * validator (rules 20, 22, 23 on top of the default ones, 21 and 31 among
 * them; with `closed`, the solid's sign and Euler–Poincaré count), χ moved
 * by `chiDelta` (a wire left lying in a plate adds one),
 * undo and redo byte for byte, and a save / load round trip.
 */
function asCommand<R>(mesh: HalfEdgeMesh, act: () => R, closed: boolean, chiDelta = 0): R {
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

/** Every directed edge of the compose soup has its reverse once. */
function openEdges(mesh: HalfEdgeMesh): number {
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
    return open;
}

/** Simpson's rule for a periodic integrand over [0, 2π] (the trapezoid rule is spectrally accurate here; kinks are where a clamp bites). */
function aroundAxis(g: (phi: number) => number, n = 200_000): number {
    let s = 0;
    for (let i = 0; i < n; i++) s += g((2 * Math.PI * (i + 0.5)) / n);
    return (s * 2 * Math.PI) / n;
}

// The frustum: radius 1 at z = 0, 0.5 at z = 2; apex at H0 = 4.
const R = 1, R_TOP = 0.5, H = 2, H0 = 4, KC = R / H0;
const SIN_ALPHA = R / Math.hypot(R, H0);

/**
 * The frustum's lateral area below the plane `z = a + b s` (`s` along the
 * horizontal direction at angle 0 of `phi`), local units: projected along
 * the axis, the ruling at `phi` is below the plane for `r > r_s(phi)`.
 */
function coneAreaBelow(a: number, b: number): number {
    const proj = aroundAxis((phi) => {
        const d = 1 / KC + b * Math.cos(phi);
        const rs = d > 0 ? (H0 - a) / d : Infinity; // d ≤ 0: the whole ruling is above the plane
        const lo = Math.min(Math.max(rs, R_TOP), R);
        return 0.5 * (R * R - lo * lo);
    });
    return proj / SIN_ALPHA;
}
const CONE_LATERAL = Math.PI * (R + R_TOP) * Math.hypot(R - R_TOP, H);

/** The cylinder's (radius 1, height 2) lateral area below the plane `z = a + b s`. */
function cylinderAreaBelow(a: number, b: number): number {
    return aroundAxis((phi) => Math.min(Math.max(a + b * Math.cos(phi), 0), H));
}

/** The local angle of the wall's seam pillar. */
function pillarAngle(f: Frame, wall: Face): number {
    if (!hasRails(wall.surface)) throw new Error('no rails');
    const p = toLocal(f, wall.surface.railA.vertex.position);
    return Math.atan2(p.y, p.x);
}

/**
 * A plate in the plane `z = a + b s`, `s` the local horizontal along angle
 * `theta`, spanning `s ∈ [s0, s1]` and `t ∈ [−w, w]` across.
 */
function plateCorners(f: Frame, a: number, b: number, theta: number, s0: number, s1: number, w = 1.6): Vector3[] {
    const S = v3(Math.cos(theta), Math.sin(theta), 0), Tn = v3(-Math.sin(theta), Math.cos(theta), 0);
    const at = (s: number, t: number) => f.map(S.clone().multiplyScalar(s).addScaledVector(Tn, t).setZ(a + b * s));
    return [at(s0, -w), at(s1, -w), at(s1, w), at(s0, w)];
}

/** The curves where `plate` (in a mesh of its own) meets `wall`, in their exact form. */
function curvesOn(plateMesh: HalfEdgeMesh, plate: Face, wallMesh: HalfEdgeMesh, wall: Face): ImprintCurve[] {
    const r = faceFaceCurves(plate, wall, { faces: wallMesh.faces });
    if (r.kind !== 'intersection') throw new Error(`no intersection: ${r.kind}`);
    void plateMesh;
    return r.curves.map((fc) => imprintCurveOfFaceCurve(fc, plate, wall, wallMesh.faces)!).filter(Boolean);
}

const cone = (f: Frame) => buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: f.k, height: H * f.k, scale: 0.5 });
const cylinder = (f: Frame) => buildMonogonSolid({ center: f.map(new Vector3()), axis: f.dir(v3(0, 0, 1)), radius: f.k, height: H * f.k });

/** Areas of the wall's pieces, local units, ascending. */
const areasOf = (mesh: HalfEdgeMesh, f: Frame, pieces: readonly Face[]) =>
    pieces.map((p) => computeFaceSurfaceArea(mesh, p) / (f.k * f.k)).sort((x, y) => x - y);

/**
 * A `trimmed-rail` piece's area is integrated over its fill, whose
 * boundary is within `CHORD_5MM / 16` of the true curves
 * (`TrimmedRail.surfaceArea`): within that times the piece's perimeter
 * (under 18 local units for every piece here) of the closed form.
 */
const areaBudget = (f: Frame): number => (18 * CHORD_5MM) / 16 / f.k;
const expectArea = (f: Frame, got: number, want: number): void => {
    expect(Math.abs(got - want)).toBeLessThan(areaBudget(f));
};

// ─── A slanted plane through a cone ──────────────────────────────────

describe.each(FRAMES)('a slanted plane through a cone divides its wall into two trimmed pieces — $name', (f) => {
    // z = 1 + 0.5 s: e = k b = 1/8, ℓ = k (H0 − a) = 3/4.
    const A = 1, B = 0.5;

    it('Imprint Intersections: the wall is two trimmed-rail pieces along the ellipse, the plate holds it as an island', () => {
        const { mesh, wall } = cone(f);
        const plate = handFace(mesh, plateCorners(f, A, B, 0.4, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        const r = asCommand(mesh, () => intersectAndImprint(mesh, plate, wall), false);
        expect(r.notCut).toEqual([]);
        const onWall = r.cut.find((c) => c.faceId === wall.id)!;
        expect(onWall.pieces).toHaveLength(2);
        for (const p of onWall.pieces) expect(p.surface.kind).toBe('trimmed-rail');
        // The cut: two ellipse edges through the seam vertex and the ellipse's far point.
        expect(onWall.edges.map((h) => h.curve.type)).toEqual(['ellipse', 'ellipse']);
        for (const h of onWall.edges) {
            for (const p of sampleHalfEdgeUniform(h, 33, mesh)) {
                const q = toLocal(f, p);
                const s = q.x * Math.cos(0.4) + q.y * Math.sin(0.4);
                expect(Math.abs(q.z - (A + B * s))).toBeLessThan(1e-9);
                expect(Math.abs(Math.hypot(q.x, q.y) - KC * (H0 - q.z))).toBeLessThan(1e-9);
            }
        }
        const e = KC * B, l = KC * (H0 - A);
        const proj = (Math.PI * l * l) / Math.pow(1 - e * e, 1.5);
        const below = (Math.PI * R * R - proj) / SIN_ALPHA;
        const above = (proj - Math.PI * R_TOP * R_TOP) / SIN_ALPHA;
        expect(below).toBeCloseTo(coneAreaBelow(A, B), 6); // the two closed forms agree
        const areas = areasOf(mesh, f, onWall.pieces);
        const want = [below, above].sort((x, y) => x - y);
        for (let i = 0; i < 2; i++) expectArea(f, areas[i], want[i]);
        expectArea(f, areas[0] + areas[1], CONE_LATERAL);
    }, T);

    it('the cut alone on the solid: still one closed solid, watertight, of the same volume', () => {
        const { mesh, wall } = cone(f);
        const pm = new HalfEdgeMesh();
        const plate = handFace(pm, plateCorners(f, A, B, 0.4, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        const curves = curvesOn(pm, plate, mesh, wall);
        expect(curves).toHaveLength(1);
        const t0 = { V: mesh.vertices.size, E: mesh.halfEdges.size / 2, F: mesh.faces.size };
        const r = asCommand(mesh, () => imprint(mesh, curves, [wall]), true);
        expect(r.faces[0].skipped).toEqual([]);
        // The seam split, the ellipse's half-way vertex, two ellipse edges, one more face.
        expect({ V: mesh.vertices.size, E: mesh.halfEdges.size / 2, F: mesh.faces.size }).toEqual({ V: t0.V + 2, E: t0.E + 3, F: t0.F + 1 });
        expect(openEdges(mesh)).toBe(0);
    }, T);

    it('a second slanted plane cuts one of the trimmed pieces again: three pieces round the cone', () => {
        const { mesh, wall } = cone(f);
        const p1 = handFace(mesh, plateCorners(f, A, B, 0.4, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        intersectAndImprint(mesh, p1, wall);
        const lower = [...mesh.faces.values()].find((x) => x.surface.kind === 'trimmed-rail'
            && mesh.getFaceHalfEdges(x).some((h) => toLocal(f, h.vertex.position).z < 1e-9))!;
        // z = 0.4 − 0.15 s: below the first cut all the way round.
        const p2 = handFace(mesh, plateCorners(f, 0.4, -0.15, 2.0, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        const r = asCommand(mesh, () => intersectAndImprint(mesh, p2, lower), false);
        expect(r.notCut).toEqual([]);
        const pieces = r.cut.find((c) => c.faceId === lower.id)!.pieces;
        expect(pieces).toHaveLength(2);
        const walls = [...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
        expect(walls).toHaveLength(3);
        const areas = areasOf(mesh, f, walls);
        const want = [
            coneAreaBelow(0.4, -0.15),
            coneAreaBelow(A, B) - coneAreaBelow(0.4, -0.15),
            CONE_LATERAL - coneAreaBelow(A, B),
        ].sort((x, y) => x - y);
        for (let i = 0; i < 3; i++) expectArea(f, areas[i], want[i]);
    }, T);

    it('a wall that carries a decal clear of the cut is divided too, the decal on its piece (it was refused band-hosts-features; 2026-11-28)', () => {
        const { mesh, wall } = cone(f);
        imprintDevelopedCircle(mesh, wall, [0.5, 0.8], 0.1 * f.k);
        const rim = [...mesh.halfEdges.values()].filter((h) => h.curve.type === 'surface-trim');
        const plate = handFace(mesh, plateCorners(f, A, B, 0.4, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        const r = intersectAndImprint(mesh, plate, wall);
        expect(r.notCut).toEqual([]);
        const pieces = r.cut.find((c) => c.faceId === wall.id)!.pieces;
        expect(pieces.map((p) => p.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail']);
        const hosts = new Set(rim.map((h) => (h.curve.type === 'surface-trim' ? h.curve.hostFaceId : null)));
        expect(hosts.size).toBe(1);
        expect(pieces.map((p) => p.id)).toContain([...hosts][0]);
        expect(validateMesh(mesh, undefined, OPTS)).toEqual([]);
    }, T);
});

// ─── A stretch across the seam pillar ────────────────────────────────

describe.each(FRAMES)('a stretch across a monogon wall\'s seam pillar: the pillar is moved off it first — $name', (f) => {
    /**
     * Cut the wall by the plate `z = a + b s` aimed at the pillar, through
     * Imprint Intersections; the wall must come back as two trimmed-rail pieces
     * (the region the stretch bounds one face, not two divided by the
     * pillar), the pillar moved off the stretch, and the closed solid still
     * closed after the same curve is imprinted on it alone.
     */
    function cutAcrossPillar(solid: () => { mesh: HalfEdgeMesh; wall: Face }, a: number, b: number, s0: number, s1: number) {
        const { mesh, wall } = solid();
        const theta = pillarAngle(f, wall);
        const plate = handFace(mesh, plateCorners(f, a, b, theta, s0, s1), () => ({ kind: 'planar' }));
        // The plate keeps the stretch as a wire lying in it (its ends are
        // inside the plate): one more vertex than edge.
        const r = asCommand(mesh, () => intersectAndImprint(mesh, plate, wall), false, 1);
        expect(r.notCut).toEqual([]);
        const onWall = r.cut.find((c) => c.faceId === wall.id)!;
        expect(onWall.pieces).toHaveLength(2);
        for (const p of onWall.pieces) expect(p.surface.kind).toBe('trimmed-rail');
        // One edge for the stretch: it no longer meets the pillar.
        expect(onWall.edges).toHaveLength(1);
        // The pillar is off the stretch: away from its middle by more than a hair.
        const moved = pillarSeam(mesh, f, onWall.pieces);
        expect(Math.abs(Math.atan2(Math.sin(moved - theta), Math.cos(moved - theta)))).toBeGreaterThan(0.3);
        // The same curve on the solid alone keeps it closed.
        const fresh = solid();
        const pm = new HalfEdgeMesh();
        const pl = handFace(pm, plateCorners(f, a, b, pillarAngle(f, fresh.wall), s0, s1), () => ({ kind: 'planar' }));
        const curves = curvesOn(pm, pl, fresh.mesh, fresh.wall);
        const rr = asCommand(fresh.mesh, () => imprint(fresh.mesh, curves, [fresh.wall]), true);
        expect(rr.faces[0].pieces).toHaveLength(2);
        expect(openEdges(fresh.mesh)).toBe(0);
        return { mesh, pieces: onWall.pieces };
    }

    /** The local angle of the straight edge running rim to rim on a piece (the pillar). */
    function pillarSeam(mesh: HalfEdgeMesh, fr: Frame, pieces: readonly Face[]): number {
        for (const p of pieces) {
            for (const h of mesh.getFaceHalfEdges(p)) {
                if (h.curve.type !== 'line' || h.twin?.face !== p) continue;
                const q = toLocal(fr, h.vertex.position);
                return Math.atan2(q.y, q.x);
            }
        }
        throw new Error('no pillar');
    }

    it('a parabola through a cone (a plane parallel to a ruling), across the pillar', () => {
        // z = −1.6 + 4 s: parallel to the ruling at angle π from the plate's
        // direction; its vertex at r = 0.7 on the pillar's ruling.
        const { mesh, pieces } = cutAcrossPillar(() => cone(f), -1.6, 4, 0.3, 1.3);
        const below = coneAreaBelow(-1.6, 4);
        const areas = areasOf(mesh, f, pieces);
        const want = [below, CONE_LATERAL - below].sort((x, y) => x - y);
        for (let i = 0; i < 2; i++) expectArea(f, areas[i], want[i]);
    }, T);

    it('a hyperbola through a cone (a steep plane), across the pillar', () => {
        // z = −3 + 6 s: e = k b = 1.5; its vertex at r = 0.7 on the pillar's ruling.
        const { mesh, pieces } = cutAcrossPillar(() => cone(f), -3, 6, 0.3, 1.2);
        const below = coneAreaBelow(-3, 6);
        const areas = areasOf(mesh, f, pieces);
        const want = [below, CONE_LATERAL - below].sort((x, y) => x - y);
        for (let i = 0; i < 2; i++) expectArea(f, areas[i], want[i]);
    }, T);

    it('a slanted plane cutting a cylinder\'s rim, across the pillar', () => {
        // z = 2.2 − s: out through the top rim at s = 0.2.
        const { mesh, pieces } = cutAcrossPillar(() => cylinder(f), 2.2, -1, -0.5, 1.5);
        const below = cylinderAreaBelow(2.2, -1);
        const areas = areasOf(mesh, f, pieces);
        const want = [2 * Math.PI * H - below, below].sort((x, y) => x - y);
        for (let i = 0; i < 2; i++) expectArea(f, areas[i], want[i]);
    }, T);
});

// ─── The rest: soups and a Boolean on the cut wall ───────────────────

describe.each(FRAMES)('a cone cut into trimmed pieces round its wall is a sound operand — $name', (f) => {
    it('the BSP Boolean takes it: a box cut from the cut cone is one closed solid', async () => {
        const { meshDifference } = await import('../bsp/MeshBoolean');
        const { addCuboidShell } = await import('./CuboidBuilder');
        const { mesh, wall } = cone(f);
        const pm = new HalfEdgeMesh();
        const plate = handFace(pm, plateCorners(f, 1, 0.5, 0.4, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        const cut = imprint(mesh, curvesOn(pm, plate, mesh, wall), [wall]);
        expect(cut.faces[0].pieces.map((p) => p.surface.kind)).toEqual(['trimmed-rail', 'trimmed-rail']);
        expect(validateMesh(mesh, '+1', { ...OPTS, expectClosed: true })).toEqual([]);
        // A box through the wall on one side, in the cone's frame.
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: v3(0.5, -0.2, 0.3).multiplyScalar(f.k), max: v3(1.5, 0.2, 1.7).multiplyScalar(f.k) });
        for (const v of box.vertices.values()) v.position.copy(f.map(v.position.clone().divideScalar(f.k)));
        box.fromJSON(box.toJSON());
        const r = meshDifference(mesh, box, { refitCurvedFaces: true });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
    }, T);
});

// ─── Point location next to a monogon wall's seam ────────────────────

describe.each(FRAMES)('a point on a monogon wall just across its seam pillar is inside the wall — $name', (f) => {
    it('either side of the pillar, at every distance from it', async () => {
        const { pointInFaceTrimmedTriState } = await import('./PointLocation');
        const { mesh, wall } = cylinder(f);
        if (!hasRails(wall.surface)) throw new Error('no rails');
        const c = f.map(new Vector3());
        const ax = f.dir(v3(0, 0, 1));
        const p0 = wall.surface.railA.vertex.position.clone().sub(c);
        // (The inverse used to clamp a point just across the seam from the
        // coarse sweep's end onto that end, and read it as outside: in the
        // skewed frame, every point up to the sweep's step on one side.)
        for (const d of [-0.1, -0.03, -0.01, -0.001, 0.001, 0.01, 0.03, 0.1]) {
            const p = p0.clone().applyAxisAngle(ax, d).add(c).addScaledVector(ax, 1.3 * f.k);
            expect(pointInFaceTrimmedTriState(mesh, p, wall)).toBe('inside');
        }
    });
});

// ─── The imprint on commit ───────────────────────────────────────────

describe.each(FRAMES)('the imprint on commit cuts a cone\'s wall along a slanted sheet placed through it — $name', (f) => {
    it('the sheet is the subject; the wall comes back as two trimmed pieces, in the one command', async () => {
        const { loadCommitImprint } = await import('./CommitImprintCore');
        const mod = await loadCommitImprint();
        const { mesh, wall } = cone(f);
        const plate = handFace(mesh, plateCorners(f, 1, 0.5, 0.4, -2.5, 2.5, 2.5), () => ({ kind: 'planar' }));
        mesh.fromJSON(mesh.toJSON());
        // The plate and the wall divide each other. Joining the curve they
        // cross along as one edge (decision 2026-10-20, "Join them")
        // would pair each plate piece with a wall piece, since round the
        // crossing they alternate, and part the cone's own use: the cone
        // would be open under `twin` walks. That is refused (decision
        // 2026-10-24, `opensAClosedShell`), so each keeps its copy and χ
        // does not move. (Until 2026-10-26 the join was made: the wall's
        // pieces read their normal off their outline, which put them
        // side by side in the ring, and the cone stopped being a solid.)
        const report = asCommand(mesh, () => mod.COMMIT_IMPRINT_IMPL.imprintCommitted(mesh, {
            faceIds: [plate.id], vertexIds: mesh.getFaceVertices(mesh.faces.get(plate.id)!).map((v) => v.id),
        }), false, 0);
        expect(report.notes.filter((n) => n.faceId === wall.id)).toEqual([]);
        expect(report.cutFaces).toBe(2);
        expect([...mesh.halfEdges.values()].filter((h) => new Set(facesAroundEdge(h)).size === 4)).toEqual([]);
        expect(findSolidShells(mesh).solids).toHaveLength(1);
        const walls = [...mesh.faces.values()].filter((x) => x.surface.kind === 'trimmed-rail');
        expect(walls).toHaveLength(2);
        const areas = areasOf(mesh, f, walls);
        const below = coneAreaBelow(1, 0.5);
        const want = [below, CONE_LATERAL - below].sort((x, y) => x - y);
        for (let i = 0; i < 2; i++) expectArea(f, areas[i], want[i]);
    }, T);
});
