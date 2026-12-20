/**
 * ADR-107 — the flat pattern of an elliptic wall.
 *
 * A cylinder over an ellipse (a right cylinder scaled unevenly across its
 * axis, or any affine image of a right cylinder: an oblique elliptic one)
 * has one ruling vector, so it unrolls exactly by the arc length of its
 * perpendicular section (`ConicCylinderDevelopment`). An elliptic frustum
 * is a general cone and still unrolls by the torsal quadrature table.
 *
 * Ground truth never comes from the kernel's own evaluators. The wall is
 * built as the image of a right cylinder under a known affine map `L`, so
 * its rail is the ellipse `L·(R e₁), L·(R e₂)` and its ruling `L·(H n)`;
 * semi-axes come from the eigenvalues of a 2×2 Gram matrix, and every
 * perimeter from Adlaj's arithmetic-geometric-mean formula (2012),
 * `P = 2π·N(a², b²) / M(a, b)` (M the AGM, N the modified AGM), which is
 * independent of any quadrature. Three frames: axis-aligned, sheared
 * off-origin (an oblique elliptic cylinder), building scale tilted
 * off-origin.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix3, Matrix4, Vector2, Vector3 } from '../math/linear';
import type { Face, HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { hasRails } from '../half-edge/FaceSurface';
import { buildMonogonSolid, perpendicular } from '../half-edge/DevelopedArcTrim.testutil';
import { transformWhole } from '../half-edge/EllipticDecal.testutil';
import { surfaceOf } from '../half-edge/TorsalDecal.testutil';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { imprintDevelopedCircle } from '../half-edge/DevelopedCircleImprint';
import { flatPieceOfFace, type FlatPiece } from './FlatPattern';

beforeAll(async () => {
    await loadHostPatchImpl();
});

/** Perimeter of the ellipse with semi-axes `a ≥ b > 0` (Adlaj's AGM formula). */
function perimeterAGM(a: number, b: number): number {
    let m1 = a, m2 = b;
    for (let i = 0; i < 64 && Math.abs(m1 - m2) > 1e-15 * m1; i++) [m1, m2] = [(m1 + m2) / 2, Math.sqrt(m1 * m2)];
    let x = a * a, y = b * b, z = 0;
    for (let i = 0; i < 64 && Math.abs(x - y) > 1e-15 * x; i++) {
        const r = Math.sqrt((x - z) * (y - z));
        [x, y, z] = [(x + y) / 2, z + r, z - r];
    }
    return (2 * Math.PI * x) / m1;
}

/** Semi-axes of the ellipse with conjugate semi-diameters `U`, `V`. */
function semiAxes(U: Vector3, V: Vector3): [number, number] {
    const p = U.dot(U), q = U.dot(V), r = V.dot(V);
    const mean = (p + r) / 2, dev = Math.hypot((p - r) / 2, q);
    return [Math.sqrt(mean + dev), Math.sqrt(mean - dev)];
}

interface Frame {
    name: string;
    center: Vector3;
    axis: Vector3;
    R: number;
    H: number;
    /** The linear part of the map, about `center`. */
    L: Matrix3;
    /** `L·axis` is square to the rail's plane: the pattern is a rectangle. */
    right: boolean;
}

/** `I + (k − 1)·d dᵀ`: a stretch by `k` along `d`. */
function stretch(dir: Vector3, k: number): Matrix3 {
    const d = dir.clone().normalize(), s = k - 1;
    return new Matrix3().set(
        1 + s * d.x * d.x, s * d.x * d.y, s * d.x * d.z,
        s * d.y * d.x, 1 + s * d.y * d.y, s * d.y * d.z,
        s * d.z * d.x, s * d.z * d.y, 1 + s * d.z * d.z,
    );
}

const tiltedAxis = new Vector3(-0.4, 0.3, 0.86).normalize();
const FRAMES: Frame[] = [
    {
        name: 'axis-aligned elliptic cylinder at the origin',
        center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5, H: 8,
        L: stretch(new Vector3(1, 0, 0), 1.6), right: true,
    },
    {
        name: 'sheared oblique elliptic cylinder, off-origin',
        center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), R: 3, H: 6,
        L: new Matrix3().set(1.3, 0.2, 0.35, -0.1, 0.8, 0.25, 0.15, -0.3, 1.1), right: false,
    },
    {
        name: 'building-scale elliptic cylinder, tilted off-origin',
        center: new Vector3(250, -130, 12), axis: tiltedAxis, R: 20, H: 40,
        L: stretch(perpendicular(tiltedAxis), 1.45), right: true,
    },
];

