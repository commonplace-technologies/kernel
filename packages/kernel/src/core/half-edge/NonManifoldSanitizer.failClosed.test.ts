import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Vertex } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { revolveOpenProfile } from './Revolve';
import { validateMesh } from './MeshValidator';
import { VertexRingCorruption, writeRingFromThreading } from './VertexRing';
import { checkManifoldInput } from './NonManifoldSanitizer';

/**
 * The degeneracy-sentinel class, instance 3.
 *
 * `NonManifoldSanitizer.collectIncidentFaces` used to walk the vertex
 * rotation with a hard `safety > 64` bail and a bare `break` out of a
 * broken ring, returning a **truncated `Set`** with no diagnostic.
 * `bridgeWouldSplitUmbrella` then made its "≥ 3 incident faces"
 * decision on that partial data — and every truncation biased the
 * decision toward *allow*, because the first thing the predicate does
 * with the set is `if (faces.size < 3) return false`. The guard was at
 * its most permissive on exactly the corrupted meshes it exists to
 * catch.
 *
 * The fix has two coupled halves; each test below pins one, and
 * neither half is sufficient alone:
 *
 *  1. **Fail closed.** `collectIncidentFaces` returns a discriminated
 *     `IncidentFaceWalk`; an incomplete walk produces a
 *     `corrupt-vertex-rotation` rejection instead of an unsound
 *     verdict. (Test: "refuses the bridge …".)
 *
 *  2. **Raise the step bound to the kernel's own.** 64 corresponds to
 *     no invariant, and legitimate degree-> 64 vertices are
 *     constructible — an 80-segment `revolveOpenProfile` sphere has
 *     two degree-80 poles. Fail-closed on top of the old cap would
 *     have refused a bridge on a perfectly valid mesh. The bound is
 *     now `mesh.halfEdges.size + 1`, the same one `findHalfEdge` /
 *     `findCommonFace` use, which a well-formed rotation
 *     can never exceed. (Test: "does not misread a degree-80 pole …".)
 */
