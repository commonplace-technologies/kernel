/**
 * ADR-118 slice 3 — the exact Boolean (`exactBoolean`): select, sew, heal
 * and validate.
 *
 * Each fixture runs union, intersection and difference (A − B) on one
 * imprint (`prepareExactBoolean`, then `sewExactBoolean` per operation),
 * and checks: the result passes `validateMesh` as a closed solid; its
 * volume matches the closed form (or a fine numerical integral of it);
 * every flat face lies on one of the operands' planes (nothing curved
 * came back as facets) and every curved face kept a curved kind; and the
 * result survives a save and reload (`meshToJSON` / `meshFromJSON`)
 * valid, with the same faces and volume.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { computeSignedVolume, validateMesh } from '../half-edge/MeshValidator';
import { meshFromJSON, meshToJSON } from '../half-edge/HalfEdgeMeshIO';
import { addCuboidShell, addPolygonPrismShell } from '../half-edge/CuboidBuilder';
import { loadDevelopedArcEvaluator } from '../half-edge/DevelopedArcCore';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { cylinder, placed, sphere } from '../half-edge/RevolvedSolids.testutil';
import { TOLERANCES } from '../math/KernelTolerances';
import { turnInsideOut } from '../half-edge/MirrorPlacement';
import { isDetachedWire } from '../half-edge/VertexRing';
import { sampleHalfEdgeUniform } from '../half-edge/EdgeTessellation';
import type { BooleanOp } from './Recombine';
import {
    exactBoolean, prepareExactBoolean, sewExactBoolean,
    type ExactBooleanResult, type PreparedExactBoolean,
} from './ExactBoolean';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(),
    ]);
});

/** Patch walls are slow under load. */
const T = 300_000;

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

/** A plane `n · p = d`. */
type Plane = { n: Vector3; d: number };

const boxPlanes = (min: Vector3, max: Vector3): Plane[] => [
    { n: v(1, 0, 0), d: min.x }, { n: v(1, 0, 0), d: max.x },
    { n: v(0, 1, 0), d: min.y }, { n: v(0, 1, 0), d: max.y },
    { n: v(0, 0, 1), d: min.z }, { n: v(0, 0, 1), d: max.z },
];

/** Midpoint rule over `[a, b]` in `n` steps. */
function integrate(f: (x: number) => number, a: number, b: number, n: number): number {
    const h = (b - a) / n;
    let s = 0;
    for (let i = 0; i < n; i++) s += f(a + (i + 0.5) * h);
    return s * h;
}

const OPS: readonly BooleanOp[] = ['union', 'intersection', 'difference'];

interface Fixture {
    name: string;
    make: () => { A: HalfEdgeMesh; B: HalfEdgeMesh };
    /** Closed-form volumes; `null` where the operation is empty. */
    volume: Record<BooleanOp, number | null>;
    /** The operands' flat faces: every flat face of a result lies on one. */
    planes: Plane[];
    /** Whether an operand is curved (the result keeps curved faces). */
    curved: boolean;
    /** Relative volume tolerance against the closed form. */
    volumeRel: number;
    /** The operands' closed forms: a distance, zero on the boundary. */
    forms: [Form, Form];
}

/** A solid's closed form: negative inside, zero on its boundary, positive outside. */
type Form = (p: Vector3) => number;

const boxForm = (min: Vector3, max: Vector3): Form => (p) =>
    Math.max(min.x - p.x, p.x - max.x, min.y - p.y, p.y - max.y, min.z - p.z, p.z - max.z);

/** A right cylinder about the axis through `c` along unit `axis`, radius `r`, axial extent `[0, h]` from `c`. */
const cylinderForm = (c: Vector3, axis: Vector3, r: number, h: number): Form => (p) => {
    const d = p.clone().sub(c);
    const t = d.dot(axis);
    const rho = d.addScaledVector(axis, -t).length();
    return Math.max(rho - r, -t, t - h);
};

