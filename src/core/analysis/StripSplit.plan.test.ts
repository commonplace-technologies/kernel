/**
 * Strip plans (`FlatTolerance.plan`) and a chosen ruling family
 * (`FlatTolerance.ruling`): the fewest equal strips at any count, and
 * adaptive strips each as wide as the tolerance allows. The default
 * is `'equal'` (decision 2026-12-01).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import { splitToTolerance, type FlatTolerance, type StripSplit } from './StripSplit';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A hypar: the bilinear quad over an `L` square with one corner raised `h`. */
function hypar(L: number, h: number): Face {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(L, 0, 0), new Vector3(L, L, h), new Vector3(0, L, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return face;
}

const TOL = 0.001;
const split = (face: Face, extra: Partial<FlatTolerance>): StripSplit =>
    splitToTolerance(face, { mode: 'strain', value: TOL, ...extra } as FlatTolerance)!;

/** Edges run 0 → 1, increasing, one more than the strips; every strip meets the tolerance. */
function expectSound(s: StripSplit): void {
    expect(s.edges).toHaveLength(s.strips + 1);
    expect(s.edges[0]).toBe(0);
    expect(s.edges.at(-1)).toBe(1);
    for (let k = 1; k < s.edges.length; k++) expect(s.edges[k]).toBeGreaterThan(s.edges[k - 1]);
    expect(s.stripStrains).toHaveLength(s.strips);
    expect(s.withinTolerance).toBe(true);
    for (const st of s.stripStrains) expect(st.relative).toBeLessThanOrEqual(TOL);
    expect(Math.max(...s.stripStrains.map((x) => x.relative))).toBe(s.strain.relative);
    expect(s.folds).toHaveLength(s.strips - 1);
}

describe('strip plans', () => {
    it('cuts a steep hypar into fewer strips than doubling, adaptive fewest', () => {
        const face = hypar(1, 0.5);
        const doubling = split(face, { plan: 'doubling' });
        const equal = split(face, { plan: 'equal' });
        const adaptive = split(face, { plan: 'adaptive' });
        for (const s of [doubling, equal, adaptive]) expectSound(s);
        expect(doubling.strips).toBe(16);
        expect(equal.strips).toBeLessThan(doubling.strips);
        expect(adaptive.strips).toBeLessThanOrEqual(equal.strips);
        expect(equal.strips).toBe(11);
    });

    it('adaptive strips share the slack: no sliver at the far end', () => {
        const s = split(hypar(1, 0.5), { plan: 'adaptive' });
        const widths = s.edges.slice(1).map((e, k) => e - s.edges[k]);
        expect(Math.min(...widths)).toBeGreaterThan(0.5 * Math.max(...widths));
    });

    it('equal strips are equal and reproduce as panels; adaptive ones do not claim to', () => {
        const face = hypar(1, 0.5);
        const equal = split(face, { plan: 'equal' });
        equal.edges.forEach((e, k) => expect(e).toBeCloseTo(k / equal.strips, 12));
        expect(equal.panelRule).not.toBeNull();
        expect(split(face, { plan: 'adaptive' }).panelRule).toBeNull();
    });

    it('a gentle hypar is one strip under every plan', () => {
        const face = hypar(1, 0.01);
        for (const plan of ['doubling', 'equal', 'adaptive'] as const) expect(split(face, { plan }).strips).toBe(1);
    });

    it('the heatmap covers adaptive strips at their own widths', () => {
        const s = split(hypar(1, 0.5), { plan: 'adaptive' });
        expect(s.field.relative.length).toBeGreaterThan(0);
        for (let t = 0; t < s.field.relative.length; t++) expect(s.field.relative[t]).toBeLessThanOrEqual(TOL);
    });
});

describe('chosen ruling family', () => {
    it('follows the family it is given', () => {
        const face = hypar(1, 0.5);
        expect(split(face, { ruling: 'u' }).ruling).toBe('u');
        expect(split(face, { ruling: 'v' }).ruling).toBe('v');
        expect(split(face, { followGrain: true }).ruling).toBe('u');
    });
});
