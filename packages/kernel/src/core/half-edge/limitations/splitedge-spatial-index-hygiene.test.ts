// Regression for docs/limitations/retired/splitedge-spatial-index-hygiene.md
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../../math/linear';
import { HalfEdgeMesh } from '../HalfEdgeMesh';

// ---------------------------------------------------------------------------
// Limitation N: `splitEdge` leaves the spatial index stale — RETIRED 2026-05-27
// ---------------------------------------------------------------------------
//
// **Status: closed 2026-05-27.** The ~10-LOC mitigation called out in
// The limitations list note shipped on 2026-05-27: `splitEdge` now calls
// `spatialIndex.update` for the surviving `edge` / `twin` (whose
// endpoints shortened from A↔B to A↔M and B↔M) and
// `spatialIndex.insert` for the freshly-minted `newEdge` (M→B) and
// `newTwin` (M→A). The regression that follows previously sat as
// `it.fails`; it is now `it` — the assertion passes, confirming the
// fix.
//
// History: discovered while auditing `killVertex`, after the
// `killEdge` fix. The audit confirmed `killVertex` itself doesn't have the
// `killEdge`-style dangling-pointer bug — but the substrate it walks
// through (the post-split mesh) carried this spatial-index hygiene
// gap. The dedicated audit lives at
// `KillVertex.spatialIndex.audit.test.ts`.
//
// Pre-fix failure mode (now closed): after `splitEdge(edge, position)`,
// the new half-edges (`newEdge` = M→B, `newTwin` = M→A) were never
// inserted into the spatial index. A raycast or `query` that probed
// a cell uniquely between M and B found the half-edge by enumeration
// but not by spatial filter — so snapping / picking near the M-end
// of a freshly-split edge could miss it.
// ---------------------------------------------------------------------------
describe('regression: splitEdge leaves spatial index stale — CLOSED 2026-05-27', () => {
    it(
        'splitEdge inserts newEdge into the spatial index — query at a point uniquely between M and B finds newEdge',
        () => {
            // Build a quad with a v0→v1 edge running along the X axis
            // from (0,0,0) to (4,0,0). Split that edge at (2,0,0) to
            // produce a degree-2 midpoint vm. The newEdge (vm→v1)
            // should be findable by spatial query at any point along
            // its geometric extent.
            const mesh = new HalfEdgeMesh();
            const v0 = mesh.addVertex(new Vector3(0, 0, 0));
            const v1 = mesh.addVertex(new Vector3(4, 0, 0));
            const v2 = mesh.addVertex(new Vector3(4, 4, 0));
            const v3 = mesh.addVertex(new Vector3(0, 4, 0));
            mesh.makeFaceEdge(v0, v1);
            mesh.makeFaceEdge(v1, v2);
            mesh.makeFaceEdge(v2, v3);
            mesh.makeFaceEdge(v3, v0);

            const v0v1 = Array.from(mesh.halfEdges.values()).find(
                (he) =>
                    he.twin &&
                    he.twin.vertex === v0 &&
                    he.vertex === v1,
            );
            const vm = mesh.splitEdge(v0v1!, new Vector3(2, 0, 0));

            // Find newEdge (vm → v1) by topology.
            const newEdge = Array.from(mesh.halfEdges.values()).find(
                (he) =>
                    he.twin &&
                    he.twin.vertex === vm &&
                    he.vertex === v1,
            );
            expect(newEdge).toBeDefined();

            // Probe spatial index at (3, 0, 0) — uniquely inside the
            // vm→v1 segment (x ∈ (2, 4) is the new edge's extent).
            // Post-fix: newEdge IS inserted into the spatial index by
            // splitEdge, so the `some` returns true.
            const found = mesh.spatialIndex.query(
                new Vector3(3, 0, 0),
                0.5,
            );
            expect(found.some((item) => item.id === newEdge!.id)).toBe(
                true,
            );
        },
    );
});