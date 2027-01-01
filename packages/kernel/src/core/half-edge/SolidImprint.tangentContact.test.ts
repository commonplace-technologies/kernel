/**
 * A flat face tangent to a curved face along an edge (NIST FTC 08
 * AP242-e2: an inward push's cutter has its near cap on the pushed face's
 * plane, tangent to the NURBS round beside it along the round's rim). The
 * face × face march does not close a chart along a tangent contact (on
 * FTC 08 it covered part of the rim and jumped at its end), so the
 * contact is imprinted as the edge it runs along, or not at all where both
 * faces already have that edge (`tangentContactAlongEdges`). A "curve"
 * that never leaves a point is a point contact, not a cut.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { buildBrepShell, isBrepShellRefusal, type BrepEdgeUse, type BrepShellSpec } from './BrepShellBuilder';
import { validateMesh } from './MeshValidator';
import { classifyImprintedPieces, contactNearSurfaceEdges, imprintSolids, isPointContact, tangentContactAlongEdges } from './SolidImprint';
import { flatFacePrism } from './ExactCarve';
import { flatFaceNormal } from './FaceRegion';
import type { EdgeCurve, RationalBezierCubic } from './EdgeCurve';
import type { FaceSurface, NurbsSurfaceBicubicFaceSurface } from './FaceSurface';
import type { NurbsSurfaceBicubic } from '../math/NurbsSurfaceMath';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver, type FaceFaceCurve } from '../math/FaceIntersection';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(),
    ]);
});

const T = 120_000;

/*
 * NIST FTC 08 AP242-e2's round beside its end face (x = X): a 45° arc of
 * radius 0.003 from the chamfer's foot P0 to the rim R, tangent to the end
 * face's plane at R; a bicubic NURBS face read from the STEP file, its `v`
 * running down the part over the knots [0.12, 1.44] as the file has it.
 */
const X = 0.1460246, RIM_Y = 0.07834107706188684, Z0 = 0.011684, Z1 = 0.045212, RADIUS = 0.003;
const CENTER = { x: X - RADIUS, y: RIM_Y };

/** The arc from P0 (45°) to R (0°) about CENTER, as a rational cubic in the plane z. */
function arc(z: number): { controls: Vector3[]; weights: number[] } {
    const w = Math.cos(Math.PI / 8);
    const at = (deg: number, r: number) => new Vector3(CENTER.x + r * Math.cos((deg * Math.PI) / 180), CENTER.y + r * Math.sin((deg * Math.PI) / 180), z);
    const p0 = at(45, RADIUS), p1 = at(22.5, RADIUS / w), p2 = at(0, RADIUS);
    // The conic (weights 1, w, 1) raised to degree 3.
    const q = (1 + 2 * w) / 3;
    const q1 = p0.clone().add(p1.clone().multiplyScalar(2 * w)).divideScalar(1 + 2 * w);
    const q2 = p1.clone().multiplyScalar(2 * w).add(p2).divideScalar(1 + 2 * w);
    return { controls: [p0, q1, q2, p2], weights: [1, q, q, 1] };
}

const bez = (controls: Vector3[], weights: number[]): RationalBezierCubic => ({
    type: 'rational-bezier-cubic',
    controls: [controls[0].clone(), controls[1].clone(), controls[2].clone(), controls[3].clone()],
    weights: [weights[0], weights[1], weights[2], weights[3]],
});
const straight = (a: Vector3, b: Vector3): RationalBezierCubic =>
    bez([0, 1, 2, 3].map((k) => a.clone().lerp(b, k / 3)), [1, 1, 1, 1]);

/**
 * A prism (z from Z0 to Z1) whose outline runs from the end face's foot up
 * the end face (x = X) to the rim, round the NURBS round to P0, up the
 * chamfer, and back. The round's edges are rational Béziers, as a STEP
 * read gives them.
 */
