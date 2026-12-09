/**
 * ADR-083 Phase 2, Wave 1 — the compose feed's dimensional gates are
 * relative to their operand's extent, the same at unit extent:
 *
 *  - `MeshGLConverter`'s strip orientation fallback compares the corners'
 *    raw `|Newell|²` ([L⁴]) with Family 5's deriver (it was an absolute
 *    1e-12, so a wall under ~5e-7 in area kept its strip unchecked);
 *  - its ruling-to-grid-corner match (Σ squared endpoint distance, [L²])
 *    is `(1e-3 · L)²` (it was an absolute 1e-6, ~0.7 mm per endpoint);
 *  - `SweepExact`'s profile basis compares the profile's raw `|Newell|²`
 *    with the same deriver (it was the unsquared `zeroVectorLength`, so a
 *    profile under ~5e-7 in area had no basis and no exact sweep).
 *
 * Wave 2 adds the rail-point bands beside them (rail endpoints distinct,
 * ruling-to-rail-corner coincidence, `(1e-6 · L)²`) and the first grid
 * cell's area floor (`(1e-9 · L²)²`); the torus below runs every one of
 * them on strips with distinct rail ends at each scale.
 *
 * The strip orientation fallback acts only on a self-loop-railed wall whose
 * corners span an area, which no authoring gesture makes (a cylinder's
 * corners lie on its seam), and a wrong ruling match shows only on a strip
 * with curved rulings narrower than ~0.7 mm, so the first two are guarded
 * (the soup stays closed at every scale) rather than shown failing before;
 * the third is shown.
 */
import { beforeAll, describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { revolveProfileFaceted } from './Revolve';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { planExactSweep } from './SweepExact';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { loadHostPatchImpl } from './HostPatchCore';

beforeAll(async () => {
    await loadDevelopedArcEvaluator();
    await loadHostPatchImpl();
});

/** Open directed edges of a soup (a T-junction shows up as a run of them); 0 when closed. */
function countBoundaryEdges(soup: ReturnType<typeof halfEdgeToMeshGL>): number {
    const counts = new Map<string, number>();
    const t = soup.triVerts;
    for (let i = 0; i < t.length; i += 3) {
        for (const [u, v] of [[t[i], t[i + 1]], [t[i + 1], t[i + 2]], [t[i + 2], t[i]]]) {
            counts.set(`${u}>${v}`, (counts.get(`${u}>${v}`) ?? 0) + 1);
        }
    }
    let open = 0;
    for (const [k, n] of counts) {
        const [a, b] = k.split('>');
        if ((counts.get(`${b}>${a}`) ?? 0) !== n) open++;
    }
    return open;
}

/**
 * A torus of 24 strips: a square profile (half-size `0.5·f`) at `5·f` from
 * the axis, revolved a full turn. Each strip's two rulings are ~0.26 of the
 * radius apart; at f = 2e-4 (a ~2 mm model) that is ~0.26 mm.
 */
function torus(f: number): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    const pts = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([dx, dz]) => new Vector3((5 + 0.5 * dx) * f, 0, 0.5 * dz * f));
    const v0 = mesh.addVertex(pts[0]);
    let prev = v0;
    for (let i = 1; i < 4; i++) prev = mesh.makeEdgeVertex(prev, pts[i]).vertex;
    const profile = mesh.makeFaceEdge(prev, v0).face!;
    revolveProfileFaceted(mesh, profile, { origin: new Vector3(), direction: new Vector3(0, 0, 1) }, 24, 2 * Math.PI);
    return mesh;
}

describe.each([
    ['2 mm', 0.002],
    ['unit', 1],
    ['100 m', 100],
])('the compose feed at %s scale behaves as at unit scale', (_label, s) => {
    it('a torus of narrow strips converts to a closed soup', () => {
        // A guard on the ruling-to-corner match: its rulings are straight,
        // so their cached runs are never the grid's length and a wrong
        // match did not show here before either; the soup must stay
        // closed with the relative band at every scale.
        const soup = halfEdgeToMeshGL(torus(s / 10), 1);
        expect(countBoundaryEdges(soup)).toBe(0);
    });

    it('a small disc swept along a line has an exact sweep plan', () => {
        const mesh = new HalfEdgeMesh();
        const face = mesh.makeCircleEdge(new Vector3(), 0.1 * s, new Vector3(1, 0, 0)).face;
        const path = new HalfEdgeMesh();
        const a = path.addVertex(new Vector3(0, 0, 0));
        const b = path.addVertex(new Vector3(s, 0, 0));
        const he = path.makeFaceEdge(a, b, true);
        const h = he.vertex === b ? he : he.twin!;
        const plan = planExactSweep(mesh, face, [h], 'rotation-minimizing');
        expect(plan).not.toBeNull();
        expect(Math.abs(plan!.basis.u.clone().cross(plan!.basis.v).x)).toBeCloseTo(1, 9);
    });
});