function matrixAbout(center: Vector3, L: Matrix3): Matrix4 {
    const M = new Matrix4().setFromMatrix3(L);
    return new Matrix4().makeTranslation(center.x, center.y, center.z)
        .multiply(M)
        .multiply(new Matrix4().makeTranslation(-center.x, -center.y, -center.z));
}

function build(f: Frame, taper = 1): { mesh: HalfEdgeMesh; wall: Face } {
    const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H, scale: taper });
    const report = transformWhole(mesh, matrixAbout(f.center, f.L));
    if (report.stretched !== 0) throw new Error('the map was not carried');
    return { mesh, wall };
}

/** The closed-form quantities of a frame's wall. */
function truth(f: Frame) {
    const e1 = perpendicular(f.axis);
    const e2 = f.axis.clone().cross(e1);
    const U = e1.multiplyScalar(f.R).applyMatrix3(f.L);
    const V = e2.multiplyScalar(f.R).applyMatrix3(f.L);
    const d = f.axis.clone().multiplyScalar(f.H).applyMatrix3(f.L);
    const dh = d.clone().normalize();
    const Up = U.clone().addScaledVector(dh, -U.dot(dh));
    const Vp = V.clone().addScaledVector(dh, -V.dot(dh));
    const rail = semiAxes(U, V), section = semiAxes(Up, Vp);
    return {
        railPerimeter: perimeterAGM(rail[0], rail[1]),
        sectionPerimeter: perimeterAGM(section[0], section[1]),
        ruling: d.length(),
        scale: Math.max(rail[0], d.length()),
    };
}

function piece(mesh: HalfEdgeMesh, face: Face): FlatPiece {
    const p = flatPieceOfFace(mesh, face);
    if (typeof p === 'string') throw new Error(`no pattern: ${p}`);
    return p;
}

function shoelace(ring: Vector2[]): number {
    let a = 0;
    for (let i = 0; i < ring.length; i++) {
        const p = ring[i], q = ring[(i + 1) % ring.length];
        a += p.x * q.y - q.x * p.y;
    }
    return a / 2;
}

/** Relative agreement for an exact pattern: rounding and the length quadrature, not a table. */
const EXACT_REL = 1e-12;

describe.each(FRAMES.map((f) => [f.name, f] as const))('ADR-107 — the flat pattern of an %s', (_n, f) => {
    it('is exact, and each rail unrolls to its own perimeter (the AGM perimeter)', () => {
        const { mesh, wall } = build(f);
        if (!hasRails(wall.surface)) throw new Error('no rails');
        expect([wall.surface.railA.curve.type, wall.surface.railB.curve.type]).toEqual(['ellipse', 'ellipse']);
        const p = piece(mesh, wall);
        const t = truth(f);
        expect(p.exact).toBe(true);
        expect(Math.abs(p.railALength! - t.railPerimeter) / t.railPerimeter).toBeLessThan(EXACT_REL);
        expect(Math.abs(p.railBLength! - t.railPerimeter) / t.railPerimeter).toBeLessThan(EXACT_REL);
    });

    it('is as wide as the perpendicular section’s perimeter, and its area is that perimeter times the ruling', () => {
        const { mesh, wall } = build(f);
        const p = piece(mesh, wall);
        const t = truth(f);
        const xs = p.loops[0].map((q) => q.x);
        const width = Math.max(...xs) - Math.min(...xs);
        expect(Math.abs(width - t.sectionPerimeter) / t.sectionPerimeter).toBeLessThan(EXACT_REL);
        const area = Math.abs(shoelace(p.loops[0]));
        const want = t.sectionPerimeter * t.ruling;
        expect(Math.abs(area - want) / want).toBeLessThan(EXACT_REL);
    });

    it('lays every ruling square to the unrolled section, at its 3D length', () => {
        const { mesh, wall } = build(f);
        const p = piece(mesh, wall);
        const t = truth(f);
        expect(p.rulings.length).toBeGreaterThan(2);
        for (const [a, b] of p.rulings) {
            expect(Math.abs(b.x - a.x)).toBeLessThan(EXACT_REL * t.scale);
            expect(Math.abs(a.distanceTo(b) - t.ruling) / t.ruling).toBeLessThan(EXACT_REL);
        }
    });

    it('keeps a circle drawn on the wall as a round hole of its radius', () => {
        const { mesh, wall } = build(f);
        const r = 0.15 * f.R;
        imprintDevelopedCircle(mesh, wall, [0.3, 0.5], r);
        const p = piece(mesh, wall);
        expect(p.loops).toHaveLength(2);
        const hole = p.loops[1];
        const c = hole.reduce((acc, q) => acc.add(q), new Vector2()).divideScalar(hole.length);
        // The ring's (u, v) comes from the decal's own (torsal) development;
        // the page map is the exact one, so the two agree to the table's tolerance.
        for (const q of hole) expect(Math.abs(q.distanceTo(c) - r) / r).toBeLessThan(1e-6);
    });

    if (f.right) {
        it('is a rectangle: four corners, the perimeter by the height', () => {
            const { mesh, wall } = build(f);
            const p = piece(mesh, wall);
            const t = truth(f);
            const ring = p.loops[0];
            expect(ring).toHaveLength(4);
            const lo = new Vector2(Math.min(...ring.map((q) => q.x)), Math.min(...ring.map((q) => q.y)));
            for (const q of ring) {
                const dx = q.x - lo.x, dy = q.y - lo.y;
                expect(Math.min(Math.abs(dx), Math.abs(dx - t.sectionPerimeter))).toBeLessThan(EXACT_REL * t.scale);
                expect(Math.min(Math.abs(dy), Math.abs(dy - f.H))).toBeLessThan(EXACT_REL * t.scale);
            }
        });
    } else {
        it('unrolls each rail onto the closed-form curve y(s) = (A(u) − A(0))·d̂', () => {
            // An oblique wall: the rails are not straight on the page, but
            // the two are translates of each other by the ruling.
            const { mesh, wall } = build(f);
            const p = piece(mesh, wall);
            const t = truth(f);
            const ys = p.loops[0].map((q) => q.y);
            const span = Math.max(...ys) - Math.min(...ys);
            expect(span).toBeGreaterThan(t.ruling * 1.01);
            const S = surfaceOf(wall);
            const a0 = S(0, 0);
            const d = S(0, 1).sub(a0);
            const dh = d.clone().normalize();
            // The page height of rail A at u = ½ above its start, by the formula.
            const want = S(0.5, 0).sub(a0).dot(dh);
            const rulingAtHalf = p.rulings[Math.floor(p.rulings.length / 2)];
            const start = p.rulings[0][0];
            expect(Math.abs((rulingAtHalf[0].y - start.y) - want)).toBeLessThan(EXACT_REL * t.scale);
        });
    }
});

