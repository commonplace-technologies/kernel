/**
 * ADR-036 — partial/adjacent-coplanar clip (`CoplanarResolve.
 * clipFragmentByExtent`), the operations the corpus sweep doesn't cover.
 *
 * The `CoplanarBooleanAcceptance.test.ts` parametric sweep gates the
 * **union** of the partial-overlap family (the four edge-flush members flip
 * with this clip). This file adds the **difference** path — which routes the
 * clipped residual through `selectResidual`'s difference column — and pins
 * the clipped result needle-free (the concern, on the new geometry).
 *
 * Root cause the clip fixes: on a partially-overlapping shared plane each
 * operand's whole face classifies `'on'` as one straddling fragment (the
 * frozen Phase-3 `'on'` path never splits it against the opposing face's
 * edges). The earlier atomic rule dropped the whole fragment → holes.
 * The clip splits it into coincident (∩ opposing extent) + residual
 * (∖ extent) and selects each correctly.
 *
 * @see ./CoplanarResolve.ts
 * @see ./CoplanarBooleanAcceptance.test.ts
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Face } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { tessellateMeshForBsp } from './TessellationGateway';
import { buildBspTree } from './BspTree';
import { recombine, type BooleanOp } from './Recombine';
import { assembleBrep } from './AssembleBrep';
import {
    validateMesh,
    computeEulerPoincareCounts,
} from '../half-edge/MeshValidator';
import type { BspPolygon, BspNode } from './BspTree';

interface Prepped {
    polys: BspPolygon[];
    tree: BspNode;
}
function prep(min: Vector3, max: Vector3, id: string): Prepped {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    const polys = tessellateMeshForBsp(mesh, id);
    const tree = buildBspTree(polys);
    if (!tree) throw new Error('null tree');
    return { polys, tree };
}
function booleanMesh(a: Prepped, b: Prepped, op: BooleanOp): HalfEdgeMesh {
    return assembleBrep(recombine(a.polys, b.polys, a.tree, b.tree, op), {
        mergeCoplanar: true,
    });
}
function newellArea2(mesh: HalfEdgeMesh, f: Face): number {
    const vs = mesh.getFaceVertices(f);
    const n = new Vector3();
    for (let i = 0; i < vs.length; i++) {
        const a = vs[i].position;
        const b = vs[(i + 1) % vs.length].position;
        n.x += a.y * b.z - a.z * b.y;
        n.y += a.z * b.x - a.x * b.z;
        n.z += a.x * b.y - a.y * b.x;
    }
    return n.length();
}
function expectNoZeroAreaFaces(mesh: HalfEdgeMesh): void {
    const degen = [...mesh.faces.values()].filter((f) => newellArea2(mesh, f) < 1e-6);
    expect(degen.length, `degenerate faces: ${degen.map((f) => f.id).join(',')}`).toBe(0);
}
function bounds(mesh: HalfEdgeMesh) {
    const min = new Vector3(Infinity, Infinity, Infinity);
    const max = new Vector3(-Infinity, -Infinity, -Infinity);
    for (const v of mesh.vertices.values()) {
        min.min(v.position);
        max.max(v.position);
    }
    return { min, max };
}

// ════════════════════════════════════════════════════════════════════
// Difference — B abuts A on the shared x = 1 plane with a partial y/z
// overlap, but B's interior is on the FAR side (x ∈ [1,2]). The interiors
// meet only on the x = 1 plane (measure-zero contact), so A − B = A.
//
// GUARD (not a teeth test): difference already produced A unchanged before
// the clip — its atomic coincident pick keeps A's whole opposed +x face
// (`onFront === false`). With the clip, A's +x face is instead split into a
// coincident piece + residual pieces routed through `selectResidual`'s
// difference column; this asserts that decomposition still reassembles to
// exactly A (no hole punched, no stray B geometry). The union cases below
// are the teeth (they hole without the clip).
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 — partial-coplanar difference (B on the far side ⇒ A unchanged)', () => {
    const cases: { label: string; bMin: Vector3; bMax: Vector3 }[] = [
        { label: '+y half-offset', bMin: new Vector3(1, 0.5, 0), bMax: new Vector3(2, 1.5, 1) },
        { label: 'diagonal corner-patch', bMin: new Vector3(1, 0.5, 0.5), bMax: new Vector3(2, 1.5, 1.5) },
        { label: 'shrunk interior patch', bMin: new Vector3(1, 0.25, 0.25), bMax: new Vector3(2, 0.75, 0.75) },
    ];
    for (const c of cases) {
        it(`A − B is the clean [0,1]^3 cube — ${c.label}`, () => {
            const a = prep(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
            const b = prep(c.bMin, c.bMax, 'B');
            const mesh = booleanMesh(a, b, 'difference');

            expect(validateMesh(mesh)).toEqual([]);
            const counts = computeEulerPoincareCounts(mesh);
            expect(counts.C).toBe(1);
            expect(counts.G).toBe(0);
            expect(counts.H).toBe(0);
            expect(counts.V - counts.E + counts.F - counts.H).toBe(2);

            // Occupies exactly A's extent — nothing of B's far side survives,
            // no hole punched into A's +x face.
            const { min, max } = bounds(mesh);
            expect(min.x).toBeCloseTo(0);
            expect(min.y).toBeCloseTo(0);
            expect(min.z).toBeCloseTo(0);
            expect(max.x).toBeCloseTo(1);
            expect(max.y).toBeCloseTo(1);
            expect(max.z).toBeCloseTo(1);

            expectNoZeroAreaFaces(mesh);
        });
    }
});

// ════════════════════════════════════════════════════════════════════
// Union — the clipped partial-overlap result must also be needle-free
// (the sliver concern, exercised on the new clip geometry).
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 — partial-coplanar union is needle-free', () => {
    const cases: { label: string; bMin: Vector3; bMax: Vector3 }[] = [
        { label: '+y half-offset', bMin: new Vector3(1, 0.5, 0), bMax: new Vector3(2, 1.5, 1) },
        { label: 'diagonal corner-patch', bMin: new Vector3(1, 0.5, 0.5), bMax: new Vector3(2, 1.5, 1.5) },
        { label: 'corner footprint flush to two edges', bMin: new Vector3(1, 0, 0), bMax: new Vector3(2, 0.5, 0.5) },
    ];
    for (const c of cases) {
        it(`union watertight + needle-free — ${c.label}`, () => {
            const a = prep(new Vector3(0, 0, 0), new Vector3(1, 1, 1), 'A');
            const b = prep(c.bMin, c.bMax, 'B');
            const mesh = booleanMesh(a, b, 'union');
            expect(validateMesh(mesh)).toEqual([]);
            expectNoZeroAreaFaces(mesh);
        });
    }
});
