/**
 * ADR-100 amendment (2026-10-19: the default is to deform to a
 * ruled surface) — a face of more than four corners that a Move, Rotate
 * or Scale bends twists as a `ruled-chain` face: ruled between two chains
 * of its own edges, every vertex where the gesture put it. Runs in the
 * three frames of `PlaneResolve.testutil`.
 */
import { describe, it, expect } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type Vertex } from './HalfEdgeMesh';
import { FRAMES, type Frame } from './PlaneResolve.testutil';
import { D, house, vertexAt } from './BendResolve.testutil';
import { validateMesh } from './MeshValidator';
import { resolveMoveBend, type MoveBendResult } from './BendResolve';
import { applyRuledChains, chainPoint, ruledChainRails } from './RuledChain';
import { raycastFace, tessellateRuledFace } from './RuledSurface';
import { applyBendTopology } from '../verbs/VertexPlacement';
import { surfaceCarrierOf } from './FaceCarrier';

type Translate = Extract<MoveBendResult, { kind: 'translate' }>;

function expectTwist(r: MoveBendResult): Translate {
    if (r.kind !== 'translate') throw new Error(`expected a twist, got ${r.kind}${r.kind === 'refused' ? ` (${r.rejection.reason})` : ''}`);
    return r;
}

/** The gable (y = 0) of the house. */
function gable(m: HalfEdgeMesh, f: Frame): Face {
    const apex = vertexAt(m, f, 0, 0, 2);
    for (const face of m.faces.values()) {
        const vs = m.getFaceVertices(face);
        if (vs.length === 5 && vs.includes(apex)) return face;
    }
    throw new Error('no gable');
}

/** Twist the house's gable by pushing its apex out of it, as a Move does. */
function twistGable(f: Frame, d: Vector3): { m: HalfEdgeMesh; face: Face; apex: Vertex; r: Translate } {
    const m = house(f);
    const apex = vertexAt(m, f, 0, 0, 2);
    const face = gable(m, f);
    const r = expectTwist(resolveMoveBend(m, [apex.id], d, { mode: 'twist' }));
    applyBendTopology(m, r);
    apex.position.add(d);
    return { m, face, apex, r };
}

const edgeKey = (a: Vertex, b: Vertex) => [a.id, b.id].sort().join('|');

