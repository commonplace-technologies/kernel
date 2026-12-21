/**
 * Arc serialization is a fixed point.
 *
 * `toJSON(fromJSON(j))` must equal `j` byte-for-byte for any `j` the kernel
 * wrote. It used not to: `edgeCurveFromJSON` runs every arc through
 * `normalizeArcBasis`, which was not idempotent in IEEE doubles, so a
 * tilted frame's last bits flipped on every load and flipped back on the
 * next (a 2-cycle), and undo/redo — which restores through `fromJSON` —
 * was never byte-identical at building scale.
 *
 * Covered: `normalizeArcBasis` idempotence (random + ill-conditioned
 * frames), and mesh round trips over an open arc edge, a `makeCircleEdge`
 * disc, a monogon cylinder's rails, and a developed-arc trim with its
 * `host-patch` disc — in an axis-aligned, a tilted off-origin, and two
 * building-scale frames — plus the corruption contract (ulp drift
 * repaired, gross drift kept verbatim and reported by validator rule 19).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    ARC_BASIS_FIXED_POINT_EPS,
    isArcBasisOrthonormal,
    normalizeArcBasis,
    type ArcCurve,
} from './EdgeCurve';
import { validateMesh } from './MeshValidator';
import { loadHostPatchImpl } from './HostPatchCore';
import { buildMonogonSolid } from './DevelopedArcTrim.testutil';
import { imprintDevelopedCircle } from './DevelopedCircleImprint';
import { StrictMeshHistory } from '../commands/MeshHistory.testutil';
import { SnapshotCommand } from '../commands/MeshCommands';

beforeAll(async () => { await loadHostPatchImpl(); });

// Deterministic PRNG (mulberry32) so a failure reproduces.
function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

function rawArc(normal: Vector3, refAxis: Vector3): ArcCurve {
    return { type: 'arc', center: new Vector3(), normal, radius: 1, startAngle: 0, sweepAngle: 1, refAxis };
}

function sameBits(a: ArcCurve, b: ArcCurve): boolean {
    return a.normal.equals(b.normal) && a.refAxis.equals(b.refAxis)
        && a.center.equals(b.center) && a.radius === b.radius
        && a.startAngle === b.startAngle && a.sweepAngle === b.sweepAngle;
}

describe('normalizeArcBasis is idempotent', () => {
    it('f(f(x)) === f(x) bit-for-bit, and every output is inside the ulp band', () => {
        const rand = rng(1759);
        // Magnitudes over twelve decades; every third frame has refAxis
        // nearly parallel to normal (the ill-conditioned Gram–Schmidt case).
        const comp = () => (rand() - 0.5) * Math.pow(10, Math.floor(rand() * 12) - 6);
        let checked = 0;
        for (let i = 0; i < 20000; i++) {
            const n0 = new Vector3(comp(), comp(), comp());
            const r0 = i % 3 === 0
                ? n0.clone().multiplyScalar(comp()).add(new Vector3(comp(), comp(), comp()).multiplyScalar(1e-7))
                : new Vector3(comp(), comp(), comp());
            const once = normalizeArcBasis(rawArc(n0, r0));
            if (once.normal === n0) continue; // degenerate pass-through
            checked++;
            expect(isArcBasisOrthonormal(once, ARC_BASIS_FIXED_POINT_EPS)).toBe(true);
            expect(sameBits(normalizeArcBasis(once), once)).toBe(true);
        }
        expect(checked).toBeGreaterThan(19000);
    });

    it('a tilted unit frame from construction is returned unchanged', () => {
        // The disc frame from the issue repro: pre-fix, re-normalizing it
        // moved `normal` by an ulp on every call.
        const m = new HalfEdgeMesh();
        const { edge } = m.makeCircleEdge(new Vector3(1234.5, -987.25, 43.1), 30, new Vector3(0.3, -0.8, 0.5));
        const arc = edge.curve as ArcCurve;
        const again = normalizeArcBasis(arc);
        expect(again.normal.toArray()).toEqual(arc.normal.toArray());
        expect(again.refAxis.toArray()).toEqual(arc.refAxis.toArray());
        expect(again).not.toBe(arc); // still a new value
        expect(again.center).not.toBe(arc.center);
    });

    it('still repairs genuine drift', () => {
        const n = new Vector3(0.3, -0.8, 0.5).multiplyScalar(1.001);
        const r = new Vector3(0.8, 0.3, 0).add(n.clone().multiplyScalar(1e-4));
        const out = normalizeArcBasis(rawArc(n, r));
        expect(Math.abs(out.normal.length() - 1)).toBeLessThan(4 * Number.EPSILON);
        expect(Math.abs(out.refAxis.length() - 1)).toBeLessThan(4 * Number.EPSILON);
        expect(Math.abs(out.normal.dot(out.refAxis))).toBeLessThanOrEqual(ARC_BASIS_FIXED_POINT_EPS);
    });
});

// ─── Mesh round trips ────────────────────────────────────────────────

interface Frame { name: string; center: Vector3; axis: Vector3; R: number; H: number }

const FRAMES: Frame[] = [
    { name: 'axis-aligned at origin', center: new Vector3(), axis: new Vector3(0, 0, 1), R: 5, H: 8 },
    { name: 'tilted, off-origin', center: new Vector3(12.5, -7.25, 4.1), axis: new Vector3(0.4, -0.7, 0.59), R: 3, H: 7 },
    { name: 'building scale, tilted (issue repro)', center: new Vector3(1234.5, -987.25, 43.1), axis: new Vector3(0.3, -0.8, 0.5), R: 30, H: 24 },
    { name: 'building scale, tilted (1, 2, 3)', center: new Vector3(-500.3, 71.7, 12), axis: new Vector3(1, 2, 3), R: 47, H: 36 },
];

/** Save → load → save `trips` times; every save must equal the first. */
function expectFixedPoint(mesh: HalfEdgeMesh, trips = 3): string {
    const first = JSON.stringify(mesh.toJSON());
    let json = first;
    for (let i = 0; i < trips; i++) {
        const m = new HalfEdgeMesh();
        m.fromJSON(JSON.parse(json));
        json = JSON.stringify(m.toJSON());
        expect(json).toBe(first);
    }
    return first;
}

