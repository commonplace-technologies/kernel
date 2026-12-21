/**
 * The plotted point mark (`Vertex.isPoint`) — the kernel-side contract.
 *
 * A point is a vertex with no incident edge, which means it lands in the
 * middle of two closed-mesh invariants that were written before the
 * kernel carried isolated vertices in steady state. This suite locks
 * both, plus the flag's own absence discipline and its serialization.
 *
 * The two invariants are NOT hypothetical. Before the fix in
 * `computeEulerPoincareCounts`, each isolated vertex added 1 to `V` and
 * 1 to `C`, moving `G` by ½ — so a cuboid beside one plotted point read
 * as genus 2.5 and:
 *
 *   - `validateMesh(mesh, '+1', { expectClosed: true })` failed rule 14,
 *     which is exactly the call the offset tool makes after a closed-solid
 *     offset — it would have rolled every such offset back;
 *   - `normalizeShellOrientation`'s `C === 1` gate stopped matching, so
 *     the right-side-out repair silently retired.
 *
 * Each of those is asserted here against the production predicate the
 * consumer actually calls, not a local re-derivation of it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import {
    validateMesh,
    computeEulerPoincareCounts,
    isolatedVertices,
    isMeshClosed,
} from './MeshValidator';
import { addCuboidShell } from './CuboidBuilder';
import {
    normalizeShellOrientation,
    setShellSignResolver,
} from '../commands/ShellOrientationNormalizer';
import { sketchDrawSegment } from '../arrangement/ArrangementFaceSync';

/** A unit cuboid: the canonical closed, correctly-wound `+1` shell. */
function cuboid(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
    return mesh;
}

afterEach(() => {
    setShellSignResolver(null);
});

describe('Vertex.isPoint — the flag', () => {
    it('addVertex leaves the flag ABSENT by default (not `undefined`)', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(1, 2, 3));

        expect(v.isPoint).toBeUndefined();
        // Absence, not an own undefined-valued key: the two are different
        // documents once bytes are compared (scene 2D's construction flag
        // discipline), and every pre-existing caller goes through here.
        expect(Object.prototype.hasOwnProperty.call(v, 'isPoint')).toBe(false);
    });

    it('addVertex with `{ point: true }` sets it; `{ point: false }` does not', () => {
        const mesh = new HalfEdgeMesh();

        expect(mesh.addVertex(new Vector3(), { point: true }).isPoint).toBe(true);

        const plain = mesh.addVertex(new Vector3(1, 0, 0), { point: false });
        expect(Object.prototype.hasOwnProperty.call(plain, 'isPoint')).toBe(false);
    });

    it('a plotted point is spatially indexed, so the engine can snap to it', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(4, 5, 6), { point: true });

        const hits = mesh.spatialIndex.query(new Vector3(4, 5, 6), 1e-6);
        expect(hits.some((h) => h.type === 'vertex' && h.id === v.id)).toBe(true);
    });

    it('round-trips through toJSON / fromJSON, and an unflagged mesh is byte-identical', () => {
        const mesh = cuboid();
        const before = JSON.stringify(mesh.toJSON());

        const point = mesh.addVertex(new Vector3(5, 5, 5), { point: true });
        const json = mesh.toJSON();

        const restored = new HalfEdgeMesh();
        restored.fromJSON(json);
        expect(restored.vertices.get(point.id)?.isPoint).toBe(true);

        // The flag is emitted ONLY for the flagged vertex — every other
        // vertex's bytes are exactly what they were before points existed.
        const unflagged = json.vertices.filter((v: { id: string }) => v.id !== point.id);
        expect(unflagged).toHaveLength(8);
        for (const v of unflagged) {
            expect(Object.prototype.hasOwnProperty.call(v, 'isPoint')).toBe(false);
        }

        // And a mesh with no points serializes to what it always did.
        const plain = new HalfEdgeMesh();
        plain.fromJSON(JSON.parse(before));
        expect(JSON.stringify(plain.toJSON())).toBe(before);
    });

    it('parses only a literal `true` off JSON (a truthy string / 1 / garbage → absent)', () => {
        const mesh = new HalfEdgeMesh();
        mesh.fromJSON({
            vertices: [
                { id: 'a', position: [0, 0, 0], isPoint: 'true' },
                { id: 'b', position: [1, 0, 0], isPoint: 1 },
                { id: 'c', position: [2, 0, 0], isPoint: true },
            ],
            halfEdges: [],
            faces: [],
        });

        expect(Object.prototype.hasOwnProperty.call(mesh.vertices.get('a')!, 'isPoint')).toBe(false);
        expect(Object.prototype.hasOwnProperty.call(mesh.vertices.get('b')!, 'isPoint')).toBe(false);
        expect(mesh.vertices.get('c')!.isPoint).toBe(true);
    });

    it('deleteEntities removes a plotted point', () => {
        const mesh = new HalfEdgeMesh();
        const v = mesh.addVertex(new Vector3(1, 1, 1), { point: true });

        mesh.deleteEntities(new Set([v.id]));

        expect(mesh.vertices.has(v.id)).toBe(false);
        expect(mesh.spatialIndex.query(new Vector3(1, 1, 1), 1e-6)).toHaveLength(0);
    });
});

