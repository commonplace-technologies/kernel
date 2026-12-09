/**
 * HalfEdgeMeshIO parity after the serialization was extracted.
 *
 * Locks the mechanical move of `HalfEdgeMesh.toJSON` / `fromJSON` into
 * `HalfEdgeMeshIO.ts` (`meshToJSON` / `meshFromJSON`, facade delegates).
 * The JSON schema is LOAD-BEARING — save/load round-trips, the
 * `SnapshotCommand` undo system, and the fuzz corpus pre-state JSON all
 * consume it — so the facade output must be BYTE-IDENTICAL to the
 * pre-extraction implementation.
 *
 * Proof structure:
 *
 *  1. **Golden parity** — `legacyToJSON` below is a verbatim frozen
 *     copy of the pre-extraction `HalfEdgeMesh.toJSON` body, with `this` renamed to `mesh`. The golden expectation
 *     is generated from the SAME mesh instance by this frozen copy and
 *     compared via `JSON.stringify` — byte-identical, key order
 *     included. (A hard-coded golden string is impossible here: entity
 *     ids are uuids, fresh every run. Freezing the old implementation
 *     and running both serializers over one mesh is the strongest
 *     deterministic equivalent.)
 *  2. **Fixpoint** — toJSON → fromJSON → toJSON is stringify-identical
 *     (the restore path reproduces the exact serialized state,
 *     including entity iteration order).
 *  3. **Representativeness** — the test mesh exercises every optional
 *     serialization branch, asserted explicitly: closed cuboid shell,
 *     arc EdgeCurve, ruled FaceSurface (rail half-edge ids), holed
 *     face (non-empty innerLoops), `isSoft`, and face `color` / `kind` /
 *     `semanticType`. (ADR-058's `innerLoopMembership` label retired with
 *     Path Y, ADR-109 phase 4.)
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import { edgeCurveToJSON, normalizeArcBasis, type ArcCurve } from './EdgeCurve';
import { faceSurfaceToJSON } from './FaceSurface';
import { addCuboidShell, closeBottomFromNullFaceLoop } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { buildTrimmedBump } from './TrimmedNurbsFace.testutil';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';

/**
 * Frozen verbatim copy of the pre-extraction `HalfEdgeMesh.toJSON`
 * `this` → `mesh`. DO NOT "fix" or modernize this
 * function — its whole value is that it is the old implementation,
 * kept as the golden generator. If the schema ever changes
 * deliberately, this copy (and every snapshot consumer) must migrate
 * in the same change.
 */
function legacyToJSON(mesh: HalfEdgeMesh): unknown {
    return {
        vertices: Array.from(mesh.vertices.entries()).map(([id, v]) => ({ id, position: v.position.toArray(), halfEdge: v.halfEdge?.id })),
        halfEdges: Array.from(mesh.halfEdges.entries()).map(([id, e]) => ({
            id,
            vertex: e.vertex.id,
            twin: e.twin?.id,
            next: e.next?.id,
            prev: e.prev?.id,
            face: e.face?.id,
            ...(e.isSoft ? { isSoft: true } : {}),
            ...(e.curve.type !== 'line' ? { curve: edgeCurveToJSON(e.curve) } : {}),
            // (ADR-058 Path Y's `innerLoopMembership` key, written here
            // when set, retired with Path Y: ADR-109 phase 4, a deliberate
            // schema change. Nothing sets it any more.)
        })),
        faces: Array.from(mesh.faces.entries()).map(([id, f]) => ({
            id,
            outerLoop: f.outerLoop?.id,
            innerLoops: f.innerLoops.map(h => h.id),
            ...(f.color ? { color: f.color } : {}),
            ...(f.kind ? { kind: f.kind } : {}),
            ...(f.semanticType ? { semanticType: f.semanticType } : {}),
            ...(f.surface.kind !== 'planar' ? { surface: faceSurfaceToJSON(f.surface) } : {}),
        }))
    };
}

/**
 * Representative mesh covering every serialization branch:
 *
 *  (a) closed cuboid shell at the origin (solid topology, χ = 2);
 *  (b) a standalone holed face at x ∈ [10, 20] — nested quad authored
 *      inside an outer quad, so the outer face carries a non-empty
 *      `innerLoops` (the same registration `punchHole` round-trips);
 *  (c) an arc-profile prism at x ∈ [29, 33] — line+line+arc face
 *      extruded then bottom-closed: swept arc edges carry `ArcCurve`
 *      JSON and the curved side wall is a ruled `FaceSurface` whose
 *      JSON references rail half-edge ids;
 *  (d) optional scalar branches set on deterministic picks: `isSoft`
 *      on a cuboid edge, and `color` / `kind` / `semanticType` on a
 *      cuboid face.
 */
