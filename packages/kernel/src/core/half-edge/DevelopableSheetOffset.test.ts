/**
 * Offset (push) on a free developable sheet is its true normal
 * offset: the slab between the sheet and `S + d·N`, the sheet's own
 * surface below, row edges on the offset's rails, and exact
 * walls between the rows. A `developable-bezier` sheet and a
 * `tangent-developable` one, either way.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { Face } from './HalfEdgeMesh';
import type { BezierCurve } from './EdgeCurve';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { planOffset } from './OffsetPlan';
import { validateMesh, computeSignedVolume } from './MeshValidator';
import { tessellateHalfEdge } from './EdgeTessellation';
import { developableRailsOf } from './DevelopableSheetOffset';
import { pushFaceVerb } from '../verbs/offsetVerb';
import { activeMesh } from '../verbs/VerbCore';
import { _resetMeshPostconditionGate, setMeshPostconditionGate } from '../commands/MeshPostconditionGate';
import { projectToRailPair, railPairNormal, railPairPoint, railPairScale, type RailPairValue } from '../math/RailPairSurface';
import { meshVerbContext } from '../commands/MeshHistory';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

const v = (x: number, y: number, z: number) => new Vector3(x, y, z);
const cubic = (p: Vector3[]): BezierCurve => ({ type: 'bezier-cubic', controls: p as BezierCurve['controls'] });
const A = [v(0, 0, 0), v(1, 2, 0), v(2, 2, 0), v(3, 0, 0)];

/** A sheet between two Bézier rails (rail B walked back, the kind's convention). */
function railSheet(partner: (p: Vector3) => Vector3, mesh = new HalfEdgeMesh()): { mesh: HalfEdgeMesh; face: Face } {
    const a = cubic(A.map((p) => p.clone()));
    const b = cubic(A.map(partner));
    const railA = mesh.makeBezierEdge(mesh.addVertex(a.controls[0].clone()), mesh.addVertex(a.controls[3].clone()), a);
    const railB = mesh.makeBezierEdge(mesh.addVertex(b.controls[3].clone()), mesh.addVertex(b.controls[0].clone()), b);
    const face = mesh.makeDevelopableBezierFace(railA!, railB!)!;
    expect(face.surface.kind).toBe('developable-bezier');
    return { mesh, face };
}
const cylinderSheet = () => railSheet((p) => p.clone().add(v(0, 0, 1)));
const coneSheet = () => railSheet((p) => v(1.5, 0.5, 4).lerp(p, 0.7));
function tangentSheet(): { mesh: HalfEdgeMesh; face: Face } {
    const mesh = new HalfEdgeMesh();
    const face = mesh.makeTangentDevelopableFace(cubic([v(0, 0, 0), v(1, 0.5, 1), v(2, 0.5, 1), v(3, 0, 0)]), [0.2, 0.8])!;
    expect(face.surface.kind).toBe('tangent-developable');
    return { mesh, face };
}

/** Distance of `p` from `S + d·N`, relative to the surface's size. */
function offSurface(base: RailPairValue, d: number, p: Vector3): number {
    const q = projectToRailPair(base, p);
    const want = railPairPoint(base, q.u, q.v).addScaledVector(railPairNormal(base, q.u, q.v), d);
    return p.distanceTo(want) / railPairScale(base);
}

const polylineLength = (pts: Vector3[]) => pts.slice(1).reduce((s, p, i) => s + p.distanceTo(pts[i]), 0);

function push(mesh: HalfEdgeMesh, face: Face, d: number): Face {
    expect(planOffset(mesh, face, d)).toEqual({ kind: 'rail-offset', distance: d });
    const out: { topFace?: Face } = {};
    trimmedRailImplOrNull()!.offset.offset(mesh, face, d, out);
    return out.topFace!;
}

