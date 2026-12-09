/**
 * ADR-123 D10 (slice C4b): a folded curved sheet keeps its flat
 * state on its crease, so Fold Curved Crease lays it back flat exactly
 * (0°), folds it again from flat to another angle, and does so wherever
 * the sheet has been moved, through a save and a load, and as an undo
 * step; a sheet changed since its fold is refused, unchanged.
 */
import { describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh, type HalfEdge } from '../half-edge/HalfEdgeMesh';
import { validateMesh } from '../half-edge/MeshValidator';
import type { BezierCurve } from '../half-edge/EdgeCurve';
import { arcFromThreePoints } from '../math/ArcMath';
import { carryGeometryWithVertices } from '../half-edge/CarryTransform';
import { applyCurvedFold, foldCurvedCrease } from './curvedFoldVerb';
import { VerbOperandError, activeMesh } from './VerbCore';
import '../arrangement/ArrangementFaceSync';

const S: [number, number][] = [[0, 0], [0.7, 0.45], [1.3, -0.45], [2, 0]];

function sSheet(mesh: HalfEdgeMesh): HalfEdge {
    const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
    const a = at(0, -1), b = at(2, -1), c = at(2, 0), d = at(2, 1), e = at(0, 1), f = at(0, 0);
    for (const [p, q] of [[a, b], [b, c], [c, d], [d, e], [e, f], [f, a]] as const) mesh.makeFaceEdge(p, q);
    const curve: BezierCurve = { type: 'bezier-cubic', controls: S.map(([x, y]) => new Vector3(x, y, 0)) as BezierCurve['controls'] };
    return mesh.makeBezierEdge(f, c, curve);
}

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

/** The sheet as geometry alone: corners (sorted), each edge's curve sampled, each face's kind. */
function shape(mesh: HalfEdgeMesh) {
    const r = (x: number) => Math.round(x * 1e9) / 1e9;
    const key = (v: Vector3) => `${r(v.x)},${r(v.y)},${r(v.z)}`;
    const corners = [...mesh.vertices.values()].map((v) => key(v.position)).sort();
    const edges: string[] = [];
    for (const h of mesh.halfEdges.values()) {
        if (!h.twin || h.id > h.twin.id) continue;
        const c = h.curve;
        const pts = c.type === 'bezier-cubic' ? c.controls.map(key).sort().join(';') : c.type === 'arc' ? `${key(c.center)} r${r(c.radius)} s${r(Math.abs(c.sweepAngle))}` : 'line';
        edges.push(`${c.type} ${[key(h.vertex.position), key(h.twin.vertex.position)].sort().join('|')} ${pts}`);
    }
    return { corners, edges: edges.sort(), faces: [...mesh.faces.values()].map((f) => f.surface.kind).sort() };
}

const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return (e as VerbOperandError).code; } };

describe('Fold Curved Crease — back to flat from the kept state', () => {
    it.each([
        ['cubic', 60, sSheet],
        ['cubic', -110, sSheet],
        ['arc', 70, ringSheet],
        ['arc', -90, ringSheet],
    ] as const)('%s crease, folded %d°, lies flat again exactly as drawn', (_k, degrees, make) => {
        const mesh = new HalfEdgeMesh();
        const crease = make(mesh);
        const flat = shape(mesh);
        const folded = applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees });
        // Every piece of the crease keeps the flat state, on both halves, one of them the held side.
        for (const id of folded.creaseEdgeIds) {
            const h = mesh.halfEdges.get(id)!;
            expect(h.curvedFold && h.twin!.curvedFold).toBeTruthy();
            expect(h.curvedFold!.ground).not.toBe(h.twin!.curvedFold!.ground);
        }
        const back = applyCurvedFold(mesh, { creaseEdgeId: folded.creaseEdgeIds[0], degrees: 0 });
        expect(back.faceIds).toHaveLength(2);
        expect(validateMesh(mesh)).toEqual([]);
        expect(shape(mesh)).toEqual(flat);
        expect([...mesh.halfEdges.values()].some((h) => h.curvedFold)).toBe(false);
    });

    it('folds again from flat, to the same sheet a fold from flat makes', () => {
        const direct = new HalfEdgeMesh();
        applyCurvedFold(direct, { creaseEdgeId: sSheet(direct).id, degrees: 40 });
        const mesh = new HalfEdgeMesh();
        const first = applyCurvedFold(mesh, { creaseEdgeId: sSheet(mesh).id, degrees: 100 });
        applyCurvedFold(mesh, { creaseEdgeId: first.creaseEdgeIds[1], degrees: 40 });
        expect(validateMesh(mesh)).toEqual([]);
        expect(shape(mesh)).toEqual(shape(direct));
    });

    it('lays flat where the sheet has been moved, and after a save and a load', () => {
        const mesh = new HalfEdgeMesh();
        const crease = sSheet(mesh);
        const folded = applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees: 75 });
        const move = new Matrix4().makeRotationAxis(new Vector3(1, 2, 3).normalize(), 0.7).setPosition(5, -2, 3);
        carryGeometryWithVertices(mesh, new Set(mesh.vertices.keys()), move);
        for (const v of mesh.vertices.values()) v.position.applyMatrix4(move);
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(mesh.toJSON())));
        applyCurvedFold(loaded, { creaseEdgeId: folded.creaseEdgeIds[0], degrees: 0 });
        const expected = new HalfEdgeMesh();
        sSheet(expected);
        carryGeometryWithVertices(expected, new Set(expected.vertices.keys()), move);
        for (const v of expected.vertices.values()) v.position.applyMatrix4(move);
        expect(validateMesh(loaded)).toEqual([]);
        expect(shape(loaded).corners).toEqual(shape(expected).corners);
        expect(shape(loaded).edges).toEqual(shape(expected).edges);
    });

    it('refuses a sheet changed since its fold, with the mesh unchanged', () => {
        const mesh = new HalfEdgeMesh();
        const folded = applyCurvedFold(mesh, { creaseEdgeId: sSheet(mesh).id, degrees: 60 });
        // A far corner nudged off the fold.
        const h = mesh.halfEdges.get(folded.creaseEdgeIds[0])!;
        const corner = [...mesh.vertices.values()].sort((a, b) => b.position.z - a.position.z)[0];
        corner.position.z += 0.01;
        const before = JSON.stringify(mesh.toJSON());
        expect(code(() => applyCurvedFold(mesh, { creaseEdgeId: h.id, degrees: 0 }))).toBe('sheet-edited');
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    });

    it('is an undo step each way', async () => {
        const ctx = meshVerbContext(new HalfEdgeMesh());
        const mesh = activeMesh(ctx);
        const crease = sSheet(mesh);
        const flat = JSON.stringify(mesh.toJSON());
        const r = await foldCurvedCrease(ctx, { creaseEdgeId: crease.id, degrees: 50 });
        expect(r.ok).toBe(true);
        const folded = JSON.stringify(mesh.toJSON());
        const back = await foldCurvedCrease(ctx, { creaseEdgeId: r.value!.creaseEdgeIds[0], degrees: 0 });
        expect(back.ok).toBe(true);
        ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(folded);
        ctx.commandManager.undo();
        expect(JSON.stringify(mesh.toJSON())).toBe(flat);
    });
});