function openArcEdge(f: Frame): HalfEdgeMesh {
    const n = f.axis.clone().normalize();
    const t = Math.abs(n.z) < 0.9 ? new Vector3(0, 0, 1) : new Vector3(1, 0, 0);
    const arc = normalizeArcBasis({
        type: 'arc', center: f.center.clone(), normal: n, radius: f.R,
        startAngle: 0.3, sweepAngle: 2.1, refAxis: t.cross(n),
    });
    const at = (ang: number) => {
        const b = arc.normal.clone().cross(arc.refAxis);
        return arc.center.clone()
            .addScaledVector(arc.refAxis, arc.radius * Math.cos(ang))
            .addScaledVector(b, arc.radius * Math.sin(ang));
    };
    const m = new HalfEdgeMesh();
    const v1 = m.addVertex(at(arc.startAngle));
    const v2 = m.addVertex(at(arc.startAngle + arc.sweepAngle));
    m.makeArcEdge(v1, v2, arc);
    return m;
}

describe('mesh save/load is a fixed point for arcs', () => {
    for (const f of FRAMES) {
        describe(f.name, () => {
            it('open arc edge', () => {
                const m = openArcEdge(f);
                expect([...m.halfEdges.values()].some((h) => h.curve.type === 'arc')).toBe(true);
                expectFixedPoint(m);
            });

            it('makeCircleEdge disc', () => {
                const m = new HalfEdgeMesh();
                m.makeCircleEdge(f.center, f.R, f.axis);
                expectFixedPoint(m);
                expect(validateMesh(m)).toEqual([]);
            });

            it('monogon cylinder rails', () => {
                const { mesh } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H });
                expectFixedPoint(mesh);
                expect(validateMesh(mesh)).toEqual([]);
            });

            it('developed-arc trim + host-patch disc; undo/redo byte-identical', () => {
                const { mesh, wall } = buildMonogonSolid({ center: f.center, axis: f.axis, radius: f.R, height: f.H });
                const cm = new StrictMeshHistory();
                const before = JSON.stringify(mesh.toJSON());
                cm.execute(new SnapshotCommand(mesh, () => {
                    imprintDevelopedCircle(mesh, mesh.faces.get(wall.id)!, [0.3, 0.45], f.R * 0.2);
                }, 'imprint'));
                const after = expectFixedPoint(mesh);
                expect(after).toContain('"developed-arc"');
                expect(after).toContain('"host-patch"');
                cm.undo();
                expect(JSON.stringify(mesh.toJSON())).toBe(before);
                cm.redo();
                expect(JSON.stringify(mesh.toJSON())).toBe(after);
                cm.undo();
                cm.redo();
                expect(JSON.stringify(mesh.toJSON())).toBe(after);
            });
        });
    }
});

// ─── Corruption contract ─────────────────────────────────────────────

describe('arc frames from a document the kernel did not write', () => {
    function discJSON() {
        const m = new HalfEdgeMesh();
        m.makeCircleEdge(new Vector3(40, -20, 3), 20, new Vector3(0.3, -0.8, 0.5));
        return m.toJSON();
    }
    function arcData(json: ReturnType<typeof discJSON>) {
        return json.halfEdges.map((h: { curve?: { type: string } }) => h.curve)
            .filter((c: { type: string } | undefined) => c?.type === 'arc');
    }

    it('ulp-scale drift (e.g. a lower-precision writer) is repaired, then stays fixed', () => {
        const json = discJSON();
        for (const c of arcData(json)) c.normal = c.normal.map((x: number) => x * (1 + 3e-14));
        const m = new HalfEdgeMesh();
        m.fromJSON(json);
        expect(validateMesh(m)).toEqual([]);
        const arc = [...m.halfEdges.values()][0].curve as ArcCurve;
        expect(isArcBasisOrthonormal(arc, ARC_BASIS_FIXED_POINT_EPS)).toBe(true);
        expectFixedPoint(m);
    });

    it('a grossly non-unit normal is kept verbatim and reported by rule 19', () => {
        const json = discJSON();
        for (const c of arcData(json)) c.normal = c.normal.map((x: number) => x * 2);
        const m = new HalfEdgeMesh();
        m.fromJSON(json);
        const arc = [...m.halfEdges.values()][0].curve as ArcCurve;
        expect(arc.normal.length()).toBeCloseTo(2, 12);
        const errors = validateMesh(m);
        expect(errors).toHaveLength(1); // twins share one curve
        expect(errors[0]).toMatch(/arc frame is not orthonormal/);
    });

    it('a refAxis tilted out of the arc plane is reported by rule 19', () => {
        const json = discJSON();
        for (const c of arcData(json)) {
            c.refAxis = c.refAxis.map((x: number, i: number) => x + 1e-6 * c.normal[i]);
        }
        const m = new HalfEdgeMesh();
        m.fromJSON(json);
        expect(validateMesh(m).some((e) => /arc frame is not orthonormal/.test(e))).toBe(true);
    });

    it('a non-finite component is reported by rule 19', () => {
        const json = discJSON();
        for (const c of arcData(json)) c.refAxis = [Number.NaN, 0, 0];
        const m = new HalfEdgeMesh();
        m.fromJSON(json);
        expect(validateMesh(m).some((e) => /arc frame is not orthonormal/.test(e))).toBe(true);
    });
});