const sphereForm = (c: Vector3, r: number): Form => (p) => p.distanceTo(c) - r;

/** The volume test's tolerance on a polyhedral result: rounding only. */
const EXACT_REL = TOLERANCES.solidClassifyRel;
/**
 * On a curved result: the volume of a curved shell is measured on its
 * tessellation (`computeSignedVolume`), whose chords cost up to about a
 * percent on these radii. That the result's curves are exact is checked
 * point by point instead (`checkResult`).
 */
const CURVED_REL = 1e-2;
/** How far a point of the result may be from an operand's boundary. */
const ON_BAND = TOLERANCES.solidClassifyRel * 10;

const FIXTURES: Fixture[] = [];

{
    const minA = v(0, 0, 0), maxA = v(2, 2, 2);
    const minB = v(1, 0.7, 0.6), maxB = v(3.1, 2.9, 2.8);
    const vA = 8, vB = 2.1 * 2.2 * 2.2, vAB = 1 * 1.3 * 1.4;
    FIXTURES.push({
        name: 'two overlapping cubes in general position',
        make: () => ({ A: box(minA, maxA), B: box(minB, maxB) }),
        volume: { union: vA + vB - vAB, intersection: vAB, difference: vA - vAB },
        planes: [...boxPlanes(minA, maxA), ...boxPlanes(minB, maxB)],
        curved: false,
        volumeRel: EXACT_REL,
        forms: [boxForm(minA, maxA), boxForm(minB, maxB)],
    });
}
{
    const minA = v(0, 0, 0), maxA = v(2, 2, 2);
    const minB = v(1, 0.5, 0.7), maxB = v(3, 3, 2);
    const vA = 8, vB = 2 * 2.5 * 1.3, vAB = 1 * 1.5 * 1.3;
    FIXTURES.push({
        name: 'two cubes sharing a coplanar face plane (tops overlap, same-facing)',
        make: () => ({ A: box(minA, maxA), B: box(minB, maxB) }),
        volume: { union: vA + vB - vAB, intersection: vAB, difference: vA - vAB },
        planes: [...boxPlanes(minA, maxA), ...boxPlanes(minB, maxB)],
        curved: false,
        volumeRel: EXACT_REL,
        forms: [boxForm(minA, maxA), boxForm(minB, maxB)],
    });
}
{
    const minA = v(0, 0, 0), maxA = v(2, 2, 2);
    const minB = v(2, 0, 0), maxB = v(3, 2, 2);
    FIXTURES.push({
        name: 'two cubes coincident face to face (opposed)',
        make: () => ({ A: box(minA, maxA), B: box(minB, maxB) }),
        volume: { union: 12, intersection: null, difference: 8 },
        planes: [...boxPlanes(minA, maxA), ...boxPlanes(minB, maxB)],
        curved: false,
        volumeRel: EXACT_REL,
        forms: [boxForm(minA, maxA), boxForm(minB, maxB)],
    });
}
{
    const minA = v(-1, -0.9, 0), maxA = v(1.1, 1, 2);
    const vA = 2.1 * 1.9 * 2, r = 0.5;
    FIXTURES.push({
        name: 'a cylinder through a box (a drilled box)',
        make: () => ({ A: box(minA, maxA), B: placed(cylinder(r, 4), { translate: v(0.07, 0.03, -1) }) }),
        volume: { union: vA + Math.PI * r * r * 2, intersection: Math.PI * r * r * 2, difference: vA - Math.PI * r * r * 2 },
        planes: [...boxPlanes(minA, maxA), { n: v(0, 0, 1), d: -1 }, { n: v(0, 0, 1), d: 3 }],
        curved: true,
        volumeRel: CURVED_REL,
        forms: [boxForm(minA, maxA), cylinderForm(v(0.07, 0.03, -1), v(0, 0, 1), r, 4)],
    });
}
{
    const minA = v(-0.45, -0.4, 0.1), maxA = v(0.55, 0.6, 2);
    const vA = 1 * 1 * 1.9, vB = (4 / 3) * Math.PI;
    // The box's cross-section lies well inside the unit circle, and the
    // sphere's cap over it well under z = 2: the overlap is the cap above
    // z = 0.1 over the section.
    const vAB = integrate((x) => integrate((y) => Math.sqrt(1 - x * x - y * y) - 0.1, -0.4, 0.6, 400), -0.45, 0.55, 400);
    FIXTURES.push({
        name: 'a sphere (eight patches) through a box',
        make: () => ({ A: box(minA, maxA), B: sphere(1) }),
        volume: { union: vA + vB - vAB, intersection: vAB, difference: vA - vAB },
        planes: boxPlanes(minA, maxA),
        curved: true,
        volumeRel: CURVED_REL,
        forms: [boxForm(minA, maxA), sphereForm(v(0, 0, 0), 1)],
    });
}
{
    const rA = 0.6, rB = 0.45, dy = 0.05, dz = 0.02;
    const vA = Math.PI * rA * rA * 4, vB = Math.PI * rB * rB * 4;
    // B pierces A: each line of B along x is inside A for |x| ≤ √(rA² − y²).
    const vAB = integrate((y) => 2 * Math.sqrt(rA * rA - y * y) * 2 * Math.sqrt(Math.max(0, rB * rB - (y - dy) * (y - dy))),
        dy - rB, dy + rB, 200_000);
    FIXTURES.push({
        name: 'two crossing cylinders',
        make: () => ({
            A: placed(cylinder(rA, 4), { translate: v(0, 0, -2) }),
            B: placed(cylinder(rB, 4), { rotateY: Math.PI / 2, translate: v(-2, dy, dz) }),
        }),
        volume: { union: vA + vB - vAB, intersection: vAB, difference: vA - vAB },
        planes: [{ n: v(0, 0, 1), d: -2 }, { n: v(0, 0, 1), d: 2 }, { n: v(1, 0, 0), d: -2 }, { n: v(1, 0, 0), d: 2 }],
        curved: true,
        volumeRel: CURVED_REL,
        forms: [cylinderForm(v(0, 0, -2), v(0, 0, 1), rA, 4), cylinderForm(v(-2, dy, dz), v(1, 0, 0), rB, 4)],
    });
}

