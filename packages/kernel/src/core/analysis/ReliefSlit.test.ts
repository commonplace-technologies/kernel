/**
 * Relief slits (`ReliefSlit.ts`): placed where asked or at the worst
 * strain, sized from the strain field, with the wedge between the lips.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from '../half-edge/HalfEdgeMesh';
import { makeQuadRuledSurface } from '../half-edge/FaceSurface';
import { loadHostPatchImpl } from '../half-edge/HostPatchCore';
import type { MaterialSpec } from './Material';
import { reliefSlit, type ReliefSlit } from './ReliefSlit';
import { isRefusal, type FabricationRefusal } from './FabricationRefusal';

beforeAll(async () => { await loadHostPatchImpl(); });

/** A 1 × 1 quad with one corner lifted by `h`: a hyperbolic paraboloid. */
function hypar(h: number): Face {
    const mesh = new HalfEdgeMesh();
    const c = [new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(1, 1, h), new Vector3(0, 1, 0)];
    const v1 = mesh.addVertex(c[0]);
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, c[1]);
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, c[2]);
    const { vertex: v4 } = mesh.makeEdgeVertex(v3, c[3]);
    mesh.makeFaceEdge(v4, v1);
    const face = [...mesh.faces.values()][0];
    face.surface = makeQuadRuledSurface(mesh.getFaceHalfEdges(face));
    return face;
}

/** An isotropic sheet that takes `strain` either way. */
const sheet = (strain: number): MaterialSpec => ({
    id: 'test-sheet', name: 'Test sheet', direction: 'none',
    stretch: { along: { tension: strain, compression: strain }, across: { tension: strain, compression: strain } },
    seams: [{ type: 'butt', allowance: 0 }],
    stock: { form: 'sheet', length: 3, width: 2 },
    thickness: 0.001, kerf: 0,
});

const slit = (r: ReliefSlit | FabricationRefusal): ReliefSlit => {
    if (isRefusal(r)) throw new Error(r.message);
    return r;
};

/** The worst strain the whole 0.3 hypar takes, read against a limit it is far over. */
let whole = 0;
beforeAll(() => {
    const unit = 1e-5;
    whole = slit(reliefSlit(hypar(0.3), sheet(unit))).before.worst * unit;
});

describe('reliefSlit', () => {
    it('a piece 20 % over its limit whole: a slit part way along a ruling brings it within, with a gusset', () => {
        const r = slit(reliefSlit(hypar(0.3), sheet(whole / 1.2)));
        expect(r.before.worst).toBeCloseTo(1.2, 3);
        expect(r.after.worst).toBeLessThanOrEqual(1);
        expect(r.withinLimits).toBe(true);
        expect(r.fraction).toBeGreaterThan(0);
        expect(r.fraction).toBeLessThan(1);
        expect(r.length).toBeCloseTo(r.fraction, 1);
        expect(r.at).toBeGreaterThan(0);
        expect(r.at).toBeLessThan(1);
        // A ruled face is longer at its edge than a flat piece can be: the lips cross.
        expect(r.wedge.kind).toBe('gusset');
        expect(r.wedge.width).toBeGreaterThan(0);
        expect(r.wedge.area).toBeGreaterThan(0);
        // The wedge runs from the tip down one lip and back up the other.
        expect(r.wedge.outline[0].distanceTo(r.wedge.outline[r.wedge.outline.length - 1])).toBeLessThan(r.wedge.width + r.length);
        expect(r.outline.length).toBeGreaterThan(4 * 16);
    }, 30_000);

    it('takes the place and the edge it is asked for', () => {
        const r = slit(reliefSlit(hypar(0.3), sheet(whole / 1.2), { at: 0.5, from: 'end' }));
        expect(r.at).toBeCloseTo(0.5, 9);
        expect(r.from).toBe('end');
        expect(r.after.worst).toBeLessThan(r.before.worst);
    }, 30_000);

    it('a piece further over its limit takes a longer slit', () => {
        const near = slit(reliefSlit(hypar(0.3), sheet(whole / 1.05), { at: 0.5, from: 'start' }));
        const far = slit(reliefSlit(hypar(0.3), sheet(whole / 1.5), { at: 0.5, from: 'start' }));
        expect(far.fraction).toBeGreaterThan(near.fraction);
        expect(near.withinLimits && far.withinLimits).toBe(true);
    }, 30_000);

    it('says why there is no slit', () => {
        expect(reliefSlit(hypar(0.3), sheet(whole * 2))).toMatchObject({ code: 'within-limits', message: expect.stringMatching(/needs no slit/) });
        expect(reliefSlit(hypar(0.3), sheet(whole / 1.2), { at: 1.5 })).toMatchObject({ code: 'slit-off-piece', message: expect.stringMatching(/inside the piece/) });
        expect(reliefSlit(hypar(0.3), sheet(whole / 1.2), { span: [0.5, 0.2] })).toMatchObject({ code: 'span-out-of-range', message: expect.stringMatching(/cover part of the face/) });
        // A flat triangle has no rulings to slit along.
        const mesh = new HalfEdgeMesh();
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        expect(reliefSlit([...mesh.faces.values()][0], sheet(0.001))).toMatchObject({ code: 'not-ruled-or-patch', message: expect.stringMatching(/no straight lines or curves/) });
    }, 30_000);
});
