import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { invalidateFaceSimpleCache } from './MeshFaceSimple';

/**
 * Validator rule 13 detects the figure-eight face-
 * loop corruption that `sortEdgesAtVertex` produces at non-coplanar
 * 3+ degree corners. Rule 13 reads through `face.isSimpleCache` via
 * `mesh.isFaceOuterLoopSimple(face)` so it only re-walks the loop on
 * faces that have been mutated since the last validation (cost amortization).
 *
 * Constructing a real-geometry figure-eight requires the specific
 * 3D corner pattern the original bug needed; the saved-JSON fuzz corpus
 * + the partial-fix `IsLoopSimple.test.ts` cover that path. This file
 * verifies rule 13's wiring with a **synthetic** figure-eight built
 * by direct mutation of `.next`/`.prev` on a cuboid bottom face — the
 * minimum-viable corruption that exercises rule 13's detection +
 * error-message format.
 */
describe('MeshValidator rule 13 — figure-eight detection', () => {
    it('returns no errors for a fresh cuboid (control: all faces simple)', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });
        const errors = validateMesh(mesh);
        // Should be no rule-13 errors.
        const rule13Errors = errors.filter(e => /boundary is not simple/.test(e));
        expect(rule13Errors).toEqual([]);
    });

    it('detects a synthetic figure-eight on a cuboid face via direct mutation', () => {
        // Build a cuboid. Pick any face and corrupt its outer loop into a
        // figure-eight by splicing in the twin of an edge at a non-nested
        // position. This isn't a kernel-reachable state without the
        // sort corruption, but it's what rule 13 has to catch when that
        // corruption fires.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });

        // Pre-compute the simplicity of every face (warming the cache) so
        // we can then invalidate ONE face and observe rule 13 firing
        // only on that face.
        for (const face of mesh.faces.values()) {
            expect(mesh.isFaceOuterLoopSimple(face)).toBe(true);
        }

        // Grab an arbitrary face and collect its 4 outer-loop edges.
        const target: Face = [...mesh.faces.values()][0];
        const original: HalfEdge[] = [];
        {
            let h = target.outerLoop!;
            do { original.push(h); h = h.next!; } while (h !== target.outerLoop);
        }
        expect(original.length).toBe(4);

        // Synthesize the figure-eight pattern by splicing in the twins
        // of two non-adjacent loop edges. Crossed twin-bracket pattern:
        // walk = (e0, e2.twin, e0.twin, e2) — twin pair (e0 @ 0, e0.twin @ 2)
        // and (e2.twin @ 1, e2 @ 3) overlap at non-nested positions,
        // which is the figure-eight signature.
        //
        // Note: this construction violates other validator invariants
        // (twin consistency, face ownership of the twin edges), so we
        // filter for rule-13 errors specifically below — we're testing
        // that rule 13 fires, not that all rules stay quiet.
        const e0 = original[0];
        const e2 = original[2];
        const e0t = e0.twin!;
        const e2t = e2.twin!;
        e0.next = e2t;
        e2t.prev = e0;
        e2t.next = e0t;
        e0t.prev = e2t;
        e0t.next = e2;
        e2.prev = e0t;
        e2.next = e0;
        e0.prev = e2;

        // Re-anchor face outer loop to one of these edges.
        target.outerLoop = e0;

        // Invalidate the cache so rule 13 recomputes on this face.
        invalidateFaceSimpleCache(mesh, target);

        // Sanity: the corrupted loop is no longer simple.
        expect(mesh.isFaceOuterLoopSimple(target)).toBe(false);

        // Validator should now report rule 13 for this face. Other rules
        // (face-loop closure, twin consistency, face-edge agreement)
        // will also complain because our synthetic mutation breaks them
        // — that's expected. Filter for rule 13 specifically.
        const errors = validateMesh(mesh);
        const rule13Errors = errors.filter(e => /boundary is not simple/.test(e));
        expect(rule13Errors.length).toBeGreaterThan(0);
        expect(rule13Errors[0]).toMatch(/Face .* boundary is not simple/);
        expect(rule13Errors[0]).toContain('figure-eight / non-nested twin pair');
        expect(rule13Errors[0]).toContain(target.id);
    });

    it('cache invariant: invalidating a face forces recompute', () => {
        // Build a clean cuboid, prime the cache on every face (all
        // simple), then mutate one face's loop in a way that breaks
        // simplicity and verify the cache returns the new result only
        // after `invalidateFaceSimpleCache`.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });

        const target: Face = [...mesh.faces.values()][0];
        // Prime cache.
        expect(mesh.isFaceOuterLoopSimple(target)).toBe(true);
        expect(target.isSimpleCache).toBe(true);

        // Corrupt the loop (figure-eight construction). WITHOUT
        // invalidation, the stale cache still says "simple".
        const original: HalfEdge[] = [];
        {
            let h = target.outerLoop!;
            do { original.push(h); h = h.next!; } while (h !== target.outerLoop);
        }
        const e0 = original[0];
        const e2 = original[2];
        const e0t = e0.twin!;
        const e2t = e2.twin!;
        e0.next = e2t; e2t.prev = e0;
        e2t.next = e0t; e0t.prev = e2t;
        e0t.next = e2; e2.prev = e0t;
        e2.next = e0; e0.prev = e2;
        target.outerLoop = e0;

        // Stale: still returns the cached `true`.
        expect(mesh.isFaceOuterLoopSimple(target)).toBe(true);

        // After invalidation, recompute returns the correct `false`.
        invalidateFaceSimpleCache(mesh, target);
        expect(mesh.isFaceOuterLoopSimple(target)).toBe(false);
    });

    it('null outerLoop is treated as vacuously simple', () => {
        const mesh = new HalfEdgeMesh();
        const fake: Face = {
            id: 'null-loop',
            outerLoop: null,
            innerLoops: [],
            surface: { kind: 'planar' },
        };
        expect(mesh.isFaceOuterLoopSimple(fake)).toBe(true);
    });

    it('auto-invalidation: real kernel mutation (makeFaceEdge / splitFace) clears the cache', () => {
        // Cache correctness depends on every face-loop-mutating kernel op
        // calling `invalidateFaceSimpleCache` automatically. This test
        // exercises the production auto-invalidation path: it does NOT
        // call `invalidateFaceSimpleCache` manually. If a future refactor
        // ever drops the invalidate call from `splitFace`, this test
        // fails — catching the omission the prior tests (which call
        // invalidate manually) would miss.
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(1, 1, 1),
        });

        // 1. Warm the cache on every face. After this, every face has
        //    `isSimpleCache === true`.
        for (const face of mesh.faces.values()) {
            expect(mesh.isFaceOuterLoopSimple(face)).toBe(true);
            expect(face.isSimpleCache).toBe(true);
        }

        // 2. Pick a face and split it via `makeFaceEdge` between two
        //    non-adjacent vertices of its outer loop. This is a public
        //    kernel mutation that internally routes through
        //    `splitFace`, which is supposed to auto-invalidate the
        //    original face's cache (now carrying a different outer
        //    loop) plus the new face's cache.
        const target: Face = [...mesh.faces.values()][0];
        const loopVerts = mesh.getFaceVertices(target, 'outer');
        expect(loopVerts.length).toBe(4); // cuboid face is a quad
        const v0 = loopVerts[0];
        const v2 = loopVerts[2]; // diagonally opposite — split into 2 triangles

        const facesBeforeSplit = mesh.faces.size;
        mesh.makeFaceEdge(v0, v2);
        expect(mesh.faces.size).toBe(facesBeforeSplit + 1); // one new face

        // 3. The original face's cache MUST have been auto-invalidated
        //    by the split. We never called `invalidateFaceSimpleCache`
        //    in this test — the cache state we observe here is purely
        //    a function of the kernel mutation. If auto-invalidation
        //    is wired correctly, the cache is now `null`.
        expect(target.isSimpleCache).toBe(null);

        // 4. The newly-created face's cache should likewise be `null`
        //    (fresh Face object: `isSimpleCache` is initially undefined,
        //    and `splitFace`'s explicit `invalidateFaceSimpleCache(newFace)`
        //    call sets it to `null`). Either undefined-or-null is fine
        //    here — both trigger a recompute on next read.
        for (const face of mesh.faces.values()) {
            if (face === target) continue;
            // The 5 untouched cuboid faces keep their cached `true`;
            // only the newly split face starts un-cached.
            // We just verify the post-split state is internally
            // consistent under a full validateMesh.
        }

        // 5. Validation must produce no spurious rule-13 errors. Both
        //    halves of the diagonal split are still simple triangular
        //    loops; rule 13 should agree (post-recompute). If the
        //    cache were stale at this point, the validator would still
        //    pass — but the recompute call below proves the recompute
        //    happened.
        const errors = validateMesh(mesh);
        const rule13Errors = errors.filter(e => /boundary is not simple/.test(e));
        expect(rule13Errors).toEqual([]);

        // 6. After validation, the cache has been re-warmed by rule 13's
        //    read-through (it called `isFaceOuterLoopSimple(target)`,
        //    which populated the cache). Confirm the recompute landed.
        expect(target.isSimpleCache).toBe(true);
    });
});
