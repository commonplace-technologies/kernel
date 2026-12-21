/**
 * ADR-123 D10: FOLD export of a flat sheet with a
 * curved crease. FOLD has no curves, so the crease (and a ring sector's
 * arc sides) is written as straight pieces within the pattern tolerance,
 * with a flat (`F`) crease along the ruling at each corner, the crease's
 * mark on every piece, and a note saying so. It reads back as a sheet.
 */
import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import { HalfEdgeMesh } from '@commonplace-technologies/kernel/step-support';
import type { BezierCurve } from '@commonplace-technologies/kernel/step-support';
import { arcFromThreePoints } from '../../kernel/src/core/math/ArcMath';
import { railPoint } from '@commonplace-technologies/kernel/step-support';
import { CURVED_FOLD_PATTERN_REL } from '../../kernel/src/core/math/tolerances/folding';
import { buildFold } from './foldIO';
import type { FoldDocument } from './FoldFile';
import { foldTextFor } from './foldIO';
import { curvedSheetPattern } from '@commonplace-technologies/kernel/step-support';

const S = [[0, 0], [0.7, 0.45], [1.3, -0.45], [2, 0]];

function sSheet() {
    const mesh = new HalfEdgeMesh();
    const at = (x: number, y: number) => mesh.addVertex(new Vector3(x, y, 0));
    const a = at(0, -1), b = at(2, -1), c = at(2, 0), d = at(2, 1), e = at(0, 1), f = at(0, 0);
    for (const [p, q] of [[a, b], [b, c], [c, d], [d, e], [e, f], [f, a]] as const) mesh.makeFaceEdge(p, q);
    const curve: BezierCurve = { type: 'bezier-cubic', controls: S.map(([x, y]) => new Vector3(x, y, 0)) as BezierCurve['controls'] };
    const crease = mesh.makeBezierEdge(f, c, curve);
    return { mesh, crease, curve };
}

function ringSheet() {
    const mesh = new HalfEdgeMesh();
    const p = (r: number, deg: number) => new Vector3(r * Math.cos((deg * Math.PI) / 180), r * Math.sin((deg * Math.PI) / 180), 0);
    const vs = [0.5, 1, 1.5].map((r) => [mesh.addVertex(p(r, 30)), mesh.addVertex(p(r, 120))]);
    mesh.makeFaceEdge(vs[0][0], vs[1][0]);
    mesh.makeFaceEdge(vs[1][0], vs[2][0]);
    mesh.makeArcEdge(vs[2][0], vs[2][1], arcFromThreePoints(p(1.5, 30), p(1.5, 75), p(1.5, 120)));
    mesh.makeFaceEdge(vs[2][1], vs[1][1]);
    mesh.makeFaceEdge(vs[1][1], vs[0][1]);
    mesh.makeArcEdge(vs[0][1], vs[0][0], arcFromThreePoints(p(0.5, 120), p(0.5, 75), p(0.5, 30)));
    const crease = mesh.makeArcEdge(vs[1][0], vs[1][1], arcFromThreePoints(p(1, 30), p(1, 75), p(1, 120)));
    return { mesh, crease };
}

const docOf = (mesh: HalfEdgeMesh) => {
    const r = foldTextFor(mesh, new Set(), { units: 'm' });
    if (!r.ok) throw new Error(r.message);
    return { doc: JSON.parse(r.text) as FoldDocument, note: r.note };
};

describe('FOLD export of a curved crease', () => {
    it('writes a cubic crease as marked straight pieces with flat rulings between them, and says so', () => {
        const { mesh, crease, curve } = sSheet();
        crease.crease = { kind: 'mountain', angle: 90 };
        crease.twin!.crease = { kind: 'mountain', angle: 90 };
        const { doc, note } = docOf(mesh);
        const a = doc.edges_assignment!;
        const pieces = a.filter((x) => x === 'M').length;
        expect(pieces).toBeGreaterThanOrEqual(4);
        expect(note).toMatch(new RegExp(`${pieces} straight pieces`));
        // A ruling across each panel at each inner corner of the crease.
        expect(a.filter((x) => x === 'F')).toHaveLength(2 * (pieces - 1));
        expect(doc.faces_vertices).toHaveLength(2 * pieces);
        // In the pattern (the sheet's own plane, origin at the crease's
        // start, x along its chord; y up or down as the held face's front
        // falls), every corner of the crease lies on the drawn curve and
        // every chord within the pattern tolerance of it.
        const pattern = curvedSheetPattern(mesh, [crease.face!.id, crease.twin!.face!.id]);
        if (!pattern.ok) throw new Error(pattern.message);
        expect(pattern.pieces).toBe(pieces);
        const ts = [...Array(4001).keys()].map((i) => railPoint(curve, i / 4000));
        const off = (x: number, y: number) => Math.min(...ts.map((p) => Math.min(Math.hypot(p.x - x, p.y - y), Math.hypot(p.x - x, p.y + y))));
        const tol = CURVED_FOLD_PATTERN_REL * 2 * Math.SQRT2;
        for (const h of pattern.mesh.halfEdges.values()) {
            if (!h.crease) continue;
            const p = h.vertex.position, q = h.twin!.vertex.position;
            expect(off(p.x, p.y)).toBeLessThan(1e-6);
            expect(off((p.x + q.x) / 2, (p.y + q.y) / 2)).toBeLessThanOrEqual(tol);
        }
        // It reads back as a flat sheet of that many faces.
        const back = buildFold(JSON.stringify(doc), 'sheet');
        expect(back.ok).toBe(true);
        if (back.ok) expect((back.built[0].mesh as HalfEdgeMesh).faces.size).toBe(2 * pieces);
    });

    it('writes a ring sector with its arcs as straight pieces, rulings radial', () => {
        const { mesh } = ringSheet();
        const { doc, note } = docOf(mesh);
        const a = doc.edges_assignment!;
        const flat = a.filter((x) => x === 'F').length;
        // An unmarked crease is written flat too: its pieces and the rulings.
        const pieces = (flat + 2) / 3;
        expect(Number.isInteger(pieces)).toBe(true);
        expect(note).toMatch(new RegExp(`${pieces} straight pieces`));
        expect(doc.faces_vertices).toHaveLength(2 * pieces);
    });

    it("writes a folded curved sheet laid flat, from the state it keeps", async () => {
        const { mesh, crease } = sSheet();
        const { applyCurvedFold } = await import('../../kernel/src/core/verbs/curvedFoldVerb');
        const flat = docOf(mesh).doc;
        applyCurvedFold(mesh, { creaseEdgeId: crease.id, degrees: 60 });
        const { doc, note } = docOf(mesh);
        expect(note).toMatch(/straight pieces/);
        // The same crease pattern as the sheet had flat.
        expect(doc.edges_assignment).toEqual(flat.edges_assignment);
        // The same pieces, wherever the pattern is laid.
        const lengths = (d: typeof doc) => d.edges_vertices!.map(([i, j]) => {
            const [p, q] = [d.vertices_coords![i], d.vertices_coords![j]];
            return Math.round(Math.hypot(q[0] - p[0], q[1] - p[1]) * 1e6);
        }).sort((x, y) => x - y);
        expect(lengths(doc)).toEqual(lengths(flat));
    });
});