function roundedBlock(): HalfEdgeMesh {
    const vertices: Vector3[] = [];
    const edges: { from: number; to: number; curve?: EdgeCurve }[] = [];
    const faces: { surface: FaceSurface; loops: BrepEdgeUse[][] }[] = [];
    const p0 = arc(0).controls[0];
    const chamferTop = { x: p0.x - 0.01, y: p0.y + 0.01 };
    // Counter-clockwise seen from +z; corner 1 → 2 is the round (rim R to P0).
    const outline: Array<[number, number]> = [[0.1, 0], [X, 0], [X, RIM_Y], [p0.x, p0.y], [chamferTop.x, chamferTop.y], [0.1, chamferTop.y]];
    const n = outline.length;
    const lo = outline.map(([x, y]) => { vertices.push(new Vector3(x, y, Z0)); return vertices.length - 1; });
    const hi = outline.map(([x, y]) => { vertices.push(new Vector3(x, y, Z1)); return vertices.length - 1; });
    const reversed = (a: { controls: Vector3[]; weights: number[] }) => bez([...a.controls].reverse(), [...a.weights].reverse());
    const e = (from: number, to: number, curve?: EdgeCurve): void => { edges.push({ from, to, curve }); };
    for (let k = 0; k < n; k++) {
        const k1 = (k + 1) % n;
        e(lo[k], lo[k1], k === 2 ? reversed(arc(Z0)) : undefined);
        e(hi[k], hi[k1], k === 2 ? reversed(arc(Z1)) : undefined);
        e(lo[k], hi[k], k === 2 || k === 3 ? straight(vertices[lo[k]], vertices[hi[k]]) : undefined);
    }
    const use = (a: number, b: number): BrepEdgeUse => {
        const i = edges.findIndex((x) => (x.from === a && x.to === b) || (x.from === b && x.to === a));
        return { edge: i, reversed: edges[i].from !== a };
    };
    const loop = (...vs: number[]): BrepEdgeUse[] => vs.map((v, i) => use(v, vs[(i + 1) % vs.length]));
    // u from P0 to R, v down the part from Z1 to Z0, over the file's knots.
    const controls: Vector3[] = [];
    const weights: number[] = [];
    const a1 = arc(Z1);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) {
        const p = a1.controls[i].clone();
        p.z = Z1 + ((Z0 - Z1) * j) / 3;
        controls.push(p);
        weights.push(a1.weights[i]);
    }
    const round: NurbsSurfaceBicubic = {
        degreeU: 3, degreeV: 3, uCount: 4, vCount: 4, controls, weights,
        knotsU: [0, 0, 0, 0, 1, 1, 1, 1], knotsV: [0.12, 0.12, 0.12, 0.12, 1.44, 1.44, 1.44, 1.44],
    };
    faces.push({ surface: { kind: 'planar' }, loops: [loop(...[...lo].reverse())] });
    faces.push({ surface: { kind: 'planar' }, loops: [loop(...hi)] });
    for (let k = 0; k < n; k++) {
        const k1 = (k + 1) % n;
        const surface: FaceSurface = k === 2 ? { kind: 'nurbs-surface-bicubic', surface: round } : { kind: 'planar' };
        faces.push({ surface, loops: [loop(lo[k], lo[k1], hi[k1], hi[k])] });
    }
    const mesh = new HalfEdgeMesh();
    const spec: BrepShellSpec = { vertices, edges, faces };
    const r = buildBrepShell(mesh, spec);
    if (isBrepShellRefusal(r)) throw new Error(r.detail);
    return mesh;
}

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

/** The end face (x = X) of a mesh. */
function endFace(m: HalfEdgeMesh): Face {
    const f = [...m.faces.values()].find((g) => !!flatFaceNormal(m, g)
        && m.getFaceVertices(g).every((v) => Math.abs(v.position.x - X) < 1e-12));
    if (!f) throw new Error('no end face');
    return f;
}

const roundOf = (m: HalfEdgeMesh): Face => [...m.faces.values()].find((f) => f.surface.kind === 'nurbs-surface-bicubic')!;

/**
 * A tangent contact up the rim as the march reported it on FTC 08: on the
 * rim, but covering only part of it and jumping at its end.
 */