describe('isolatedVertices — incidence, not the halfEdge pointer', () => {
    it('finds a plotted point and skips every edge-bearing vertex', () => {
        const mesh = cuboid();
        const point = mesh.addVertex(new Vector3(9, 9, 9), { point: true });

        const isolated = isolatedVertices(mesh);

        expect([...isolated].map((v) => v.id)).toEqual([point.id]);
    });

    it('finds an erase leftover too — residue is isolated whether or not it is a mark', () => {
        // `deleteEntities` does not remove an erased edge's now-isolated
        // endpoints, so residue and plotted points are the same shape to
        // the Euler counts. That is why the counts key on isolation while
        // the RENDERER keys on the `isPoint` flag.
        const mesh = new HalfEdgeMesh();
        const a = mesh.addVertex(new Vector3(0, 0, 0));
        const b = mesh.addVertex(new Vector3(1, 0, 0));
        const he = sketchDrawSegment(mesh, a, b);
        expect(he).not.toBeNull();
        expect(isolatedVertices(mesh).size).toBe(0);

        mesh.deleteEntities(new Set(mesh.halfEdges.keys()));

        const isolated = isolatedVertices(mesh);
        expect(isolated.size).toBe(2);
        // Neither is a MARK — nothing will draw a cross on them.
        expect([...isolated].every((v) => v.isPoint === undefined)).toBe(true);
    });
});

describe('the closed-mesh invariants survive a plotted point', () => {
    it('Euler counts measure the manifold part: a cuboid reads V=8 / C=1 / G=0 with points beside it', () => {
        const mesh = cuboid();
        const bare = computeEulerPoincareCounts(mesh);
        expect(bare).toMatchObject({ V: 8, E: 12, F: 6, C: 1, G: 0 });

        mesh.addVertex(new Vector3(5, 0, 0), { point: true });
        mesh.addVertex(new Vector3(6, 0, 0), { point: true });
        mesh.addVertex(new Vector3(7, 0, 0), { point: true });

        // Unchanged — including G, which the pre-fix counts moved by ½
        // per point (8+3 vertices, 1+3 components → G = 4 − 11/2 = 1.5).
        expect(computeEulerPoincareCounts(mesh)).toEqual(bare);
    });

    it("rule 14 under expectClosed still passes — the offset tool's postcondition after a point is plotted", () => {
        const mesh = cuboid();
        mesh.addVertex(new Vector3(5, 5, 5), { point: true });

        // The closure the solid presents is unchanged: a free vertex has
        // no half-edge, so it cannot open a shell.
        expect(isMeshClosed(mesh)).toBe(true);
        // This is verbatim the call in the offset tool
        // (`validateMesh(mesh, '+1', opts)`), whose non-empty return rolls the offset back
        // with "the result was not a valid solid".
        expect(validateMesh(mesh, '+1', { expectClosed: true })).toEqual([]);
    });

    it('the shell-orientation repair still engages with a point in the mesh', () => {
        // An INVERTED closed shell: `addCuboidShell` winds correctly, so
        // flip it by hand to give the normalizer something to repair.
        const mesh = cuboid();
        for (const face of mesh.faces.values()) {
            const loop = mesh.getFaceHalfEdges(face);
            const reversed = [...loop].reverse();
            for (let i = 0; i < reversed.length; i++) {
                reversed[i].next = reversed[(i + 1) % reversed.length];
                reversed[(i + 1) % reversed.length].prev = reversed[i];
            }
        }
        // Sanity: the hand flip really did inflect the volume, so the
        // assertions below are about the gate and not about a no-op.
        const invertedFix = normalizeShellOrientation(mesh);
        expect(invertedFix).not.toBeNull();

        // Re-invert and plot a point, then run the normalizer again: the
        // point must not take `C` to 2 and skip the repair.
        for (const face of mesh.faces.values()) {
            const loop = mesh.getFaceHalfEdges(face);
            const reversed = [...loop].reverse();
            for (let i = 0; i < reversed.length; i++) {
                reversed[i].next = reversed[(i + 1) % reversed.length];
                reversed[(i + 1) % reversed.length].prev = reversed[i];
            }
        }
        mesh.addVertex(new Vector3(9, 9, 9), { point: true });

        expect(computeEulerPoincareCounts(mesh).C).toBe(1);
        expect(normalizeShellOrientation(mesh)).not.toBeNull();
    });
});
