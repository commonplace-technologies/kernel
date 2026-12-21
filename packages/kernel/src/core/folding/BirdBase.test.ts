/**
 * Fold's flat-folded stacks: the traditional bird base (the crane's base,
 * 16 creases: Ku and Demaine 2016, Fig. 8) folds rigidly from the flat
 * sheet to flat (1 degree of freedom), and layers that lie on one
 * another as a drive begins are told apart by the sheet's layer order,
 * not by the solver's hair of noise.
 *
 * Before: a drive that brought an undriven crease shut ended there at
 * `angle-limit`, so a drive of a side of the diamond or a kite line
 * stopped on its last step, a hair short of flat; and a layer lying a hair under
 * another (4e-7 of the sheet, where the solver closes a flat fold) read
 * as passing through it when it lifted off the way it came, so every
 * drive out of a flat-folded square base stopped at once at `contact`.
 */
import { describe, expect, it } from 'vitest';
import { kernelQuery } from '../half-edge/KernelQuery';
import type { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { drawPattern } from './FoldSheet.testutil';
import { planFold, type FoldPlan } from './planFold';
import { PanelContact } from './PanelContact';
import { sweepSide } from './ContactSweep';

const t = 0.5 * Math.tan(Math.PI / 8);
/** A, Mb, B, Mr, C, Mt, D, Ml (the outline), O, then the diamond's corners on the midlines. */
const POINTS: [number, number][] = [
    [0, 0], [0.5, 0], [1, 0], [1, 0.5], [1, 1], [0.5, 1], [0, 1], [0, 0.5],
    [0.5, 0.5], [0.5, t], [1 - t, 0.5], [0.5, 1 - t], [t, 0.5],
];
const [A, B, C, D, O, Pb, Pr, Pt, Pl] = [0, 2, 4, 6, 8, 9, 10, 11, 12];
/** The creases, mountain (`M`) or valley (`V`): the diagonal A–C, the cross to the diamond, the diamond's sides along the diagonal, the kite lines. */
const CREASES: [number, number, 'M' | 'V'][] = [
    [A, O, 'M'], [O, C, 'M'],
    [O, Pb, 'V'], [O, Pt, 'V'], [O, Pl, 'V'], [O, Pr, 'V'],
    [Pl, Pt, 'M'], [Pb, Pr, 'M'],
    [A, Pb, 'V'], [A, Pl, 'V'], [B, Pb, 'V'], [B, Pr, 'V'], [C, Pr, 'V'], [C, Pt, 'V'], [D, Pt, 'V'], [D, Pl, 'V'],
];

function birdBase() {
    const f = drawPattern(POINTS, [0, 1, 2, 3, 4, 5, 6, 7], CREASES.map(([a, b]) => [a, b] as const));
    const edge = (a: number, b: number) =>
        [...f.mesh.halfEdges.values()].find((h) => h.twin?.vertex === f.vertices[a] && h.vertex === f.vertices[b])!;
    for (const [a, b, kind] of CREASES) {
        const h = edge(a, b);
        h.crease = { kind: kind === 'M' ? 'mountain' : 'valley', angle: 180 };
        h.twin!.crease = { kind: kind === 'M' ? 'mountain' : 'valley', angle: 180 };
    }
    return { ...f, edgeId: (a: number, b: number) => edge(a, b).id };
}

const apply = (mesh: HalfEdgeMesh, plan: FoldPlan) => {
    if (!plan.ok) throw new Error(plan.message);
    const p = plan.solver.positions();
    plan.sheet.vertexIds.forEach((id, i) => mesh.vertices.get(id)!.position.set(p[i * 3], p[i * 3 + 1], p[i * 3 + 2]));
};

/** Drive one crease of the bird base from flat to ±180° in 10° steps, its marks choosing the branch; the last plan. */
function foldBy(crease: number) {
    const f = birdBase();
    const [a, b, kind] = CREASES[crease];
    const sign = kind === 'M' ? 1 : -1;
    let plan: FoldPlan | null = null;
    const outcomes: string[] = [];
    for (let d = 10; d <= 180; d += 10) {
        plan = planFold(kernelQuery(f.mesh)!, { faceIds: f.q.faceIds(), angles: [{ edgeId: f.edgeId(a, b), degrees: sign * d }] });
        outcomes.push(plan.ok ? plan.outcome : plan.code);
        if (!plan.ok) break;
        apply(f.mesh, plan);
    }
    return { f, plan: plan!, outcomes };
}

describe('the bird base folds from the flat sheet to flat', () => {
    for (const [name, crease] of [['the diagonal', 0], ['a midline of the cross', 2], ['a side of the diamond', 6], ['a kite line', 8]] as const) {
        it(`driven by ${name}`, () => {
            const { f, plan, outcomes } = foldBy(crease);
            expect(outcomes.every((o) => o === 'reached')).toBe(true);
            if (!plan.ok) throw new Error(plan.message);
            // Every crease shut. Near flat the base turns its other creases
            // as the square root of the driven one's, so they close to
            // about 1e-4 rad as the driven one reaches 180° to 1e-11.
            const q = kernelQuery(f.mesh)!;
            for (const [a, b] of CREASES) {
                const angle = plan.solver.angle(plan.sheet.creaseByEdge.get(q.edgeIdOf(f.edgeId(a, b))!)!);
                expect(Math.PI - Math.abs(angle)).toBeLessThan(1e-3);
            }
            // The base: A and C (the legs) meet 1/√2 from the center, B and D (the flaps) 1 − 1/√2 the other way.
            const at = (v: number) => f.vertices[v].position;
            expect(at(A).distanceTo(at(C))).toBeLessThan(1e-3);
            expect(at(B).distanceTo(at(D))).toBeLessThan(1e-3);
            expect(at(O).distanceTo(at(A))).toBeCloseTo(Math.SQRT1_2, 6);
            expect(at(O).distanceTo(at(B))).toBeCloseTo(1 - Math.SQRT1_2, 6);
            expect(at(A).distanceTo(at(B))).toBeCloseTo(1, 6);
        });
    }
});

describe('layers lying on one another as a drive begins', () => {
    /**
     * A strip of three unit panels Z-folded flat: P0 (the ground), P1
     * back over it, P2 forward over P1, every corner in z = 0 but P2's
     * free end a hair (4e-7) under P0's plane.
     */
    function zStack() {
        const f = drawPattern(
            [[0, 0], [1, 0], [2, 0], [3, 0], [3, 1], [2, 1], [1, 1], [0, 1]],
            [0, 1, 2, 3, 4, 5, 6, 7],
            [[1, 6], [2, 5]],
        );
        const folded = [[0, 0], [1, 0], [0, 0], [1, 0], [1, 1], [0, 1], [1, 1], [0, 1]];
        const at = (lift: number) => {
            const p = new Float64Array(f.sheet.positions.length);
            f.sheet.vertexIds.forEach((id, i) => {
                const k = f.vertices.findIndex((v) => v.id === id);
                p[i * 3] = folded[k][0];
                p[i * 3 + 1] = folded[k][1];
                p[i * 3 + 2] = k === 3 || k === 4 ? lift : 0;
            });
            return p;
        };
        const panelWith = (k: number) => f.sheet.panelVertices.findIndex((loop) => loop.some((v) => f.sheet.vertexIds[v] === f.vertices[k].id));
        const p0 = panelWith(0), p2 = panelWith(3);
        const order = (top: number) => ({ up: [0, 0, 1], above: new Map([[p0 < p2 ? `${p0},${p2}` : `${p2},${p0}`, top]]) });
        return { f, at, p0, p2, order };
    }

    it('lets the top layer lift off, though its end starts a hair under the bottom one', () => {
        const s = zStack();
        const contact = new PanelContact(s.f.sheet);
        contact.begin(s.at(-4e-7), undefined, s.order(s.p2));
        expect(contact.step(s.at(1e-3))).toBe(false);
    });

    it('stops a layer under another from leaving through it', () => {
        const s = zStack();
        const contact = new PanelContact(s.f.sheet);
        contact.begin(s.at(-4e-7), undefined, s.order(s.p0));
        expect(contact.step(s.at(1e-3))).toBe(true);
    });

    it('reads a triangle a hair either side of another as lying on it, and one standing off it to the contact gap', () => {
        const tri = (...p: number[]) => Float64Array.from(p);
        const B = tri(0, 0, 0, 2, 0, 0, 0, 2, 0);
        const lying = tri(0.1, 0.1, 4e-7, 1, 0.1, -4e-7, 0.1, 1, 0);
        const under = tri(0.1, 0.1, -1e-3, 1, 0.1, -1e-3, 0.1, 1, -1e-3);
        // Came down from above and lies there: resting, not through, though a corner is under the plane.
        expect(sweepSide(tri(0.1, 0.1, 1e-3, 1, 0.1, 1e-3, 0.1, 1, 1e-3), lying, B, B, 1e-8, 0, 1e-5)).toEqual({ through: false, resting: 1 });
        // Read to the gap alone, the same corner is past the plane: through.
        expect(sweepSide(tri(0.1, 0.1, 1e-3, 1, 0.1, 1e-3, 0.1, 1, 1e-3), lying, B, B, 1e-8, 0).through).toBe(true);
        // Leaving downwards from lying there, having come from above: through.
        expect(sweepSide(lying, under, B, B, 1e-8, 1, 1e-5).through).toBe(true);
        // A corner coming down on B, the rest standing off it, is read to the gap.
        const corner = tri(0.5, 0.5, -1e-6, 1, 0.5, 1, 0.5, 1, 1);
        expect(sweepSide(tri(0.5, 0.5, 1e-3, 1, 0.5, 1, 0.5, 1, 1), corner, B, B, 1e-8, 0, 1e-5).through).toBe(true);
    });
});