function brokenRimContact(z0: number, z1: number): FaceFaceCurve {
    const at = (s: number) => new Vector3(X, RIM_Y, s < 1 ? z0 + (z1 - z0) * 0.01 * s : z1);
    return {
        form: { kind: 'plane-section' } as unknown as FaceFaceCurve['form'],
        point: at, uvA: () => [0, 0], uvB: () => [0, 0], tangent: true, closed: false, certified: false,
    };
}

const TOL = 1e-7;

describe('tangentContactAlongEdges — a tangent contact along a NURBS round\'s rim', () => {
    it('the fixture: a valid closed block whose round is a NURBS face', () => {
        const a = roundedBlock();
        expect(validateMesh(a, '+1', { expectClosed: true })).toEqual([]);
        expect(roundOf(a)).toBeDefined();
    });

    it('the cutter of the end face pushed in: both faces have the rim, so there is nothing to imprint', () => {
        const a = roundedBlock();
        const b = flatFacePrism(a, endFace(a), -0.02)!;
        const merged = new Map([...a.faces, ...b.faces]);
        const fc = brokenRimContact(0.0337, 0.0293);
        expect(tangentContactAlongEdges(fc, { mesh: a, face: roundOf(a) }, { mesh: b, face: endFace(b) }, merged, TOL)).toEqual([]);
    });

    it('a box on the end face that does not have the rim: the round\'s rim edge is imprinted on the box', () => {
        const a = roundedBlock();
        const zm0 = Z0 + 0.25 * (Z1 - Z0), zm1 = Z0 + 0.75 * (Z1 - Z0);
        const b = box(new Vector3(X - 0.02, 0.01, zm0), new Vector3(X, RIM_Y + 0.01, zm1));
        const merged = new Map([...a.faces, ...b.faces]);
        const onto = { mesh: b, face: endFace(b) };
        const r = tangentContactAlongEdges(brokenRimContact(zm0 + 0.002, zm1 - 0.002), { mesh: a, face: roundOf(a) }, onto, merged, TOL);
        expect(r).toHaveLength(1);
        const { curve } = r![0];
        expect(r![0].onto).toBe(onto);
        // The round's whole rim, exactly: its ends at Z0 and Z1 on the rim line.
        expect(curve.curve.type).toBe('rational-bezier-cubic');
        const ends = [curve.start, curve.end].map((p) => p.z).sort((x, y) => x - y);
        expect(ends[0]).toBeCloseTo(Z0, 12);
        expect(ends[1]).toBeCloseTo(Z1, 12);
        for (const p of [curve.start, curve.end]) { expect(p.x).toBeCloseTo(X, 12); expect(p.y).toBeCloseTo(RIM_Y, 12); }
    });

    it('a contact off every edge is left to the chart', () => {
        const a = roundedBlock();
        const b = box(new Vector3(X - 0.02, 0.01, Z0), new Vector3(X, RIM_Y, Z1));
        const merged = new Map([...a.faces, ...b.faces]);
        const off: FaceFaceCurve = { ...brokenRimContact(Z0, Z1), point: (s) => new Vector3(X, 0.03, Z0 + s * (Z1 - Z0)) };
        expect(tangentContactAlongEdges(off, { mesh: a, face: endFace(a) }, { mesh: b, face: endFace(b) }, merged, TOL)).toBeNull();
    });

    it('a "curve" that never leaves the round\'s corner is a point contact', () => {
        const p = new Vector3(X, RIM_Y, Z1);
        expect(isPointContact({ ...brokenRimContact(Z0, Z1), point: () => p.clone() }, TOL)).toBe(true);
        expect(isPointContact(brokenRimContact(Z0, Z1), TOL)).toBe(false);
    });
});

