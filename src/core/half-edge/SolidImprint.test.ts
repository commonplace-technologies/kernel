/**
 * ADR-118 slice 2 — the imprint of two closed solids against each other
 * (`imprintSolids`) and the classification of the pieces it leaves
 * (`classifyImprintedPieces`).
 *
 * Every fixture checks: both cut operands pass `validateMesh` as closed
 * shells; the partner map is complete (every edge of A lying on B's
 * boundary has exactly one partner edge of B through the same points
 * along the same curve, and the other way round); and every piece's
 * classification matches the closed form of the other solid at the
 * piece's sample point.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type HalfEdge } from './HalfEdgeMesh';
import { validateMesh } from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';
import { loadCurveIntersectionSolver } from '../math/CurveIntersection';
import { loadFaceIntersectionSolver } from '../math/FaceIntersection';
import { sampleHalfEdgeUniform } from './EdgeTessellation';
import { classifyImprintedPieces, imprintSolids, type SolidImprintResult } from './SolidImprint';
import type { SolidSide } from './ExactSolidClassify';
import { cylinder, placed, sphere } from './RevolvedSolids.testutil';

beforeAll(async () => {
    await Promise.all([
        loadDevelopedArcEvaluator(), loadHostPatchImpl(), loadCurveIntersectionSolver(), loadFaceIntersectionSolver(),
    ]);
});

/** Patch walls are slow under load. */
const T = 120_000;

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);

function box(min: Vector3, max: Vector3): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    return mesh;
}

/** The closed form of a solid: where a point lies, `on` within `band` of its boundary. */
type ClosedForm = (p: Vector3, band: number) => SolidSide;

const boxForm = (min: Vector3, max: Vector3): ClosedForm => (p, band) => {
    const d = Math.max(min.x - p.x, p.x - max.x, min.y - p.y, p.y - max.y, min.z - p.z, p.z - max.z);
    return Math.abs(d) <= band ? 'on' : d < 0 ? 'in' : 'out';
};

/** A right cylinder about the axis through `c` along unit `axis`, radius `r`, axial extent `[h0, h1]` from `c`. */
const cylinderForm = (c: Vector3, axis: Vector3, r: number, h0: number, h1: number): ClosedForm => (p, band) => {
    const d = p.clone().sub(c);
    const t = d.dot(axis);
    const rho = d.addScaledVector(axis, -t).length();
    const dist = Math.max(rho - r, h0 - t, t - h1);
    return Math.abs(dist) <= band ? 'on' : dist < 0 ? 'in' : 'out';
};

const sphereForm = (c: Vector3, r: number): ClosedForm => (p, band) => {
    const dist = p.distanceTo(c) - r;
    return Math.abs(dist) <= band ? 'on' : dist < 0 ? 'in' : 'out';
};

type Imprinted = Extract<SolidImprintResult, { kind: 'imprinted' }>;

function imprinted(r: SolidImprintResult): Imprinted {
    if (r.kind !== 'imprinted') throw new Error(`refused: ${r.reason} — ${r.message}`);
    return r;
}

/** One half-edge per edge. */
function edgesOf(mesh: HalfEdgeMesh): HalfEdge[] {
    const seen = new Set<HalfEdge>();
    const out: HalfEdge[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (seen.has(h)) continue;
        seen.add(h);
        if (h.twin) seen.add(h.twin);
        out.push(h);
    }
    return out;
}

/** Is every point of the edge on the closed form's boundary? */
const edgeOn = (mesh: HalfEdgeMesh, h: HalfEdge, form: ClosedForm, band: number): boolean =>
    sampleHalfEdgeUniform(h, 9, mesh).every((p) => form(p, band) === 'on');

/**
 * Both operands valid; the partner map complete against the closed
 * forms; the pieces classified as the closed forms say. Returns the
 * classifications, for the fixture's own counts.
 */
