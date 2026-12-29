/**
 * A trimmed-rail face with a zero-angle corner is read alike in every
 * frame, and a corner is let through as one only where its edges are
 * truly tangent and keep to one side of each other.
 *
 * The fixture is an oblique cone cut by a right cylinder whose cap is in
 * the plane of the cone's top and whose rim touches the top's rim from
 * inside. The cone's side keeps a corner of zero angle where the two rims
 * touch: the top rim arrives, and the curve where the cylinder's wall
 * cuts the cone leaves back along it. Built in this frame, the side's
 * `(u, v)` ring crossed itself between the two edges' chords a hair from
 * the corner, and the face was refused here and not in others.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { Matrix4, Quaternion, Vector3 } from '../math/linear';
import { loadKernel, move } from '../../kernel';
import { HalfEdgeMesh, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { meshVerbContext } from '../kernelApi';
import { validateMesh } from './MeshValidator';
import { sampleHalfEdgeAtParameters } from './EdgeTessellation';
import { loopPoints, railCuspPairs } from './TrimmedRailCusp';

beforeAll(async () => { await loadKernel(); });

const FIXTURE = JSON.parse(readFileSync(new URL('./TrimmedRailCusp.fixture.json', import.meta.url), 'utf8'));

describe('a trimmed-rail face with a zero-angle corner', () => {
    it('is valid in the frame it was built in', () => {
        const m = new HalfEdgeMesh();
        m.fromJSON(FIXTURE);
        expect(validateMesh(m)).toEqual([]);
    });

    it.each([1, 2, 3, 4, 5, 6])('is valid moved and turned (frame %i)', async (k) => {
        const m = new HalfEdgeMesh();
        m.fromJSON(FIXTURE);
        const axis = new Vector3(1, (k % 3) - 1, k / 4).normalize();
        const matrix = new Matrix4().makeTranslation(3 * k, -2 * k, k)
            .multiply(new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromAxisAngle(axis, 0.9 * k)));
        const r = await move(meshVerbContext(m), { matrix });
        expect(r.ok).toBe(true);
        expect(validateMesh(m)).toEqual([]);
    });
});

// ─── The corner reading on its own ───────────────────────────────

const SAMPLES = 16;
const BAND = 1e-9;

type Stub = { vertex: { position: Vector3 }; twin: Stub | null; curve: unknown };

/**
 * A loop P → W → E → P: the edge arriving at the corner W has `curve`
 * (from P to W), the edge leaving it is the straight run W → E along x.
 */
function corner(curve: { type: string; controls?: Vector3[] }, p: Vector3) {
    const at = (position: Vector3) => ({ position });
    const P = at(p), W = at(new Vector3(0, 0, 0)), E = at(new Vector3(1, 0, 0));
    const half = (from: { position: Vector3 }, to: { position: Vector3 }, c: unknown): Stub => {
        const h: Stub = { vertex: to, twin: null, curve: c };
        h.twin = { vertex: from, twin: h, curve: c };
        return h;
    };
    const loop = [half(P, W, curve), half(W, E, { type: 'line' }), half(E, P, { type: 'line' })] as unknown as HalfEdge[];
    const params = Array.from({ length: SAMPLES + 1 }, (_, i) => i / SAMPLES);
    const { pts, starts } = loopPoints(loop, (he) => sampleHalfEdgeAtParameters(he, params));
    const allowed = railCuspPairs(loop, pts, starts, pts.map((_, i) => i), (_v: Vertex) => BAND);
    // Ring segment `SAMPLES - 2` lies on the arriving edge, an eighth of its way from W; segment
    // `SAMPLES + 1` on the leaving edge, as far from W; segment 0 on the arriving edge at P.
    return { near: allowed(SAMPLES - 2, SAMPLES + 1), far: allowed(0, SAMPLES + 1) };
}

const bezier = (end: Vector3, bend: number) => ({
    type: 'bezier-cubic',
    controls: [end, new Vector3(2 / 3, bend, 0), new Vector3(1 / 3, 0, 0), new Vector3(0, 0, 0)],
});

describe('railCuspPairs', () => {
    it('lets the chords of a tangent cusp cross near its corner, and only there', () => {
        const r = corner(bezier(new Vector3(1, 0.3, 0), 0.1), new Vector3(1, 0.3, 0));
        expect(r.near).toBe(true);
        expect(r.far).toBe(false);
    });

    it('does not take a narrow corner that is not tangent for a cusp', () => {
        for (const rise of [1e-2, 1e-3, 1e-4]) {
            const r = corner({ type: 'line' }, new Vector3(1, rise, 0));
            expect(r.near, `rise ${rise}`).toBe(false);
        }
    });

    it('does not take a tangent corner whose edges cross for a cusp', () => {
        // Leaves W along x above the leaving edge, and crosses it at x ≈ 0.23.
        const r = corner(bezier(new Vector3(1, -1, 0), 0.1), new Vector3(1, -1, 0));
        expect(r.near).toBe(false);
    });
});