describe('imprintSolids — the end face\'s cutter against the rounded block', () => {
    it('imprints, both operands valid and closed', () => {
        const a = roundedBlock();
        const b = flatFacePrism(a, endFace(a), -0.02)!;
        const r = imprintSolids(a, b);
        if (r.kind !== 'imprinted') throw new Error(`refused: ${r.reason} — ${r.message}`);
        expect(validateMesh(r.a, '+1', { expectClosed: true })).toEqual([]);
        expect(validateMesh(r.b, '+1', { expectClosed: true })).toEqual([]);
        expect(classifyImprintedPieces(r).kind).not.toBe('refused');
    }, T);
});

describe('contactNearSurfaceEdges — a curve marched near a tangency, off the rim it stands for', () => {
    const zm0 = Z0 + 0.25 * (Z1 - Z0), zm1 = Z0 + 0.75 * (Z1 - Z0);
    /** The rim from zm0 to zm1, `off` inside the block (−x), as a march near the tangency leaves it. */
    const offRim = (off: number): FaceFaceCurve => ({
        ...brokenRimContact(zm0, zm1), certified: true, tangent: false,
        point: (s) => new Vector3(X - off, RIM_Y, zm0 + s * (zm1 - zm0)),
    });
    /** `short`: how far the box ends inside the rim, as a share of its length (past it where negative). */
    const setup = (short = 0.1) => {
        const a = roundedBlock();
        const b = box(new Vector3(X - 0.02, 0.01, Z0 + short * (Z1 - Z0)), new Vector3(X, RIM_Y + 0.01, Z1 - short * (Z1 - Z0)));
        return { a, b, merged: new Map([...a.faces, ...b.faces]), onto: { mesh: b, face: endFace(b) } };
    };
    const BAND = 1e-4;

    it('within the band: the round\'s rim (on the box\'s face within tol), exactly', () => {
        const { a, merged, onto } = setup();
        const fc = offRim(1e-6);
        expect(tangentContactAlongEdges(fc, { mesh: a, face: roundOf(a) }, onto, merged, TOL)).toBeNull();
        const r = contactNearSurfaceEdges(fc, { mesh: a, face: roundOf(a) }, onto, merged, TOL, BAND);
        expect(r).toHaveLength(1);
        expect(r![0].onto).toBe(onto);
        expect(r![0].curve.curve.type).toBe('rational-bezier-cubic');
        for (const p of [r![0].curve.start, r![0].curve.end]) { expect(p.x).toBeCloseTo(X, 12); expect(p.y).toBeCloseTo(RIM_Y, 12); }
    });

    it('past the band: left to the chart', () => {
        const { a, merged, onto } = setup();
        expect(contactNearSurfaceEdges(offRim(1e-3), { mesh: a, face: roundOf(a) }, onto, merged, TOL, BAND)).toBeNull();
    });

    it('on the rim within tol: the strict reading\'s, not this one\'s', () => {
        const { a, merged, onto } = setup();
        expect(contactNearSurfaceEdges(offRim(0), { mesh: a, face: roundOf(a) }, onto, merged, TOL, BAND)).toBeNull();
    });

    it.each([true, false])('on the rim within tol, both faces freeform (a trimmed patch: %s): the rim itself', (trimmed) => {
        // ABC 0007 00071608: a push's ruled wall along the edge two patches
        // of a thread's side share crossed each on its own chart, the two
        // ends apart, and the seam between them had no partner.
        const { a, merged, onto } = setup(-0.1);
        const round = roundOf(a), y0 = 0.01, y1 = RIM_Y + 0.01, k = (RIM_Y - y0) / (y1 - y0);
        // The box's side as a ruled wall, its rails bowed off x = X but at their ends and the rim: x − X = bow·t(t − k)(t − 1).
        const rails = onto.mesh.getFaceHalfEdges(onto.face).filter((h) => h.vertex.position.z === h.twin!.vertex.position.z);
        for (const h of rails) {
            const up = h.vertex.position.y > h.twin!.vertex.position.y, z = h.vertex.position.z;
            const controls = [0, k / 3, (k - 1) / 3, 0].map((c, i) => new Vector3(X + 0.02 * c, y0 + (y1 - y0) * i / 3, z));
            h.curve = h.twin!.curve = bez(up ? controls : controls.reverse(), [1, 1, 1, 1]);
        }
        if (trimmed) round.surface = { kind: 'trimmed-patch', patch: round.surface as NurbsSurfaceBicubicFaceSurface, reversed: false };
        onto.face.surface = { kind: 'ruled', railA: rails[0], railB: rails[1] };
        const r = contactNearSurfaceEdges(offRim(0), { mesh: a, face: round }, onto, merged, TOL, BAND);
        expect(r).toHaveLength(1);
        expect(r![0].onto).toBe(onto);
        for (const p of [r![0].curve.start, r![0].curve.end]) { expect(p.x).toBeCloseTo(X, 12); expect(p.y).toBeCloseTo(RIM_Y, 12); }
    });

    it('along a rim both faces have: nothing to cut, on the rim or off it within the band', () => {
        // ABC 00068453: a NURBS face and the push's cutter wall swept from
        // its edge meet along that edge, certified and not tangent, the
        // march 3e-6 off it at one end. The strict reading came first and
        // left such a curve to the chart, which no imprint could cut.
        const a = roundedBlock();
        const b = flatFacePrism(a, endFace(a), -0.02)!;
        const merged = new Map([...a.faces, ...b.faces]);
        for (const off of [0, 1e-6]) {
            expect(contactNearSurfaceEdges(offRim(off), { mesh: a, face: roundOf(a) }, { mesh: b, face: endFace(b) }, merged, TOL, BAND)).toEqual([]);
        }
    });
});