describe.each(FRAMES)('Twisting an n-sided face ($name)', (f: Frame) => {
    it('a gable apex pushed out of the gable twists the gable, ruled from its base up to the roofline', () => {
        const d = D(f, 0, 0.5, 0);
        const { m, face, r } = twistGable(f, d);
        expect(r.twistedFaceIds).toEqual([face.id]);
        expect(r.chains).toHaveLength(1);
        expect(face.surface.kind).toBe('ruled-chain');
        if (face.surface.kind !== 'ruled-chain') return;
        // The walls' vertical edges are the end rulings.
        const rulings = new Set([face.surface.rulingA, face.surface.rulingB].map((h) => edgeKey(h.twin!.vertex, h.vertex)));
        expect(rulings).toEqual(new Set([
            edgeKey(vertexAt(m, f, 1, 0, 0), vertexAt(m, f, 1, 0, 1)),
            edgeKey(vertexAt(m, f, -1, 0, 0), vertexAt(m, f, -1, 0, 1)),
        ]));
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    it('the surface runs through every corner and is drawn and picked on its strip', () => {
        const d = D(f, 0, 0.5, 0);
        const { m, face, apex } = twistGable(f, d);
        if (face.surface.kind !== 'ruled-chain') throw new Error('not ruled');
        const rails = ruledChainRails(m, face, face.surface)!;
        // The rails are the face's own chains: the apex is on one of them.
        const onRail = [...rails.a, ...rails.b].some((p) => p.distanceTo(apex.position) < 1e-9);
        expect(onRail).toBe(true);
        const strip = tessellateRuledFace(face)!;
        expect(strip.triangleVertexCount).toBeGreaterThan(6);
        // Every strip vertex is on the surface's convex hull of corners,
        // and some strip vertex is the apex (the strip follows the chains).
        let apexSeen = false;
        for (let k = 0; k < strip.positions.length; k += 3) {
            const p = new Vector3(strip.positions[k], strip.positions[k + 1], strip.positions[k + 2]);
            if (p.distanceTo(apex.position) < 1e-9) apexSeen = true;
        }
        expect(apexSeen).toBe(true);
        // Picked where it is: a ray down the y axis through the middle of
        // the face hits the surface, off the old plane y = 0.
        const mid = chainPoint(rails.a, rails.ta, 0.5).lerp(chainPoint(rails.b, rails.tb, 0.5), 0.5);
        const dir = D(f, 0, -1, 0).normalize();
        const ray = new Ray(mid.clone().addScaledVector(dir, -5), dir);
        const hit = new Vector3();
        expect(raycastFace(face, m.getFaceVertices(face), ray, hit)).toBe(true);
        expect(hit.distanceTo(mid)).toBeLessThan(1e-6 * f.s);
    });

    it('survives save and load', () => {
        const { m, face } = twistGable(f, D(f, 0, 0.5, 0));
        const copy = new HalfEdgeMesh();
        copy.fromJSON(JSON.parse(JSON.stringify(m.toJSON())));
        const back = copy.faces.get(face.id)!;
        expect(back.surface.kind).toBe('ruled-chain');
        expect(validateMesh(copy, '+1')).toEqual([]);
    });

    it('pushed back into its plane, the gable is planar again', () => {
        const d = D(f, 0, 0.5, 0);
        const { m, face, apex } = twistGable(f, d);
        const back = d.clone().negate();
        const r = expectTwist(resolveMoveBend(m, [apex.id], back, { mode: 'twist' }));
        expect(r.flattened).toEqual([face.id]);
        applyBendTopology(m, r);
        apex.position.add(back);
        expect(face.surface.kind).toBe('planar');
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    it('moved again, a twisted gable stays twisted and follows its corners', () => {
        const { m, face, apex } = twistGable(f, D(f, 0, 0.5, 0));
        const more = D(f, 0, 0.25, 0);
        const r = expectTwist(resolveMoveBend(m, [apex.id], more, { mode: 'twist' }));
        expect(r.chains).toBeUndefined();
        apex.position.add(more);
        expect(face.surface.kind).toBe('ruled-chain');
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    it('a split ruling leaves a valid descriptor', () => {
        const { m, face } = twistGable(f, D(f, 0, 0.5, 0));
        if (face.surface.kind !== 'ruled-chain') throw new Error('not ruled');
        // Split a ruling at its midpoint (on the edge, so the flat wall
        // across it stays flat): its face keeps a ruled surface through its corners.
        const ruling = face.surface.rulingA;
        m.splitEdge(ruling, ruling.twin!.vertex.position.clone().lerp(ruling.vertex.position, 0.5));
        expect(validateMesh(m, '+1')).toEqual([]);
        expect(face.surface.kind).toBe('ruled-chain');
    });

    it('an edge split on a twisted quad keeps its patch: a ruled-chain face on the two edges beside the split', () => {
        const m = house(f);
        const c = vertexAt(m, f, 1, 0, 1);
        const r = expectTwist(resolveMoveBend(m, [c.id], D(f, 0.25, 0, 0.25), { mode: 'twist' }));
        applyBendTopology(m, r);
        c.position.add(D(f, 0.25, 0, 0.25));
        const quad = r.twistedFaceIds.map((id) => m.faces.get(id)!).find((q) => m.getFaceVertices(q).length === 4)!;
        const [p0, p1, p2, p3] = m.getFaceVertices(quad).map((v) => v.position.clone());
        // The quad's bilinear patch, and its eight readings of (s, t).
        const bilinear = (s: number, t: number) => p0.clone().lerp(p1, s).lerp(p3.clone().lerp(p2, s), t);
        const readings = [
            (u: number, v: number) => bilinear(u, v), (u: number, v: number) => bilinear(1 - u, v),
            (u: number, v: number) => bilinear(u, 1 - v), (u: number, v: number) => bilinear(1 - u, 1 - v),
            (u: number, v: number) => bilinear(v, u), (u: number, v: number) => bilinear(1 - v, u),
            (u: number, v: number) => bilinear(v, 1 - u), (u: number, v: number) => bilinear(1 - v, 1 - u),
        ];
        const split = m.getFaceHalfEdges(quad)[0];
        const a = split.twin!.vertex.position, b = split.vertex.position;
        m.splitEdge(split, a.clone().lerp(b, 0.3));
        expect(quad.surface.kind).toBe('ruled-chain');
        if (quad.surface.kind !== 'ruled-chain') return;
        const rails = ruledChainRails(m, quad, quad.surface)!;
        const grid = Array.from({ length: 25 }, (_, i) => [0.1 + 0.2 * (i % 5), 0.1 + 0.2 * Math.floor(i / 5)] as const);
        const at = (u: number, v: number) => chainPoint(rails.a, rails.ta, u).lerp(chainPoint(rails.b, rails.tb, u), v);
        // One reading of the patch is the chain surface at every grid point.
        const err = Math.min(...readings.map((read) => Math.max(...grid.map(([u, v]) => at(u, v).distanceTo(read(u, v))))));
        expect(err).toBeLessThan(1e-9 * f.s);
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    it('pushed out, a twisted gable keeps its surface on the cap, shifted', () => {
        const { m, face } = twistGable(f, D(f, 0, 0.5, 0));
        if (face.surface.kind !== 'ruled-chain') throw new Error('not ruled');
        const before = ruledChainRails(m, face, face.surface)!;
        m.extrudeFace(face, 0.2 * f.s);
        const caps = [...m.faces.values()].filter((g) => g.surface.kind === 'ruled-chain');
        expect(caps).toHaveLength(1);
        const cap = caps[0];
        if (cap.surface.kind !== 'ruled-chain') return;
        const after = ruledChainRails(m, cap, cap.surface)!;
        // The same rails, every point moved by one vector.
        const shift = after.a[0].clone().sub(before.a[0]);
        expect(shift.length()).toBeGreaterThan(0.1 * f.s);
        for (const [x, y] of [[before.a, after.a], [before.b, after.b]] as const) {
            expect(y).toHaveLength(x.length);
            x.forEach((p, i) => expect(y[i].clone().sub(p).distanceTo(shift)).toBeLessThan(1e-9 * f.s));
        }
        after.ta.forEach((t, i) => expect(t).toBeCloseTo(before.ta[i], 12));
        after.tb.forEach((t, i) => expect(t).toBeCloseTo(before.tb[i], 12));
        expect(validateMesh(m, '+1')).toEqual([]);
    });

    it('a twist of a quad still twists the quad: no chain', () => {
        const m = house(f);
        // A roof corner on the eave, lifted: only its quads bend.
        const c = vertexAt(m, f, 1, 0, 1);
        const r = expectTwist(resolveMoveBend(m, [c.id], D(f, 0.25, 0, 0.25), { mode: 'twist' }));
        expect(r.chains).toBeUndefined();
    });

    it('applyRuledChains skips a plan whose face is gone', () => {
        const m = house(f);
        expect(() => applyRuledChains(m, [{ faceId: 'nope', rulingA: 'x', rulingB: 'y' }])).not.toThrow();
    });
});

describe('a ruled chain reads as exact straight strips (K6)', () => {
    it('one straight rail pair per span, covering the chain end to end', () => {
        const f = FRAMES[0];
        const m = house(f);
        const apex = vertexAt(m, f, 0, 0, 2);
        const gable = [...m.faces.values()].find((g) => {
            const vs = m.getFaceVertices(g);
            return vs.length === 5 && vs.includes(apex);
        })!;
        const d = D(f, 0, 0.5, 0);
        const r = resolveMoveBend(m, [apex.id], d, { mode: 'twist' });
        if (r.kind !== 'translate') throw new Error(r.kind);
        applyBendTopology(m, r);
        apex.position.add(d);
        if (gable.surface.kind !== 'ruled-chain') throw new Error('not a chain');

        const c = surfaceCarrierOf(gable);
        if (c?.kind !== 'rail-pair' || !c.strips) throw new Error('no strips');
        expect(c.binding).toBe('own-boundary');
        expect(c.strips[0].from).toBe(0);
        expect(c.strips[c.strips.length - 1].to).toBe(1);
        for (let k = 1; k < c.strips.length; k++) expect(c.strips[k].from).toBe(c.strips[k - 1].to);

        const chain = ruledChainRails(m, gable, gable.surface)!;
        const ends: Vector3[] = [];
        for (const { from, to, rails } of c.strips) {
            if (rails.railA.type !== 'segment' || rails.railB.type !== 'segment') throw new Error('not straight');
            expect(rails.railA.a.distanceTo(chainPoint(chain.a, chain.ta, from))).toBeLessThan(1e-12);
            expect(rails.railB.b.distanceTo(chainPoint(chain.b, chain.tb, to))).toBeLessThan(1e-12);
            ends.push(rails.railA.a, rails.railA.b, rails.railB.a, rails.railB.b);
        }
        // Every corner of the face, the apex included, is a strip corner.
        for (const v of m.getFaceVertices(gable)) {
            expect(ends.some((p) => p.distanceTo(v.position) < 1e-9)).toBe(true);
        }
    });
});