const CURVED_KINDS = new Set(['ruled', 'developable-bezier', 'trimmed-rail', 'rational-bezier-bicubic-patch', 'nurbs-surface-bicubic', 'trimmed-patch']);

/** The result, or the refusal thrown as a test failure. */
function exact(r: ExactBooleanResult): Extract<ExactBooleanResult, { kind: 'exact' }> {
    if (r.kind !== 'exact') throw new Error(`refused at ${r.stage}: ${r.reason} — ${r.message}`);
    return r;
}

function checkResult(fx: Fixture, op: BooleanOp, r: Extract<ExactBooleanResult, { kind: 'exact' }>): void {
    const mesh = r.mesh;
    expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    const want = fx.volume[op]!;
    expect(Math.abs(r.volume - want) / want).toBeLessThan(fx.volumeRel);
    // Flat faces lie on the operands' planes; curved ones keep a curved kind.
    const band = ON_BAND;
    let curvedFaces = 0;
    for (const f of mesh.faces.values()) {
        if (f.surface.kind !== 'planar') {
            expect(CURVED_KINDS.has(f.surface.kind)).toBe(true);
            curvedFaces++;
            continue;
        }
        const pts = mesh.getFaceVertices(f).map((x) => x.position);
        const on = fx.planes.some((pl) => pts.every((p) => Math.abs(pl.n.dot(p) - pl.d) <= band));
        expect(on).toBe(true);
    }
    if (fx.curved) expect(curvedFaces).toBeGreaterThan(0);
    // Exact: every point of every edge lies on an operand's boundary (a
    // chord across a curved wall would leave it), and inside or on the
    // other.
    const [fa, fb] = fx.forms;
    for (const h of mesh.halfEdges.values()) {
        for (const q of sampleHalfEdgeUniform(h, 9, mesh)) {
            const da = fa(q), db = fb(q);
            expect(Math.min(Math.abs(da), Math.abs(db))).toBeLessThan(ON_BAND);
        }
    }
    // Saved and loaded again: still valid, the same faces and volume.
    const back = new HalfEdgeMesh();
    meshFromJSON(back, meshToJSON(mesh));
    expect(validateMesh(back, '+1', { expectClosed: true })).toEqual([]);
    expect(back.faces.size).toBe(mesh.faces.size);
    expect(Math.abs(computeSignedVolume(back) - r.volume)).toBeLessThanOrEqual(fx.volumeRel * want);
}