function check(r: Imprinted, formA: ClosedForm, formB: ClosedForm) {
    expect(validateMesh(r.a, '+1', { expectClosed: true })).toEqual([]);
    expect(validateMesh(r.b, '+1', { expectClosed: true })).toEqual([]);
    const band = 1e-6;
    // Every edge of A on B's boundary is partnered, and only those.
    const seamA = edgesOf(r.a).filter((h) => edgeOn(r.a, h, formB, band));
    const seamB = edgesOf(r.b).filter((h) => edgeOn(r.b, h, formA, band));
    expect(r.partners.length).toBe(seamA.length);
    expect(r.partners.length).toBe(seamB.length);
    const inA = new Set(r.partners.flatMap((p) => [p.a, p.a.twin]));
    const inB = new Set(r.partners.flatMap((p) => [p.b, p.b.twin]));
    for (const h of seamA) expect(inA.has(h)).toBe(true);
    for (const h of seamB) expect(inB.has(h)).toBe(true);
    for (const p of r.partners) {
        expect(r.partnerOf(p.a)).toBe(p.b);
        expect(r.partnerOf(p.b)).toBe(p.a);
        // The same curve: each side's points lie on both closed forms, and
        // the two edges sample to the same point set.
        const pa = sampleHalfEdgeUniform(p.a, 17, r.a);
        const pb = sampleHalfEdgeUniform(p.b, 17, r.b);
        const ends = [pa[0], pa[16]];
        const endsB = [pb[0], pb[16]];
        const same = (ends[0].distanceTo(endsB[0]) < band && ends[1].distanceTo(endsB[1]) < band)
            || (ends[0].distanceTo(endsB[1]) < band && ends[1].distanceTo(endsB[0]) < band);
        expect(same).toBe(true);
        for (const q of [...pa, ...pb]) {
            expect(formA(q, band)).toBe('on');
            expect(formB(q, band)).toBe('on');
        }
        const nearest = (q: Vector3, pts: Vector3[]) => Math.min(...pts.map((x) => x.distanceTo(q)));
        const densB = sampleHalfEdgeUniform(p.b, 257, r.b);
        for (const q of pa) expect(nearest(q, densB)).toBeLessThan(0.02);
    }
    const c = classifyImprintedPieces(r);
    if (c.kind === 'refused') throw new Error(`classify refused: ${c.reason} — ${c.message}`);
    expect(c.a.length).toBe(r.a.faces.size);
    expect(c.b.length).toBe(r.b.faces.size);
    for (const pc of c.a) expect(pc.side).toBe(formB(pc.point, band));
    for (const pc of c.b) expect(pc.side).toBe(formA(pc.point, band));
    const count = (xs: typeof c.a) => ({
        in: xs.filter((x) => x.side === 'in').length,
        out: xs.filter((x) => x.side === 'out').length,
        same: xs.filter((x) => x.sense === 'same').length,
        opposed: xs.filter((x) => x.sense === 'opposed').length,
    });
    return { a: count(c.a), b: count(c.b), classified: c };
}

describe('imprintSolids — two boxes', () => {
    it('two overlapping cubes in general position: cut along the six crossing lines each', () => {
        const minA = v(0, 0, 0), maxA = v(2, 2, 2);
        const minB = v(1, 0.7, 0.6), maxB = v(3.1, 2.9, 2.8);
        const A = box(minA, maxA), B = box(minB, maxB);
        const r = imprinted(imprintSolids(A, B));
        // The operands passed in are untouched.
        expect(A.faces.size).toBe(6);
        expect(B.faces.size).toBe(6);
        const k = check(r, boxForm(minA, maxA), boxForm(minB, maxB));
        // A's corner inside B: three faces of A each cut once; likewise B.
        expect(r.a.faces.size).toBe(9);
        expect(r.b.faces.size).toBe(9);
        expect(r.partners.length).toBe(6);
        expect(k.a).toEqual({ in: 3, out: 6, same: 0, opposed: 0 });
        expect(k.b).toEqual({ in: 3, out: 6, same: 0, opposed: 0 });
    }, T);

    it('two overlapping cubes sharing a coplanar face plane: the overlap is a piece of each, same-facing', () => {
        const minA = v(0, 0, 0), maxA = v(2, 2, 2);
        const minB = v(1, 0.5, 0.7), maxB = v(3, 3, 2);
        const A = box(minA, maxA), B = box(minB, maxB);
        const r = imprinted(imprintSolids(A, B));
        const k = check(r, boxForm(minA, maxA), boxForm(minB, maxB));
        // The top faces overlap (one pair on one plane); B's top gets A's
        // outline across it, A's top B's corner.
        expect(r.stats.overlaps).toBe(1);
        expect(r.partners.length).toBe(8);
        expect(k.a.same).toBe(1);
        expect(k.b.same).toBe(1);
        expect(k.a.opposed + k.b.opposed).toBe(0);
    }, T);

    it('a box whose face is coincident with part of another box\'s face: opposed, an island in the larger face', () => {
        const minA = v(0, 0, 0), maxA = v(2, 2, 2);
        const minB = v(2, 0.5, 0.4), maxB = v(3, 1.5, 1.3);
        const A = box(minA, maxA), B = box(minB, maxB);
        const r = imprinted(imprintSolids(A, B));
        const k = check(r, boxForm(minA, maxA), boxForm(minB, maxB));
        // A's face x = 2 holds B's face as an island: seven faces.
        expect(r.a.faces.size).toBe(7);
        expect(r.b.faces.size).toBe(6);
        expect(r.partners.length).toBe(4);
        expect(k.a).toEqual({ in: 0, out: 6, same: 0, opposed: 1 });
        expect(k.b).toEqual({ in: 0, out: 5, same: 0, opposed: 1 });
    }, T);

    it('two boxes coincident face to face, whole faces matching: four partners, opposed', () => {
        const minA = v(0, 0, 0), maxA = v(2, 2, 2);
        const minB = v(2, 0, 0), maxB = v(3, 2, 2);
        const A = box(minA, maxA), B = box(minB, maxB);
        const r = imprinted(imprintSolids(A, B));
        const k = check(r, boxForm(minA, maxA), boxForm(minB, maxB));
        expect(r.partners.length).toBe(4);
        expect(k.a.opposed).toBe(1);
        expect(k.b.opposed).toBe(1);
    }, T);
    it('a shared face beside a gap narrower than the step off it: same-facing (DeepCAD 0095)', () => {
        // A is two blocks a thousandth apart; B sits in the first against
        // the gap. Stepping half the piece's clearance off the shared face
        // crosses the gap into the second block, where A reads `in` and B
        // `out`: the sense must not be read from such a step.
        const g = 1e-3;
        const minA = v(0, 0, 0), maxA = v(2, 2, 2);
        const minA2 = v(2 + g, 0, 0), maxA2 = v(4, 2, 2);
        const minB = v(1, 0.5, 0.4), maxB = v(2, 1.5, 1.3);
        const A = box(minA, maxA);
        addCuboidShell(A, { min: minA2, max: maxA2 });
        const formA: ClosedForm = (p, band) => {
            const s1 = boxForm(minA, maxA)(p, band), s2 = boxForm(minA2, maxA2)(p, band);
            return s1 === 'in' || s2 === 'in' ? 'in' : s1 === 'on' || s2 === 'on' ? 'on' : 'out';
        };
        const r = imprinted(imprintSolids(A, box(minB, maxB)));
        const k = check(r, formA, boxForm(minB, maxB));
        expect(k.a.same).toBe(1);
        expect(k.b.same).toBe(1);
        expect(k.a.opposed + k.b.opposed).toBe(0);
    }, T);
});

