/**
 * ADR-123 D10 (C2): Fold Curved Crease. A two-panel sheet folds
 * along its arc or cubic crease into ruled faces the validator accepts,
 * keeps its lengths, holds the ground, and refuses with the mesh unchanged.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import type { ArcCurve, BezierCurve } from '../half-edge/EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { railPoint } from '../math/RailPairEval';
import { canRun } from '../kernelCanRun';
import { applyCurvedFold, foldCurvedCrease } from './curvedFoldVerb';
import { VerbOperandError, activeMesh } from './VerbCore';
import '../arrangement/ArrangementFaceSync';

const S: [number, number][] = [[0, 0], [0.7, 0.45], [1.3, -0.45], [2, 0]];

/** A 2 × 2 sheet, [0, 2] × [−1, 1], cut by the S-shaped cubic crease from (0, 0) to (2, 0). */
function sSheet(mesh: HalfEdgeMesh): { crease: HalfEdge; corners: Record<'a' | 'b' | 'd' | 'e', Vertex> } {
    const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
    const a = at(0, -1), b = at(2, -1), c = at(2, 0), d = at(2, 1), e = at(0, 1), f = at(0, 0);
    for (const [p, q] of [[a, b], [b, c], [c, d], [d, e], [e, f], [f, a]] as const) mesh.makeFaceEdge(p, q);
    const curve: BezierCurve = { type: 'bezier-cubic', controls: S.map(([x, y]) => new Vector3(x, y, 0)) as BezierCurve['controls'] };
    const crease = mesh.makeBezierEdge(f, c, curve);
    return { crease, corners: { a, b, d, e } };
}

/** A ring sector about the origin, radii 0.5 / 1 / 1.5, from 30° to 120°, creased along radius 1. */
function ringSheet(mesh: HalfEdgeMesh): HalfEdge {
    const p = (r: number, deg: number) => new Vector3(r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180), 0);
    const vs = [0.5, 1, 1.5].map((r) => [mesh.addVertex(p(r, 30)), mesh.addVertex(p(r, 120))]);
    const arc = (r: number) => arcFromThreePoints(p(r, 30), p(r, 75), p(r, 120));
    mesh.makeFaceEdge(vs[0][0], vs[1][0]);
    mesh.makeFaceEdge(vs[1][0], vs[2][0]);
    mesh.makeArcEdge(vs[2][0], vs[2][1], arc(1.5));
    mesh.makeFaceEdge(vs[2][1], vs[1][1]);
    mesh.makeFaceEdge(vs[1][1], vs[0][1]);
    mesh.makeArcEdge(vs[0][1], vs[0][0], arcFromThreePoints(p(0.5, 120), p(0.5, 75), p(0.5, 30)));
    return mesh.makeArcEdge(vs[1][0], vs[1][1], arc(1));
}

const curveLength = (h: HalfEdge) => {
    const c = h.curve as BezierCurve | ArcCurve;
    let len = 0;
    let prev = railPoint(c, 0);
    for (let i = 1; i <= 400; i++) { const q = railPoint(c, i / 400); len += q.distanceTo(prev); prev = q; }
    return len;
};

const drawnSLength = (() => {
    const c: BezierCurve = { type: 'bezier-cubic', controls: S.map(([x, y]) => new Vector3(x, y, 0)) as BezierCurve['controls'] };
    let len = 0;
    let prev = railPoint(c, 0);
    for (let i = 1; i <= 4000; i++) { const q = railPoint(c, i / 4000); len += q.distanceTo(prev); prev = q; }
    return len;
})();