describe('sanitizer incident-face walk fails closed', () => {
    /** The ADR-034 reproducer: a shell-diagonal bridge on a cuboid. */
    function cuboidWithDiagonalCorners(): {
        mesh: HalfEdgeMesh;
        a: Vertex;
        b: Vertex;
    } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, {
            min: new Vector3(0, 0, 0),
            max: new Vector3(0.5, 0.5, 0.5),
        });
        const a = mesh.findVertexAt(new Vector3(0, 0.5, 0), 1e-9);
        const b = mesh.findVertexAt(new Vector3(0.5, 0, 0.5), 1e-9);
        if (!a || !b) throw new Error('test setup: cuboid corners missing');
        return { mesh, a, b };
    }

    it('control — an intact shell-diagonal bridge is admitted as a detached wire (ADR-109 D4)', () => {
        const { mesh, a, b } = cuboidWithDiagonalCorners();
        expect(validateMesh(mesh)).toEqual([]);

        // Read on complete umbrellas: both corners closed, no shared
        // face. Before ADR-109 phase 4 this was the `manifold-vertex-fan`
        // refusal; the kernel now holds the segment as a wire in both
        // rings and in no face loop.
        const result = checkManifoldInput(mesh, {
            kind: 'make-face-edge',
            faceFromVertex: a,
            faceToVertex: b,
        });
        expect(result.ok).toBe(true);
        expect(result.detachedWire).toBe(true);
    });

    it('control — a bridge between two free vertices is still allowed', () => {
        const mesh = new HalfEdgeMesh();
        const p = mesh.addVertex(new Vector3(0, 0, 0));
        const q = mesh.addVertex(new Vector3(1, 0, 0));
        expect(
            checkManifoldInput(mesh, {
                kind: 'make-face-edge',
                faceFromVertex: p,
                faceToVertex: q,
            }),
        ).toEqual({ ok: true });
    });

    it('refuses the bridge when the incident-face walk cannot complete (fail closed)', () => {
        const { mesh, a, b } = cuboidWithDiagonalCorners();

        // Break `a`'s vertex rotation one step in: the walk adds at
        // most the two faces reachable from `a.halfEdge` and then hits
        // a null `.next`. Before the fix, that `break` left `faces1.size`
        // at 2, so `bridgeWouldSplitUmbrella` took its `size < 3`
        // early-out and returned ALLOW — the sanitizer waved through
        // the very bridge it rejects on the intact mesh (the control
        // above), and `makeFaceEdge` went on to mutate the mesh.
        const h = a.halfEdge;
        if (!h || !h.twin) throw new Error('test setup: corner has no twin');
        h.twin.next = null;
        writeRingFromThreading([h.twin]); // ADR-109: the stored ring too

        const result = checkManifoldInput(mesh, {
            kind: 'make-face-edge',
            faceFromVertex: a,
            faceToVertex: b,
        });
        expect(result.ok).toBe(false);
        expect(result.tag).toBe('corrupt-vertex-rotation');
        // The developer-facing reason names the vertex and the cause,
        // so the failure is diagnosable at its origin rather than at
        // whatever later op trips over the corruption.
        expect(result.reason).toContain(a.id);
        expect(result.reason).toContain('partial incident-face set');
        expect(result.userMessage).toBeTruthy();
    });

    it('makeFaceEdge refuses the corrupted rotation, typed, and does not mutate', () => {
        const { mesh, a, b } = cuboidWithDiagonalCorners();
        const h = a.halfEdge;
        if (!h || !h.twin) throw new Error('test setup: corner has no twin');
        h.twin.next = null;
        writeRingFromThreading([h.twin]); // ADR-109: the stored ring too

        const halfEdgesBefore = mesh.halfEdges.size;
        const verticesBefore = mesh.vertices.size;
        const facesBefore = mesh.faces.size;

        let thrown: unknown;
        try {
            mesh.makeFaceEdge(a, b);
        } catch (e) {
            thrown = e;
        }
        // ADR-109 phase 3: `makeFaceEdge`'s first step, `findHalfEdge`,
        // walks the same ring and reports it as corrupt before the
        // sanitizer is reached; the refusal is the same in effect (typed,
        // naming the vertex, nothing authored).
        expect(thrown).toBeInstanceOf(VertexRingCorruption);
        expect((thrown as VertexRingCorruption).vertexId).toBe(a.id);
        expect((thrown as VertexRingCorruption).reason).toBe('no-successor');

        // Refusal happens BEFORE any topology is authored.
        expect(mesh.halfEdges.size).toBe(halfEdgesBefore);
        expect(mesh.vertices.size).toBe(verticesBefore);
        expect(mesh.faces.size).toBe(facesBefore);
    });

    it('does not misread a degree-80 pole as a corrupt rotation (the 64-cap was the bug)', () => {
        // An 80-segment sphere: each on-axis profile endpoint collapses
        // to a pole apex whose fan carries `segments` triangles, so
        // both poles have 80 incident faces — well past the old cap.
        const mesh = new HalfEdgeMesh();
        const N = 80;
        const M = 5;
        const profile: Vertex[] = [];
        for (let i = 0; i < M; i++) {
            const angle = (Math.PI * i) / (M - 1);
            profile.push(
                mesh.addVertex(
                    new Vector3(2 * Math.sin(angle), 0, 2 * Math.cos(angle)),
                ),
            );
        }
        const result = revolveOpenProfile(
            mesh,
            profile,
            { origin: new Vector3(0, 0, 0), direction: new Vector3(0, 0, 1) },
            N,
            2 * Math.PI,
        );
        expect(validateMesh(mesh)).toEqual([]);
        expect(result.poleVertices.length).toBe(2);

        const [north, south] = result.poleVertices;

        // Sanity: the poles really do exceed the retired 64 cap. Count
        // incident faces independently of the sanitizer.
        for (const pole of [north, south]) {
            const seen = new Set<unknown>();
            let h = pole.halfEdge!;
            const start = h;
            do {
                if (h.face) seen.add(h.face);
                if (h.twin?.face) seen.add(h.twin.face);
                h = h.twin!.next!;
            } while (h !== start);
            expect(seen.size).toBe(N);
            expect(seen.size).toBeGreaterThan(64);
        }

        // Pole-to-pole is a genuine shell diagonal, read on a complete
        // reading of both umbrellas. Under the old 64-step cap the walk
        // would truncate on this perfectly valid mesh, and a fail-closed
        // sanitizer would have mislabeled it `corrupt-vertex-rotation`
        // (or, before the fix, silently decided on partial data). Since
        // ADR-109 phase 4 a diagonal between two closed fans is admitted
        // as a detached wire, which needs both walks complete too.
        const verdict = checkManifoldInput(mesh, {
            kind: 'make-face-edge',
            faceFromVertex: north,
            faceToVertex: south,
        });
        expect(verdict.tag).not.toBe('corrupt-vertex-rotation');
        expect(verdict.ok).toBe(true);
        expect(verdict.detachedWire).toBe(true);
    });
});