describe('imprintSolids — apart', () => {
    it('two boxes apart: nothing cut, no partners, every piece out', () => {
        const minA = v(0, 0, 0), maxA = v(1, 1, 1);
        const minB = v(3, 0.2, 0.1), maxB = v(4, 1.2, 1.3);
        const r = imprinted(imprintSolids(box(minA, maxA), box(minB, maxB)));
        expect(r.stats.pairs).toBe(0);
        expect(r.partners).toEqual([]);
        const k = check(r, boxForm(minA, maxA), boxForm(minB, maxB));
        expect(k.a.out).toBe(6);
        expect(k.b.out).toBe(6);
    }, T);
});

describe('imprintSolids — curved walls', () => {
    it('a cylinder through a box: two circles, each on the box and on the wall', () => {
        const minA = v(-1, -0.9, 0), maxA = v(1.1, 1, 2);
        const A = box(minA, maxA);
        const B = placed(cylinder(0.5, 4), { translate: v(0.07, 0.03, -1) });
        const r = imprinted(imprintSolids(A, B));
        const k = check(r, boxForm(minA, maxA), cylinderForm(v(0.07, 0.03, -1), v(0, 0, 1), 0.5, 0, 4));
        // Each circle is an island in a cap of the box, cut where the wall's
        // four quarters meet it: eight partners, the box's two discs inside.
        expect(r.a.faces.size).toBe(8);
        expect(r.partners.length).toBe(8);
        expect(k.a.in).toBe(2);
        expect(k.b.in).toBe(4);
        expect(k.b.out).toBeGreaterThan(0);
    }, T);

    it('a sphere (eight patches) through a box: arcs across the patch seams', () => {
        const minA = v(-0.45, -0.4, 0.1), maxA = v(0.55, 0.6, 2);
        const A = box(minA, maxA);
        const B = sphere(1);
        const r = imprinted(imprintSolids(A, B));
        const k = check(r, boxForm(minA, maxA), sphereForm(v(0, 0, 0), 1));
        // Four side faces each cut by an arc across a meridian seam: eight
        // partners, each a circle arc in closed form (a plane's section of a
        // sphere, `SphereTorusForm.ts`); four upper patches cut.
        expect(r.partners.length).toBe(8);
        expect(r.partners.every((p) => p.curve.type === 'arc')).toBe(true);
        expect(r.b.faces.size).toBe(12);
        expect(k.a.in).toBe(5);
        expect(k.b.in).toBe(4);
    }, T);

    it('two crossing cylinders', () => {
        const A = placed(cylinder(0.6, 4), { translate: v(0, 0, -2) });
        const B = placed(cylinder(0.45, 4), { rotateY: Math.PI / 2, translate: v(-2, 0.05, 0.02) });
        const r = imprinted(imprintSolids(A, B));
        const k = check(r,
            cylinderForm(v(0, 0, -2), v(0, 0, 1), 0.6, 0, 4),
            cylinderForm(v(-2, 0.05, 0.02), v(1, 0, 0), 0.45, 0, 4));
        // Two loops where B enters and leaves A, each cut where either
        // wall's quarters meet: `surface-intersection` partners.
        expect(r.partners.length).toBe(12);
        expect(r.partners.every((p) => p.curve.type === 'surface-intersection')).toBe(true);
        expect(k.a.in).toBeGreaterThan(0);
        expect(k.b.in).toBeGreaterThan(0);
    }, T);
});