for (const fx of FIXTURES) {
    describe(`exactBoolean — ${fx.name}`, () => {
        let prepared: PreparedExactBoolean | null = null;
        const prepare = (): PreparedExactBoolean => {
            if (prepared) return prepared;
            const { A, B } = fx.make();
            const p = prepareExactBoolean(A, B);
            if ('kind' in p) throw new Error(`refused at ${p.stage}: ${p.reason} — ${p.message}`);
            prepared = p;
            return p;
        };
        for (const op of OPS) {
            it(op, () => {
                const p = prepare();
                const r = sewExactBoolean(p, op);
                if (fx.volume[op] === null) {
                    expect(r.kind).toBe('refused');
                    if (r.kind === 'refused') expect([r.stage, r.reason]).toEqual(['select', 'empty-result']);
                    return;
                }
                checkResult(fx, op, exact(r));
            }, T);
        }
    });
}

describe('exactBoolean — shapes of the results', () => {
    it('the face-to-face union heals into one box: six faces, eight corners', () => {
        const r = exact(exactBoolean(box(v(0, 0, 0), v(2, 2, 2)), box(v(2, 0, 0), v(3, 2, 2)), 'union'));
        expect(r.mesh.faces.size).toBe(6);
        expect(r.mesh.vertices.size).toBe(8);
        expect(r.stats.healed).toBe(4);
    }, T);

    it('the coplanar union\'s top is one face', () => {
        const r = exact(exactBoolean(box(v(0, 0, 0), v(2, 2, 2)), box(v(1, 0.5, 0.7), v(3, 3, 2)), 'union'));
        const tops = [...r.mesh.faces.values()].filter((f) => r.mesh.getFaceVertices(f).every((x) => Math.abs(x.position.z - 2) < ON_BAND));
        expect(tops.length).toBe(1);
    }, T);

    it('the drilled box keeps an exact hole: arcs around it, the wall curved', () => {
        const A = box(v(-1, -0.9, 0), v(1.1, 1, 2));
        const B = placed(cylinder(0.5, 4), { translate: v(0.07, 0.03, -1) });
        const r = exact(exactBoolean(A, B, 'difference'));
        // The box's two caps each hold a hole of four arcs; the hole's wall
        // is four curved pieces (`trimmed-rail`) on the cylinder.
        const caps = [...r.mesh.faces.values()].filter((f) => f.innerLoops.length === 1);
        expect(caps.length).toBe(2);
        for (const f of caps) {
            const hole = r.mesh.getFaceHalfEdges(f, 0);
            expect(hole.length).toBe(4);
            for (const h of hole) expect(h.curve.type).toBe('arc');
        }
        const walls = [...r.mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail');
        expect(walls.length).toBe(4);
        expect(r.mesh.faces.size).toBe(10);
    }, T);

    it('turnInsideOut turns a cylinder (rail walls) and a sphere (patches) over where they stand', () => {
        for (const m of [cylinder(0.5, 2), sphere(1)]) {
            const before = computeSignedVolume(m);
            expect(turnInsideOut(m)).toBeNull();
            expect(validateMesh(m, '-1', { expectClosed: true })).toEqual([]);
            expect(computeSignedVolume(m)).toBeCloseTo(-before, 9);
        }
    }, T);

    it('turnInsideOut turns a box with a wire through it, corner to corner, and keeps the wire', () => {
        const m = box(v(0, 0, 0), v(1, 2, 3));
        const wire = m.makeFaceEdge(m.findVertexAt(v(0, 0, 0), 1e-9)!, m.findVertexAt(v(1, 2, 3), 1e-9)!);
        expect(isDetachedWire(wire)).toBe(true);
        // The wire's edge is one more than a closed shell's count: only the Euler–Poincaré check reads it.
        const issues = (sign: '+1' | '-1') => validateMesh(m, sign, { expectClosed: true }).filter((e) => !e.includes('Euler'));
        expect(issues('+1')).toEqual([]);
        expect(turnInsideOut(m)).toBeNull();
        expect(isDetachedWire(wire)).toBe(true);
        expect(issues('-1')).toEqual([]);
        expect(computeSignedVolume(m)).toBeCloseTo(-6, 9);
    });

    it('turnInsideOut refuses a wire with a loose end: an outline the imprint left unfinished (ABC 62345, a strip 1e-8 thick)', () => {
        const m = box(v(0, 0, 0), v(1, 2, 3));
        const { edge } = m.makeEdgeVertex(m.findVertexAt(v(0, 0, 0), 1e-9)!, v(0.5, 1, 1.5));
        expect(isDetachedWire(edge)).toBe(true);
        expect(turnInsideOut(m)).toBe('open');
    });

    it('never throws: an empty operand is refused by name', () => {
        const r = exactBoolean(new HalfEdgeMesh(), box(v(0, 0, 0), v(1, 1, 1)), 'union');
        expect(r.kind).toBe('refused');
        if (r.kind === 'refused') expect([r.stage, r.reason]).toEqual(['input', 'empty-operand']);
    });

    it('two boxes apart: the union is both, the intersection empty, the difference A', () => {
        const A = box(v(0, 0, 0), v(1, 1, 1));
        const B = box(v(3, 0.2, 0.1), v(4, 1.2, 1.3));
        const p = prepareExactBoolean(A, B);
        if ('kind' in p) throw new Error(p.message);
        const u = exact(sewExactBoolean(p, 'union'));
        expect(u.mesh.faces.size).toBe(12);
        expect(u.volume).toBeCloseTo(1 + 1.2, 9);
        const i = sewExactBoolean(p, 'intersection');
        expect(i.kind === 'refused' && i.reason).toBe('empty-result');
        const d = exact(sewExactBoolean(p, 'difference'));
        expect(d.volume).toBeCloseTo(1, 9);
    }, T);
});

describe('the seam heal keeps walls of different planes apart (DeepCAD 0057)', () => {
    it('a rectangle and a triangle sharing an edge, walls 0.28° apart, union to their exact volume', () => {
        const [x0, x1, x2, y0, y1, y2] = [-0.0617005, 0.01555053, 0.06621517, -0.07537253, -0.0347405, -0.07562335];
        const depth = 0.0762;
        const prism = (c: number[][]) => {
            const m = new HalfEdgeMesh();
            addPolygonPrismShell(m, c.map(([x, y]) => new Vector3(x, y, 0)), depth);
            return m;
        };
        const r = exactBoolean(prism([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]), prism([[x1, y0], [x2, y2], [x1, y1]]), 'union');
        expect(r.kind).toBe('exact');
        if (r.kind !== 'exact') return;
        const want = ((x1 - x0) * (y1 - y0) + ((x2 - x1) * (y1 - y0)) / 2) * depth;
        expect(Math.abs(computeSignedVolume(r.mesh) - want) / want).toBeLessThan(1e-9);
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        expect(r.mesh.faces.size).toBe(7);
    });
});
