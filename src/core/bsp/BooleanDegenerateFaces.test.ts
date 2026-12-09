/**
 * ADR-036 — Boolean results carry no zero-area "needle" faces.
 *
 * After the T-junction reconciliation made the interior-overlap
 * Boolean watertight, the merged stacked box-on-slab result still
 * retained two zero-area "needle" faces — triangles whose three vertices
 * are collinear — on host A's bottom (z = 0) along the lines where B's
 * wall planes cross (x = 1 and y = 1): e.g. (1,3,0)(1,2,0)(1,1,0) and
 * (2,1,0)(3,1,0)(1,1,0).
 *
 * Root cause: the reconciliation fan-triangulates each reconciled polygon
 * from vertex 0, and a reconciliation way-point collinear with the fan
 * apex yields a zero-area fan triangle ({@link ./AssembleBrep.ts}). The
 * coplanar-merge pass ({@link ../controller/MergeController.ts}) then
 * skipped that needle: its Newell normal vanishes, so the pre-fix
 * `areFacesCoplanar` scored it non-coplanar with every neighbor and never
 * folded it in. The needles are tolerated by `validateMesh` (no zero-area
 * rule) and don't break watertightness / C / G / H / χ — but a degenerate
 * face in a Boolean result is a quality smell.
 *
 * The fix generalizes the coplanar-merge's coplanarity predicate: a
 * zero-area straight-edged sliver has no plane of its own, so it is
 * trivially coplanar with — and folds into — any real neighbor. (A
 * curved-edge planar face such as a half-disk cap is NOT a sliver and is
 * left untouched; the `MergeController.test.ts` ruled-face guard pins
 * that.)
 *
 * This suite is the forcing-function gate for the follow-up: every Boolean
 * result it builds must contain zero zero-area faces. It deliberately
 * spans the abutting / stacked / coincident / disjoint family so a needle
 * surfacing in any of them — not just the one first diagnosed — fails
 * here.
 *
 * @see ../controller/MergeController.ts
 * @see ./AssembleBrep.ts
 * @see ./CoplanarBooleanAcceptance.test.ts
 */

// The edit lane, registered at load: this file builds meshes as it is collected (its first-paint rule).
import '../kernel';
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
// Fixtures built at module scope extrude: register the builders first.
import '../half-edge/CurvedSurfaceBuilders';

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

/**
 * Twice the Newell area of a face's outer loop — `|Σ vᵢ × vᵢ₊₁|`. A
 * planar face's value is `2 × area`; a needle (collinear vertices) is
 * exactly 0. Winding-agnostic (magnitude), so it works regardless of
 * which way the loop runs.
 */
function newellAreaTimesTwo(mesh: HalfEdgeMesh, face: Face): number {
    const verts = mesh.getFaceVertices(face);
    const n = new Vector3();
    for (let i = 0; i < verts.length; i++) {
        const a = verts[i].position;
        const b = verts[(i + 1) % verts.length].position;
        n.x += a.y * b.z - a.z * b.y;
        n.y += a.z * b.x - a.x * b.z;
        n.z += a.x * b.y - a.y * b.x;
    }
    return n.length();
}

/**
 * Assert no face in the mesh is degenerate (zero area). The smallest real
 * face anywhere in these unit-scale box Booleans has area ≥ ~0.25, so a
 * threshold of 1e-6 on `2 × area` cleanly separates a real face (≥ ~0.5)
 * from a needle (exactly 0) with orders of magnitude of margin.
 */
const AREA2_EPS = 1e-6;
function expectNoZeroAreaFaces(mesh: HalfEdgeMesh): void {
    const degenerate = [...mesh.faces.values()]
        .map((f) => ({
            id: f.id,
            area2: newellAreaTimesTwo(mesh, f),
            verts: mesh
                .getFaceVertices(f)
                .map((v) => `(${v.position.x},${v.position.y},${v.position.z})`)
                .join(' '),
        }))
        .filter((r) => r.area2 < AREA2_EPS);
    expect(
        degenerate,
        `expected zero degenerate (zero-area) faces, found ${degenerate.length}: ` +
            degenerate.map((d) => `${d.id} [${d.verts}]`).join('; '),
    ).toEqual([]);
}

// ════════════════════════════════════════════════════════════════════
// The motivating case: stacked box-on-slab (interior overlap)
// ════════════════════════════════════════════════════════════════════
//
//   A = [0,3]² × [0,1] (slab),  B = [1,2]² × [1,2] (box on top).
//
// B's four wall planes (x = 1, x = 2, y = 1, y = 2) cross A's bottom
// (z = 0) and split it during BSP classification; the reconciliation
// fan-triangulation leaves zero-area needles on the x = 1 / y = 1 lines.
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 needle faces — stacked box-on-slab (follow-up)', () => {
    const A = () => prepCuboid(new Vector3(0, 0, 0), new Vector3(3, 3, 1), 'A');
    const B = () => prepCuboid(new Vector3(1, 1, 1), new Vector3(2, 2, 2), 'B');

    it('union retains no zero-area needle faces', () => {
        const mesh = booleanMesh(A(), B(), 'union');

        // The watertight / topology guarantees from still hold …
        expect(validateMesh(mesh)).toEqual([]);
        const counts = computeEulerPoincareCounts(mesh);
        expect(counts.C).toBe(1);
        expect(counts.G).toBe(0);
        expect(counts.H).toBe(1); // the holed top frame's inner ring
        const chi = counts.V - counts.E + counts.F - counts.H;
        expect(chi).toBe(2);

        // … and the merged result is now free of degenerate faces.
        expectNoZeroAreaFaces(mesh);
    });

    it('difference A − B retains no zero-area needle faces', () => {
        const mesh = booleanMesh(A(), B(), 'difference');
        expect(validateMesh(mesh)).toEqual([]);
        expectNoZeroAreaFaces(mesh);
    });
});