function buildRepresentativeMesh(): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();

    // (a) Closed cuboid shell.
    addCuboidShell(mesh, {
        min: new Vector3(0, 0, 0),
        max: new Vector3(4, 4, 4),
    });

    // (b) Holed face — outer quad + nested inner quad (disjoint sketch
    // placed away from the cuboid).
    const o1 = mesh.addVertex(new Vector3(10, 0, 0));
    const { vertex: o2 } = mesh.makeEdgeVertex(o1, new Vector3(20, 0, 0));
    const { vertex: o3 } = mesh.makeEdgeVertex(o2, new Vector3(20, 10, 0));
    const { vertex: o4 } = mesh.makeEdgeVertex(o3, new Vector3(10, 10, 0));
    mesh.makeFaceEdge(o4, o1);
    const i1 = mesh.addVertex(new Vector3(13, 3, 0));
    const { vertex: i2 } = mesh.makeEdgeVertex(i1, new Vector3(17, 3, 0));
    const { vertex: i3 } = mesh.makeEdgeVertex(i2, new Vector3(17, 7, 0));
    const { vertex: i4 } = mesh.makeEdgeVertex(i3, new Vector3(13, 7, 0));
    mesh.makeFaceEdge(i4, i1);

    // (c) Arc-profile prism (line + line + arc, extruded +Z, bottom
    // backfilled — the ExtrudeArcProfile.test pattern).
    const v1 = mesh.addVertex(new Vector3(31, 0, 0));
    const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(33, 0, 0));
    const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(33, 2, 0));
    const arc: ArcCurve = normalizeArcBasis({
        type: 'arc',
        center: new Vector3(31, 2, 0),
        normal: new Vector3(0, 0, 1),
        refAxis: new Vector3(1, 0, 0),
        radius: 2,
        startAngle: 0,
        sweepAngle: -Math.PI / 2,
    });
    mesh.makeArcEdge(v3, v1, arc);
    const profile = [...mesh.faces.values()].find(f =>
        mesh.getFaceVertices(f).every(v => v.position.x >= 29));
    expect(profile).toBeDefined();
    const baseOuterTwin = profile!.outerLoop!.twin!;
    mesh.extrudeFace(profile!, 3);
    closeBottomFromNullFaceLoop(mesh, baseOuterTwin);

    // (d) Optional scalar branches — deterministic picks (Map
    // iteration order is insertion order, and the build sequence
    // above is fixed).
    const cuboidFace = [...mesh.faces.values()].find(f =>
        mesh.getFaceVertices(f).every(v => v.position.x <= 4));
    expect(cuboidFace).toBeDefined();
    cuboidFace!.color = '#aabbcc';
    cuboidFace!.kind = 'exterior';
    cuboidFace!.semanticType = 'wall';
    const cuboidEdge = cuboidFace!.outerLoop!;
    cuboidEdge.isSoft = true;
    const holedFace = [...mesh.faces.values()].find(f => f.innerLoops.length > 0);
    expect(holedFace).toBeDefined();

    return mesh;
}

describe('HalfEdgeMeshIO parity', () => {
    it('facade toJSON output is byte-identical to the frozen pre-extraction implementation', () => {
        const mesh = buildRepresentativeMesh();

        const current = mesh.toJSON();
        const golden = legacyToJSON(mesh);

        expect(current).toEqual(golden);
        // Byte-identical, key order included — JSON.stringify is the
        // exact payload SnapshotCommand / storage persist.
        expect(JSON.stringify(current)).toBe(JSON.stringify(golden));
    });

    it('representative mesh exercises every optional serialization branch', () => {
        const mesh = buildRepresentativeMesh();
        const json = mesh.toJSON();

        expect(json.vertices.length).toBeGreaterThan(0);
        expect(json.halfEdges.some((e: { curve?: unknown }) => e.curve !== undefined)).toBe(true);
        expect(json.halfEdges.some((e: { isSoft?: boolean }) => e.isSoft === true)).toBe(true);
        expect(json.halfEdges.some((e: { innerLoopMembership?: number }) =>
            'innerLoopMembership' in e)).toBe(false);
        expect(json.faces.some((f: { surface?: unknown }) => f.surface !== undefined)).toBe(true);
        expect(json.faces.some((f: { innerLoops: string[] }) => f.innerLoops.length > 0)).toBe(true);
        expect(json.faces.some((f: { color?: string }) => f.color === '#aabbcc')).toBe(true);
        expect(json.faces.some((f: { kind?: string }) => f.kind === 'exterior')).toBe(true);
        expect(json.faces.some((f: { semanticType?: string }) => f.semanticType === 'wall')).toBe(true);
    });

    it('toJSON → fromJSON → toJSON is a stringify fixpoint', () => {
        const mesh = buildRepresentativeMesh();
        const first = mesh.toJSON();

        const restored = new HalfEdgeMesh();
        restored.fromJSON(first);
        const second = restored.toJSON();

        expect(JSON.stringify(second)).toBe(JSON.stringify(first));

        // The restored mesh is structurally sound, not just
        // string-equal — guards against a fixpoint that round-trips
        // a corrupt state.
        expect(validateMesh(restored)).toEqual([]);
        expect(restored.vertices.size).toBe(mesh.vertices.size);
        expect(restored.halfEdges.size).toBe(mesh.halfEdges.size);
        expect(restored.faces.size).toBe(mesh.faces.size);
    });

    it('a trimmed NURBS face\'s trim curves (ADR-006 addendum) save and load byte-exact; a malformed one is dropped on load', async () => {
        await loadDevelopedArcEvaluator();
        const mesh = new HalfEdgeMesh();
        buildTrimmedBump(mesh, { hole: [0.4, 0.6] });
        const first = mesh.toJSON();
        const text = JSON.stringify(first);
        const restored = new HalfEdgeMesh();
        restored.fromJSON(JSON.parse(text));
        expect(JSON.stringify(restored.toJSON())).toBe(text);
        expect([...restored.halfEdges.values()].filter((h) => h.paramTrim)).toHaveLength(8);
        expect(validateMesh(restored, '+1', { expectClosed: false })).toEqual([]);

        // A trim with a piece of three controls is not read; the half-edge loads without it.
        const bad = JSON.parse(text);
        const he = (bad.halfEdges as { paramTrim?: { pieces: { c: number[] }[] } }[]).find((h) => h.paramTrim)!;
        he.paramTrim!.pieces[0].c = he.paramTrim!.pieces[0].c.slice(0, 6);
        const lenient = new HalfEdgeMesh();
        lenient.fromJSON(bad);
        expect([...lenient.halfEdges.values()].filter((h) => h.paramTrim)).toHaveLength(7);
    });
});