describe('contactNearSurfaceEdges — a crossing of its own beside the rim, not its contact', () => {
    // ABC 00066093: a plane through two rulings of a fillet, the rim and one
    // a band's width from it. The faces cross at both, a sagitta apart
    // between them; the ruling is a cut of its own, not the rim misplaced.
    const THETA = 0.03; // the chord from the rim, R·θ = 9e-5, inside the band
    const ruling = { x: CENTER.x + RADIUS * Math.cos(THETA), y: CENTER.y + RADIUS * Math.sin(THETA) };
    /** A box whose face x′ = 0 is the plane through the rim and the ruling at THETA. */
    const tiltedBox = (): HalfEdgeMesh => {
        const m = box(new Vector3(0, -0.01, Z0 + 0.1 * (Z1 - Z0)), new Vector3(0.01, 0.01, Z0 + 0.9 * (Z1 - Z0)));
        const u = new Vector3(ruling.x - X, ruling.y - RIM_Y, 0).normalize();
        const n = new Vector3(u.y, -u.x, 0); // +x side, off the block
        for (const v of m.vertices.values()) {
            const { x, y, z } = v.position;
            v.position.set(X + n.x * x + u.x * y, RIM_Y + n.y * x + u.y * y, z);
        }
        return m;
    };
    const planeFace = (m: HalfEdgeMesh, at: Vector3): Face => [...m.faces.values()].find((f) => {
        const nrm = flatFaceNormal(m, f);
        return !!nrm && m.getFaceVertices(f).every((v) => Math.abs(v.position.clone().sub(at).dot(nrm)) < 1e-12);
    })!;
    const zm0 = Z0 + 0.25 * (Z1 - Z0), zm1 = Z0 + 0.75 * (Z1 - Z0);
    const crossing: FaceFaceCurve = {
        ...brokenRimContact(zm0, zm1), certified: true, tangent: false,
        point: (s) => new Vector3(ruling.x, ruling.y, zm0 + s * (zm1 - zm0)),
    };

    it('is left to be cut where it lies', () => {
        const a = roundedBlock();
        const b = tiltedBox();
        const onto = { mesh: b, face: planeFace(b, new Vector3(X, RIM_Y, Z0)) };
        expect(onto.face).toBeDefined();
        const merged = new Map([...a.faces, ...b.faces]);
        expect(contactNearSurfaceEdges(crossing, { mesh: a, face: roundOf(a) }, onto, merged, TOL, 1e-4)).toBeNull();
    });
});