// ════════════════════════════════════════════════════════════════════
// Family sweep — needles must not appear in ANY shared-plane Boolean
// ════════════════════════════════════════════════════════════════════
//
// The needle is a reconciliation / fan-triangulation artifact, so it
// could in principle surface wherever one operand's planes split the
// other's faces. Sweep the common configurations and assert each merged
// result is watertight AND needle-free.
// ════════════════════════════════════════════════════════════════════

describe('ADR-036 needle faces — family sweep (no needles in any case)', () => {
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
            label: 'fully-coincident cubes (union)',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(1, 1, 1),
            bMin: new Vector3(0, 0, 0),
            bMax: new Vector3(1, 1, 1),
            op: 'union',
        },
        {
            label: 'disjoint cubes (union) — no coplanarity at all',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(1, 1, 1),
            bMin: new Vector3(5, 5, 5),
            bMax: new Vector3(6, 6, 6),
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
            label: 'overlapping cubes (difference) — true volumetric intersection',
            aMin: new Vector3(0, 0, 0),
            aMax: new Vector3(2, 2, 2),
            bMin: new Vector3(1, 1, 1),
            bMax: new Vector3(3, 3, 3),
            op: 'difference',
        },
    ];

    for (const m of MEMBERS) {
        it(`no zero-area faces — ${m.label}`, () => {
            const a = prepCuboid(m.aMin, m.aMax, 'A');
            const b = prepCuboid(m.bMin, m.bMax, 'B');
            const mesh = booleanMesh(a, b, m.op);
            // Only meaningful on a watertight result — guard first.
            expect(validateMesh(mesh)).toEqual([]);
            expectNoZeroAreaFaces(mesh);
        });
    }
});

// ════════════════════════════════════════════════════════════════════
// Order independence — the sliver fold must not depend on merge order
// ════════════════════════════════════════════════════════════════════
//
// Each needle shares its long edge with one neighbor (P) and a
// two-edge chain (subdivided at a degree-2 midpoint M) with the other
// (Q). Folding the sliver in then merging P–Q across that chain is a
// multi-edge-chain merge — the kind of step whose cleanliness can depend
// on the order `mergeCoplanarFaces` visits edges (cf. the ADR-053
// order-independence discipline). The merge candidate order is the mesh's
// half-edge insertion order, which is the recombined-triangle order. So
// shuffling that triangle list before assembly exercises every merge
// order through the real pipeline; the result must be watertight,
// needle-free, and topologically identical (no spur left at M ⇒ same V/E/F)
// regardless of seed.
// ════════════════════════════════════════════════════════════════════

/** Deterministic Fisher–Yates shuffle from a seeded mulberry32 generator (no Math.random). */
function seededShuffle<T>(arr: T[], seed: number): T[] {
    const out = arr.slice();
    let s = (seed * 2654435761) >>> 0;
    const next = () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = s;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
    };
    for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(next() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
}

describe('ADR-036 needle faces — fold is order-independent (stacked box-on-slab)', () => {
    const A = () => prepCuboid(new Vector3(0, 0, 0), new Vector3(3, 3, 1), 'A');
    const B = () => prepCuboid(new Vector3(1, 1, 1), new Vector3(2, 2, 2), 'B');

    // Reference counts from the canonical (unshuffled) assembly.
    const reference = (() => {
        const tris = recombine(A().polys, B().polys, A().tree, B().tree, 'union');
        const mesh = assembleBrep(tris, { mergeCoplanar: true });
        return { tris, counts: computeEulerPoincareCounts(mesh) };
    })();

    for (const seed of [1, 2, 7, 13, 42, 99, 2026]) {
        it(`union is clean + needle-free under triangle order seed ${seed}`, () => {
            const shuffled = seededShuffle(reference.tris, seed);
            const mesh = assembleBrep(shuffled, { mergeCoplanar: true });

            expect(validateMesh(mesh)).toEqual([]);
            expectNoZeroAreaFaces(mesh);

            // Topologically identical to the reference — a spur left at a
            // degree-2 midpoint would change E/F, so equal counts prove the
            // chain merged cleanly for this order too.
            const counts = computeEulerPoincareCounts(mesh);
            expect(counts).toEqual(reference.counts);
        });
    }
});
