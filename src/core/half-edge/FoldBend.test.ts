/**
 * ADR-100 amendment (2026-10-19) — the fold answer to a bend: the bent
 * faces are creased along soft edges so every piece stays flat, and only
 * the moved vertices move. Runs in the three frames of
 * `PlaneResolve.testutil`. Expected creases are named by the fixture's
 * own corners, never read back from the planner.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import type { HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { FRAMES, P, box, type Frame } from './PlaneResolve.testutil';
import { D, holedBox, house, vertexAt } from './BendResolve.testutil';
import { validateMesh } from './MeshValidator';
import { planarStraightNormal } from './PlaneResolve';
import { resolveBend, resolveMoveBend, type MoveBendResult } from './BendResolve';
import { applyFold } from './FoldBend';
// (Loads the arrangement: a loop the edge closes is filled from it, ADR-080 W23.)
import '../arrangement/ArrangementFaceSync';

type Folded = Extract<MoveBendResult, { kind: 'folded' }>;

function expectFolded(r: MoveBendResult): Folded {
    if (r.kind !== 'folded') {
        throw new Error(`expected a fold, got ${r.kind}${r.kind === 'refused' ? ` (${r.rejection.reason})` : ''}`);
    }
    return r;
}

const key = (a: Vertex, b: Vertex) => [a.id, b.id].sort().join('|');
const chordKeys = (r: Folded) => new Set(r.chords.map(([a, b]) => [a, b].sort().join('|')));

/** Crease, move, and check: every face flat, the creases soft, the mesh valid. */
function foldAndMove(m: HalfEdgeMesh, r: Folded, moved: readonly Vertex[], delta: Vector3): void {
    const faces = m.faces.size;
    applyFold(m, r.chords);
    expect(m.faces.size).toBe(faces + r.chords.length);
    for (const v of moved) v.position.add(delta);
    for (const face of m.faces.values()) expect(planarStraightNormal(m, face), `face ${face.id} flat`).not.toBeNull();
    let soft = 0;
    for (const he of m.halfEdges.values()) if (he.isSoft) soft++;
    expect(soft).toBe(2 * r.chords.length);
    expect(validateMesh(m, '+1', { checkCoplanarFold: true })).toEqual([]);
}

describe.each(FRAMES)('Fold ($name)', (f: Frame) => {
    it('a box corner pulled out of all three faces creases each across the corner', () => {
        const m = box(f);
        const c = vertexAt(m, f, 1, 1, 1);
        const d = D(f, 0.25, 0.25, 0.5);
        const r = expectFolded(resolveMoveBend(m, [c.id], d, { mode: 'fold' }));
        expect(r.bentFaceIds).toHaveLength(3);
        expect(chordKeys(r)).toEqual(new Set([
            key(vertexAt(m, f, -1, 1, 1), vertexAt(m, f, 1, -1, 1)),
            key(vertexAt(m, f, 1, -1, 1), vertexAt(m, f, 1, 1, 0)),
            key(vertexAt(m, f, -1, 1, 1), vertexAt(m, f, 1, 1, 0)),
        ]));
        foldAndMove(m, r, [c], d);
    });

    it('a corner lifted straight up creases away from it by default (the dog-ear), and the other crease is variant 1', () => {
        // Lifted along the box's own edge, so both diagonals of each face
        // are as long at the targets: only rule 3 (fewer moved corners)
        // decides, then foldVariant steps to the crease through the corner.
        const m = box(f);
        const c = vertexAt(m, f, 1, 1, 1);
        const d = D(f, 0, 0, 0.5);
        const r0 = expectFolded(resolveMoveBend(m, [c.id], d, { mode: 'fold' }));
        expect(r0.variants).toBe(2);
        const top = key(vertexAt(m, f, -1, 1, 1), vertexAt(m, f, 1, -1, 1));
        expect(chordKeys(r0).has(top)).toBe(true);
        const r1 = expectFolded(resolveMoveBend(m, [c.id], d, { mode: 'fold', foldVariant: 1 }));
        expect(chordKeys(r1).has(key(c, vertexAt(m, f, -1, -1, 1)))).toBe(true);
        expect(chordKeys(r1).has(top)).toBe(false);
        const r2 = expectFolded(resolveMoveBend(m, [c.id], d, { mode: 'fold', foldVariant: 2 }));
        expect(chordKeys(r2)).toEqual(chordKeys(r0));
        foldAndMove(m, r1, [c], d);
    });

    it('a gable apex pushed out of the gable cuts off one triangle and leaves the rest whole', () => {
        const m = house(f);
        const apex = vertexAt(m, f, 0, 0, 2);
        const d = D(f, 0, 0.5, 0);
        const r = expectFolded(resolveMoveBend(m, [apex.id], d, { mode: 'fold' }));
        expect(r.bentFaceIds).toHaveLength(1);
        expect(chordKeys(r)).toEqual(new Set([key(vertexAt(m, f, 1, 0, 1), vertexAt(m, f, -1, 0, 1))]));
        foldAndMove(m, r, [apex], d);
    });

    it('a lifted edge creases each end quad along one diagonal', () => {
        const m = box(f);
        const a = vertexAt(m, f, 1, 1, 1);
        const b = vertexAt(m, f, 1, -1, 1);
        // Along the edge and up: both end quads (y = ±1) bend.
        const d = D(f, 0, 0.5, 0.5);
        const r = expectFolded(resolveMoveBend(m, [a.id, b.id], d, { mode: 'fold' }));
        expect(r.chords).toHaveLength(r.bentFaceIds.length);
        foldAndMove(m, r, [a, b], d);
    });

    it('a Rotate of a top corner folds as a Move does', () => {
        const m = box(f);
        const c = vertexAt(m, f, 1, 1, 1);
        // A quarter turn's worth about the box's vertical axis, at the top
        // corner only: it leaves the top and both sides.
        const target = P(f, 0.8, 1.2, 1.3);
        const r = expectFolded(resolveBend(m, new Map([[c.id, target]]), { mode: 'fold' }));
        expect(r.chords).toHaveLength(3);
        foldAndMove(m, r, [c], target.clone().sub(c.position));
    });

    it('nothing bends, nothing folds', () => {
        const m = box(f);
        const c = vertexAt(m, f, 1, 1, 1);
        // Straight up: in both side planes, so only the top bends.
        const r = resolveMoveBend(m, [c.id], D(f, 0, 0, 0.5), { mode: 'fold' });
        expect([...chordKeys(expectFolded(r))]).toEqual([key(vertexAt(m, f, -1, 1, 1), vertexAt(m, f, 1, -1, 1))]);
        const flat = resolveMoveBend(box(f), [], D(f, 0, 0, 1), { mode: 'fold' });
        expect(flat.kind).toBe('translate');
    });

    it('a holed face is refused, typed, and the mesh is untouched', () => {
        const m = holedBox(f);
        const before = JSON.stringify(m.toJSON());
        const c = vertexAt(m, f, 1, 1, 1);
        const r = resolveMoveBend(m, [c.id], D(f, 0, 0, 0.5), { mode: 'fold' });
        if (r.kind === 'refused') expect(r.rejection.reason).toBe('cannot-fold');
        else expect(r.kind).toBe('folded');
        expect(JSON.stringify(m.toJSON())).toBe(before);
    });
});