describe('Offset on a free developable sheet', () => {
    for (const d of [0.3, -0.3]) {
        it(`a Bézier cylinder sheet pushed ${d > 0 ? 'out' : 'in'}: the exact slab`, () => {
            const { mesh, face } = cylinderSheet();
            const base = developableRailsOf(mesh, face)!;
            const front = d > 0 ? base : { railA: base.railB, railB: base.railA };
            const top = push(mesh, face, d);
            expect(validateMesh(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            expect([...mesh.faces.values()].filter((f) => f.surface.kind === 'trimmed-rail').length).toBe(4);
            // The cap: on `S + |d|·N` of the face as it looked, its rails row edges.
            const rows = mesh.getFaceHalfEdges(top, 'outer').filter((h) => h.curve.type === 'trim-rim');
            expect(rows.length).toBe(2);
            for (const h of mesh.getFaceHalfEdges(top, 'outer')) {
                for (const p of tessellateHalfEdge(h, 1e-4, mesh)) expect(offSurface(front, Math.abs(d), p)).toBeLessThan(1e-8);
            }
            // Its volume: the height (1) times the area between a curve and
            // its offset, `|d|·(L + L_d) / 2` (the signed volume is read off
            // the render facets, so to their sag).
            const lengthOf = (f: Face) => {
                const h = mesh.getFaceHalfEdges(f, 'outer').find((x) => x.curve.type !== 'line' && Math.abs(x.vertex.position.z) < 1e-9)!;
                return polylineLength(tessellateHalfEdge(h, 1e-7, mesh));
            };
            const bottom = [...mesh.faces.values()].find((f) => f !== top && f.surface.kind === 'trimmed-rail'
                && mesh.getFaceHalfEdges(f, 'outer').every((h) => h.curve.type !== 'trim-rim'))!;
            const want = Math.abs(d) * (lengthOf(top) + lengthOf(bottom)) / 2;
            expect(Math.abs(computeSignedVolume(mesh) - want) / want).toBeLessThan(1e-3);
            // Read back from a document.
            const loaded = new HalfEdgeMesh();
            loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
            expect(validateMesh(loaded)).toEqual([]);
        });
    }

    it('a Bézier cone sheet: valid, on the offset', () => {
        const { mesh, face } = coneSheet();
        const base = developableRailsOf(mesh, face)!;
        const top = push(mesh, face, 0.2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
        for (const h of mesh.getFaceHalfEdges(top, 'outer')) {
            for (const p of tessellateHalfEdge(h, 1e-4, mesh)) expect(offSurface(base, 0.2, p)).toBeLessThan(1e-8);
        }
    });

    it('a tangent developable sheet: valid, on the offset', () => {
        const { mesh, face } = tangentSheet();
        const base = developableRailsOf(mesh, face)!;
        const top = push(mesh, face, 0.1);
        expect(validateMesh(mesh)).toEqual([]);
        expect(computeSignedVolume(mesh)).toBeGreaterThan(0);
        for (const h of mesh.getFaceHalfEdges(top, 'outer')) {
            for (const p of tessellateHalfEdge(h, 1e-4, mesh)) expect(offSurface(base, 0.1, p)).toBeLessThan(1e-8);
        }
    });

    it('refuses past the focal distance, the mesh untouched', () => {
        const { mesh, face } = cylinderSheet();
        const before = JSON.stringify(mesh.toJSON());
        const plan = planOffset(mesh, face, 50);
        expect(plan.kind === 'rail-offset').toBe(false);
        expect(() => trimmedRailImplOrNull()!.offset.offset(mesh, face, 50)).toThrow();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('is what the Offset verb does: one undo step, the slab, undo puts the sheet back', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const cm = ctx.commandManager;
        const mesh = activeMesh(ctx);
        const { face } = railSheet((p) => p.clone().add(v(0, 0, 1)), mesh);
        const before = JSON.stringify(mesh.toJSON());
        setMeshPostconditionGate(true);
        try {
            const r = await pushFaceVerb(ctx, { faceId: face.id, distance: 0.3 });
            expect(r.error).toBeUndefined();
            expect(r.ok).toBe(true);
            expect(validateMesh(mesh)).toEqual([]);
            expect(mesh.faces.size).toBe(6);
            expect(computeSignedVolume(mesh)).toBeGreaterThan(1.2);
            cm.undo();
            expect(JSON.stringify(mesh.toJSON())).toBe(before);
        } finally {
            _resetMeshPostconditionGate();
        }
    });
});

describe('a Boolean through the slab keeps its row edges', () => {
    it('a box notched out of a Bézier cylinder slab: the cut cap\'s rail runs are row edges', async () => {
        await (await import('../kernelLoad')).loadKernel();
        const { meshDifference } = await import('../bsp/MeshBoolean');
        const { addCuboidShell } = await import('./CuboidBuilder');
        const { mesh, face } = cylinderSheet();
        push(mesh, face, 0.3);
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: v(1.2, -1, -0.5), max: v(1.8, 3, 0.4) });
        const report = { refitted: [], bailed: [], maxSnap: 0, curvedFacets: 0, leftFaceted: 0 };
        const r = meshDifference(mesh, box, { refitCurvedFaces: true, refitReport: report });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        expect(validateMesh(r.mesh, '+1', { expectClosed: true })).toEqual([]);
        const kinds = [...r.mesh.halfEdges.values()].map((h) => h.curve.type);
        expect(kinds).toContain('trim-rim');
    });
});

describe('an offset face hosts a developed circle', () => {
    it('the cap of a Bézier cylinder slab takes a developed circle, on S + d·N', async () => {
        const { imprintDevelopedCircle } = await import('./DevelopedCircleImprint');
        const { mesh, face } = cylinderSheet();
        const base = developableRailsOf(mesh, face)!;
        const top = push(mesh, face, 0.3);
        const r = imprintDevelopedCircle(mesh, top, [0.5, 0.5], 0.25);
        expect(validateMesh(mesh)).toEqual([]);
        const rim = mesh.getFaceHalfEdges(r.disc, 'outer');
        for (const h of rim) for (const p of tessellateHalfEdge(h, 1e-4, mesh)) expect(offSurface(base, 0.3, p)).toBeLessThan(1e-8);
    });
});
