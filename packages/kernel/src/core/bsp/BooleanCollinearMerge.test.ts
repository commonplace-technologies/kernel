/**
 * ADR-036 — Boolean results carry no redundant degree-2 collinear
 * vertices on merged coplanar faces (a follow-up).
 *
 * After the T-junction reconciliation made the interior-overlap Boolean watertight and the needle gate
 * folded away the zero-area "needle" faces, the merged stacked
 * box-on-slab union was still left with redundant collinear vertices: the
 * BSP splits one operand's faces with the OTHER operand's wall planes, so
 * where B's x=1 / x=2 / y=1 / y=2 planes cross A's far BOUNDARY edges they
 * deposit way-points that — once the coplanar merge fuses the surrounding
 * triangles — sit mid-edge with exactly two collinear incident edges.
 *
 * Concretely, host A's bottom (z=0) came out as an 8-vertex octagon
 *   (3,0)(1,0)(0,0)(0,3)(1,3)(2,3)(3,3)(3,1)
 * with four redundant degree-2 points at (1,0), (1,3), (2,3), (3,1). That
 * is valid topology and NOT a zero-area face (so it never tripped the
 * needle gate) — just non-minimal. A direct-manipulation modeler
 * removes such Steiner points so a coplanar region is bounded by as few
 * edges as its geometry allows.
 *
 * The fix runs {@link ../controller/MergeController.ts#mergeCollinearEdges}
 * over the assembled Boolean result
 * ({@link ./AssembleBrep.ts#assembleBrep}, alongside the existing orphan
 * prune), collapsing every such vertex via `killVertex`. The stacked
 * box-on-slab union drops from 24 vertices to its canonical 16, and A's
 * z=0 bottom from an octagon to its quad.
 *
 * This suite is the forcing-function gate: a merged Boolean result must
 * contain no removable degree-2 collinear vertex, and the motivating case
 * must hit its exact canonical vertex count with rectangular faces.
 *
 * @see ../controller/MergeController.ts
 * @see ./AssembleBrep.ts
 * @see ./BooleanDegenerateFaces.test.ts   (the zero-area gate)
 * @see ./CoplanarBooleanAcceptance.test.ts
 */

import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { Vertex } from '../half-edge/HalfEdgeMesh';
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

// ─── Helpers ────────────────────────────────────────────────────────

interface PreppedOperand {
    polys: BspPolygon[];
    tree: BspNode;
}

function prepCuboid(min: Vector3, max: Vector3, meshId: string): PreppedOperand {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min, max });
    const polys = tessellateMeshForBsp(mesh, meshId);
    const tree = buildBspTree(polys);
    if (!tree) throw new Error(`expected non-null BSP tree for operand ${meshId}`);
    return { polys, tree };
}

function booleanMesh(
    a: PreppedOperand,
    b: PreppedOperand,
    op: BooleanOp,
): HalfEdgeMesh {
    const tris = recombine(a.polys, b.polys, a.tree, b.tree, op);
    return assembleBrep(tris, { mergeCoplanar: true });
}

/** Outgoing-edge degree of `v` via the `h.twin.next` rotation, bounded. */
function vertexDegree(mesh: HalfEdgeMesh, v: Vertex): number {
    if (!v.halfEdge) return 0;
    const max = mesh.halfEdges.size + 1;
    let d = 0;
    let h = v.halfEdge;
    do {
        d++;
        if (d > max) break;
        if (h.twin) h = h.twin.next!;
        else return d; // open boundary — stop counting this fan
    } while (h && h !== v.halfEdge);
    return d;
}

/**
 * Every removable degree-2 collinear vertex in the mesh — a vertex with
 * exactly two incident edges whose chord directions are (anti-)parallel
 * past the same 0.999 dot threshold `MergeController` uses. A minimal
 * B-rep has none; each one is a Steiner point the merge should have
 * dissolved. Returns the offenders (with coordinates) for a readable
 * failure message.
 */
function removableCollinearVertices(mesh: HalfEdgeMesh): string[] {
    const offenders: string[] = [];
    for (const v of mesh.vertices.values()) {
        if (vertexDegree(mesh, v) !== 2) continue;
        const hOut = v.halfEdge!;
        const hIn = hOut.prev!;
        const vPrev = hIn.twin ? hIn.twin.vertex : null;
        if (!vPrev) continue; // open boundary: geometry indeterminate, skip
        const vNext = hOut.vertex;
        const dir1 = new Vector3().subVectors(v.position, vPrev.position).normalize();
        const dir2 = new Vector3().subVectors(vNext.position, v.position).normalize();
        if (dir1.dot(dir2) > 0.999) {
            offenders.push(`(${v.position.x},${v.position.y},${v.position.z})`);
        }
    }
    return offenders;
}

/** Faces whose every vertex lies in the z=plane (within epsilon). */
function facesAtZ(mesh: HalfEdgeMesh, z: number) {
    return [...mesh.faces.values()].filter((f) => {
        const vs = mesh.getFaceVertices(f);
        return vs.length > 0 && vs.every((v) => Math.abs(v.position.z - z) < 1e-9);
    });
}