describe('Fold Curved Crease — a cubic crease folds to mirrored cylinders', () => {
    it.each([40, -70, 120])('fold %s°: valid ruled faces, lengths kept, the far side the asked way', (degrees) => {
        const mesh = new HalfEdgeMesh();
        const { crease, corners } = sSheet(mesh);
        // The ground's front, before the fold: a mountain leaves it.
        const ground = crease.face!;
        const pts = mesh.getFaceVertices(ground).map((v) => v.position.clone());
        const front = new Vector3();
        for (let i = 0; i < pts.length; i++) front.add(new Vector3().crossVectors(pts[i], pts[(i + 1) % pts.length]));
        const value = applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees, groundFaceId: ground.id });
        expect(value.family).toBe('cylinders');
        expect(value.deviation).toBeLessThan(1e-5);
        expect(validateMesh(mesh)).toEqual([]);
        const faces = value.faceIds.map((id) => mesh.faces.get(id)!);
        expect(faces.every((f) => f.surface.kind === 'ruled')).toBe(true);
        expect(faces.length).toBe(2 * value.creaseEdgeIds.length);
        // The crease keeps its length (to the fit) and the sides theirs.
        const creaseLen = value.creaseEdgeIds.reduce((s, id) => s + curveLength(mesh.halfEdges.get(id)!), 0);
        expect(creaseLen).toBeCloseTo(drawnSLength, 3);
        expect(corners.a.position.distanceTo(corners.e.position)).toBeLessThan(2 + 1e-9);
        // Mountain: the far (y > 0) corners leave the front.
        // The far side's corners (the panel not held).
        const heldBelow = pts.some((p) => p.y < -0.5);
        const far = heldBelow ? (corners.d.position.z + corners.e.position.z) / 2 : (corners.a.position.z + corners.b.position.z) / 2;
        expect(Math.sign(far * Math.sign(front.z))).toBe(degrees > 0 ? -1 : 1);
        expect(value.foldRange[0]).toBeLessThanOrEqual(Math.abs(degrees) + 1e-9);
        expect(value.foldRange[1]).toBeGreaterThanOrEqual(Math.abs(degrees) - 1e-9);
    });

    it('is one undo step that puts the flat sheet back', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const { crease } = sSheet(mesh);
        const before = JSON.stringify(mesh.toJSON());
        const r = await foldCurvedCrease(ctx, { creaseEdgeId: crease.id, degrees: 60 });
        expect(r.ok).toBe(true);
        expect(JSON.stringify(mesh.toJSON())).not.toBe(before);
        ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('refuses a fold too far for the crease\'s slope, with the mesh unchanged', () => {
        const mesh = new HalfEdgeMesh();
        const { crease } = sSheet(mesh);
        const before = JSON.stringify(mesh.toJSON());
        expect(() => applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees: 175 })).toThrow(VerbOperandError);
        try { applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees: 175 }); } catch (e) { expect((e as VerbOperandError).code).toBe('too-steep'); }
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});

describe('Fold Curved Crease — an arc crease folds to two cones', () => {
    it.each([50, -90])('fold %s°: valid cone faces, the crease a circle of radius cos(θ/2)', (degrees) => {
        const mesh = new HalfEdgeMesh();
        const crease = ringSheet(mesh);
        const value = applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees });
        expect(value.family).toBe('cones');
        expect(validateMesh(mesh)).toEqual([]);
        const faces = value.faceIds.map((id) => mesh.faces.get(id)!);
        expect(faces.every((f) => f.surface.kind === 'ruled')).toBe(true);
        const c = mesh.halfEdges.get(value.creaseEdgeIds[0])!.curve as ArcCurve;
        expect(c.type).toBe('arc');
        expect(c.radius).toBeCloseTo(Math.cos((Math.abs(degrees) * Math.PI) / 360), 12);
        expect(curveLength(mesh.halfEdges.get(value.creaseEdgeIds[0])!)).toBeCloseTo(Math.PI / 2, 5);
    });
});

describe('Fold Curved Crease — refusals', () => {
    it('refuses a straight crease and a panel that is not a band', () => {
        const mesh = new HalfEdgeMesh();
        const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
        const a = at(0, -1), b = at(2, -1), c = at(2, 0), d = at(1, 1), f = at(0, 0);
        for (const [p, q] of [[a, b], [b, c], [c, d], [d, f], [f, a]] as const) mesh.makeFaceEdge(p, q);
        const straight = mesh.makeFaceEdge(f, c);
        const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return (e as VerbOperandError).code; } };
        expect(code(() => applyCurvedFold(mesh, { creaseEdgeId: straight.id, degrees: 30 }))).toBe('crease-not-curved');
        const curve: BezierCurve = { type: 'bezier-cubic', controls: [new Vector3(0, 0, 0), new Vector3(0.7, 0.3, 0), new Vector3(1.3, -0.3, 0), new Vector3(2, 0, 0)] };
        straight.curve = curve;
        straight.twin!.curve = curve;
        expect(code(() => applyCurvedFold(mesh, { creaseEdgeId: straight.id, degrees: 30 }))).toBe('panel-shape');
    });
});

describe('Fold Curved Crease — canRun agrees with the commit', () => {
    const fresh = () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        return { ctx, mesh, crease: sSheet(mesh).crease };
    };

    it('passes a fold the commit makes, and changes nothing', async () => {
        const { ctx, mesh, crease } = fresh();
        const before = JSON.stringify(mesh.toJSON());
        expect((await canRun(ctx, 'foldCurvedCrease', { creaseEdgeId: crease.id, degrees: 60 })).ok).toBe(true);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect((await foldCurvedCrease(ctx, { creaseEdgeId: crease.id, degrees: 60 })).ok).toBe(true);
    });

    it.each([
        ['too-steep', 175],
        ['fold-out-of-range', 0],
    ] as const)('refuses %s as the commit does', async (code, degrees) => {
        const { ctx, mesh, crease } = fresh();
        const before = JSON.stringify(mesh.toJSON());
        const checked = await canRun(ctx, 'foldCurvedCrease', { creaseEdgeId: crease.id, degrees });
        expect(checked).toMatchObject({ ok: false, error: { code } });
        const done = await foldCurvedCrease(ctx, { creaseEdgeId: crease.id, degrees });
        expect(done.ok).toBe(false);
        expect(done.error?.code).toBe(code);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });
});