describe('ADR-107 — the flat pattern of an elliptic frustum (the torsal table)', () => {
    const f: Frame = {
        name: 'elliptic frustum, skew-rotated off-origin',
        center: new Vector3(13.7, -4.2, 6.9), axis: new Vector3(0.31, -0.52, 0.79).normalize(), R: 5, H: 8,
        L: stretch(perpendicular(new Vector3(0.31, -0.52, 0.79).normalize()), 0.7), right: false,
    };
    const taper = 0.6;

    it('each rail unrolls to its perimeter, and every ruling lies on a line through one apex at its 3D distance', () => {
        const { mesh, wall } = build(f, taper);
        const p = piece(mesh, wall);
        expect(p.exact).toBe(true);
        const t = truth(f);
        // The quadrature table holds its relative tolerance, not rounding.
        const TABLE_REL = 1e-9;
        // Two developed rulings meet at a shallow angle, so the page apex
        // carries the table's error magnified (measured 5.5e-8).
        const APEX_REL = 1e-6;
        expect(Math.abs(p.railALength! - t.railPerimeter) / t.railPerimeter).toBeLessThan(TABLE_REL);
        expect(Math.abs(p.railBLength! - taper * t.railPerimeter) / (taper * t.railPerimeter)).toBeLessThan(TABLE_REL);
        // The apex: the base center plus the axis direction out to where the taper closes.
        const apex = f.center.clone().addScaledVector(f.axis, f.H / (1 - taper));
        apex.sub(f.center).applyMatrix3(f.L).add(f.center);
        const S = surfaceOf(wall);
        const [r0, r1] = [p.rulings[0], p.rulings[3]];
        // The page apex is where two developed rulings meet.
        const d0 = r0[1].clone().sub(r0[0]), d1 = r1[1].clone().sub(r1[0]);
        const det = d0.x * d1.y - d0.y * d1.x;
        const w = r1[0].clone().sub(r0[0]);
        const s = (w.x * d1.y - w.y * d1.x) / det;
        const pageApex = r0[0].clone().addScaledVector(d0, s);
        p.rulings.forEach(([a], i) => {
            const u = i / (p.rulings.length - 1);
            const want = S(u, 0).distanceTo(apex);
            expect(Math.abs(pageApex.distanceTo(a) - want) / want).toBeLessThan(APEX_REL);
        });
    });
});