// ════════════════════════════════════════════════════════════════════
// The motivating case: stacked box-on-slab (interior overlap)
// ════════════════════════════════════════════════════════════════════
//
//   A = [0,3]² × [0,1] (slab),  B = [1,2]² × [1,2] (box on top).
//
// B's four wall planes (x=1, x=2, y=1, y=2) cross A's bottom (z=0) and
// far boundary edges, depositing collinear way-points the coplanar merge
// can't remove on its own. The canonical clean union has 16 vertices.
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 collinear merge — stacked box-on-slab (follow-up)', () => {
    const A = () => prepCuboid(new Vector3(0, 0, 0), new Vector3(3, 3, 1), 'A');
    const B = () => prepCuboid(new Vector3(1, 1, 1), new Vector3(2, 2, 2), 'B');

    it('union collapses to the canonical 16 vertices, watertight, χ = 2', () => {
        const mesh = booleanMesh(A(), B(), 'union');

        // The watertight / single-shell guarantees from still hold.
        expect(validateMesh(mesh)).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(0);
        expect(counts.H).toBe(1); // the holed top frame's inner ring
        expect(counts.V - counts.E + counts.F - counts.H).toBe(2);

        // Canonical minimal vertex count: slab box (8) + top-frame hole
        // ring (4) + B's top corners (4) = 16. Pre-fix this was 24.
        expect(counts.V).toBe(16);
    });

    it('union: host A bottom (z=0) is the canonical 4-vertex quad, not an 8-gon', () => {
        const mesh = booleanMesh(A(), B(), 'union');
        expect(validateMesh(mesh)).toEqual([]);

        const bottoms = facesAtZ(mesh, 0);
        expect(bottoms.length).toBe(1);
        const verts = mesh.getFaceVertices(bottoms[0]);

        // Exactly four corners — the redundant (1,0) (1,3) (2,3) (3,1)
        // wall-plane crossings are gone.
        expect(verts.length).toBe(4);
        const corners = new Set(
            verts.map((v) => `${v.position.x},${v.position.y}`),
        );
        expect(corners).toEqual(new Set(['0,0', '3,0', '3,3', '0,3']));
    });

    it('union leaves no removable degree-2 collinear vertex anywhere', () => {
        const mesh = booleanMesh(A(), B(), 'union');
        const offenders = removableCollinearVertices(mesh);
        expect(
            offenders,
            `expected a minimal B-rep, found ${offenders.length} removable ` +
                `collinear vertices: ${offenders.join(' ')}`,
        ).toEqual([]);
    });

    it('difference A − B is the clean 8-vertex slab (B touches only z=1)', () => {
        // B's interior meets A only on the z=1 plane (measure-zero), so
        // A − B = A — but the BSP still splits A's faces by B's wall
        // planes, depositing the same collinear way-points the merge must
        // dissolve. The minimal slab has exactly 8 vertices / 6 quads.
        const mesh = booleanMesh(A(), B(), 'difference');
        expect(validateMesh(mesh)).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(0);
        expect(counts.H).toBe(0);
        expect(counts.V).toBe(8);
        expect(counts.F).toBe(6);
        expect(removableCollinearVertices(mesh)).toEqual([]);
    });
});

// ════════════════════════════════════════════════════════════════════
// Family sweep — minimality must hold across the shared-plane family
// ════════════════════════════════════════════════════════════════════
//
// The collinear way-point is a wall-plane-vs-boundary-edge artifact, so
// it can surface wherever one operand's planes split the other's faces.
// Sweep the common watertight configurations and assert each merged
// result is free of removable collinear vertices.
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 collinear merge — family sweep (minimal faces everywhere)', () => {
    interface Member {
        readonly label: string;
        readonly aMin: Vector3;
        readonly aMax: Vector3;
        readonly bMin: Vector3;
        readonly bMax: Vector3;
        readonly op: BooleanOp;
    }

    const MEMBERS: readonly Member[] = [
        {
            label: 'abutting unit cubes (union) — shared wall dissolves',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(1, 1, 1),
            bMin: new Vector3(1, 0, 0),
            bMax: new Vector3(2, 1, 1),
            op: 'union',
        },
        {
            label: 'centered small box on big slab (union) — interior overlap',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(4, 4, 1),
            bMin: new Vector3(1.5, 1.5, 1),
            bMax: new Vector3(2.5, 2.5, 2),
            op: 'union',
        },
        {
            label: 'overlapping cubes (union) — true volumetric intersection',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(2, 2, 2),
            bMin: new Vector3(1, 1, 1),
            bMax: new Vector3(3, 3, 3),
            op: 'union',
        },
        {
            label: 'overlapping cubes (difference) — corner bite',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(2, 2, 2),
            bMin: new Vector3(1, 1, 1),
            bMax: new Vector3(3, 3, 3),
            op: 'difference',
        },
    ];

    for (const m of MEMBERS) {
        it(`no removable collinear vertices — ${m.label}`, () => {
            const a = prepCuboid(m.aMin, m.aMax, 'A');
            const b = prepCuboid(m.bMin, m.bMax, 'B');
            const mesh = booleanMesh(a, b, m.op);
            // Only meaningful on a watertight result — guard first.
            expect(validateMesh(mesh)).toEqual([]);
            const offenders = removableCollinearVertices(mesh);
            expect(
                offenders,
                `found ${offenders.length} removable collinear vertices: ` +
                    offenders.join(' '),
            ).toEqual([]);
        });
    }
});
