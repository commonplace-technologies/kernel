/**
 * ADR-026 Phase 3 — `MeshValidator` rule 15 (SurfaceTrim host
 * resolution + endpoint-on-surface) and the `deleteEntities` delete
 * contract for `SurfaceTrim` edges.
 *
 * A `surface-trim` edge references its host face by id (`hostFaceId`)
 * for its geometry — the by-id reference keeps the edge→face dependency
 * acyclic, but it must be validated and the host's lifecycle must not
 * strand the edge:
 *
 *   - rule 15a: `hostFaceId` resolves to a face in the mesh (no
 *     dangling host reference);
 *   - rule 15b: the host exposes a rail pair (ruled / developable-
 *     bezier) — a SurfaceTrim has no `S(u, v)` on a planar / NURBS host;
 *   - rule 15c: the trim's parameter-space endpoints evaluate (through
 *     the rail-pair surface) to the edge's actual topological vertices;
 *   - delete contract: deleting a face referenced by any SurfaceTrim
 *     edge CASCADE-DELETES those edges (+ twins) rather than leaving a
 *     dangling `hostFaceId`.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face, type HalfEdge, type Vertex } from './HalfEdgeMesh';
import { isRuledSurface, hasRails } from './FaceSurface';
import { tessellateSurfaceTrim } from './EdgeTessellation';
import { validateMesh } from './MeshValidator';
import type { SurfaceTrim } from './EdgeCurve';

function makeCylinderSideFace(
    R = 3,
    H = 4,
): { mesh: HalfEdgeMesh; sideFace: Face } {
    const mesh = new HalfEdgeMesh();
    const { face } = mesh.makeCircleEdge(new Vector3(0, 0, 0), R, new Vector3(0, 0, 1));
    mesh.extrudeFace(face, H);
    const sideFace = [...mesh.faces.values()].find(
        (f) => isRuledSurface(f.surface) &&
            hasRails(f.surface) &&
            f.surface.railA.curve.type === 'arc',
    );
    if (!sideFace) throw new Error('test setup: cylinder side face not formed');
    return { mesh, sideFace };
}

/** Mint a free wire carrying a SurfaceTrim on both half-edges. */
function makeSurfaceTrimWire(
    mesh: HalfEdgeMesh,
    vA: Vertex,
    vB: Vertex,
    trim: SurfaceTrim,
): HalfEdge {
    const straight = {
        type: 'bezier-cubic' as const,
        controls: [
            vA.position.clone(),
            vA.position.clone(),
            vB.position.clone(),
            vB.position.clone(),
        ] as [Vector3, Vector3, Vector3, Vector3],
    };
    const he = mesh.makeBezierEdge(vA, vB, straight);
    he.curve = trim;
    if (he.twin) he.twin.curve = trim;
    return he;
}

/**
 * Add a VALID surface-trim wire to a cylinder: pick two surface points
 * at the trim's UV endpoints, place free vertices there, and attach the
 * trim. Returns the forward half-edge and the two vertices.
 */
function addValidSurfaceTrimWire(
    mesh: HalfEdgeMesh,
    sideFace: Face,
    uvCurve: SurfaceTrim['uvCurve'],
): { he: HalfEdge; vA: Vertex; vB: Vertex; trim: SurfaceTrim } {
    const trim: SurfaceTrim = { type: 'surface-trim', hostFaceId: sideFace.id, uvCurve };
    const ref = tessellateSurfaceTrim(trim, sideFace, mesh)!;
    const vA = mesh.addVertex(ref[0].clone());
    const vB = mesh.addVertex(ref[ref.length - 1].clone());
    const he = makeSurfaceTrimWire(mesh, vA, vB, trim);
    return { he, vA, vB, trim };
}

describe('MeshValidator — SurfaceTrim rule 15 (ADR-026 Phase 3)', () => {
    it('passes a valid surface-trim edge on a ruled host', () => {
        const { mesh, sideFace } = makeCylinderSideFace();
        addValidSurfaceTrimWire(mesh, sideFace, {
            type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5],
        });
        const errors = validateMesh(mesh);
        const trimErrors = errors.filter((e) => e.includes('surface-trim'));
        expect(trimErrors).toEqual([]);
    });

    it('flags a surface-trim edge whose hostFaceId is dangling (does not resolve)', () => {
        const { mesh, sideFace } = makeCylinderSideFace();
        // Place the verts at real surface points (so only the host id is
        // wrong), then point the trim at a non-existent face id.
        const ref = tessellateSurfaceTrim(
            { type: 'surface-trim', hostFaceId: sideFace.id, uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] } },
            sideFace, mesh,
        )!;
        const vA = mesh.addVertex(ref[0].clone());
        const vB = mesh.addVertex(ref[ref.length - 1].clone());
        const danglingTrim: SurfaceTrim = {
            type: 'surface-trim',
            hostFaceId: 'no-such-face-id',
            uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] },
        };
        makeSurfaceTrimWire(mesh, vA, vB, danglingTrim);

        const errors = validateMesh(mesh);
        expect(
            errors.some((e) =>
                e.includes('no-such-face-id') &&
                e.includes('dangling host reference'),
            ),
        ).toBe(true);
    });

    it('flags a surface-trim edge whose host face exposes no rail pair', () => {
        const mesh = new HalfEdgeMesh();
        // Triangle host → kind 'planar' → no rails.
        const v1 = mesh.addVertex(new Vector3(0, 0, 0));
        const { vertex: v2 } = mesh.makeEdgeVertex(v1, new Vector3(1, 0, 0));
        const { vertex: v3 } = mesh.makeEdgeVertex(v2, new Vector3(0, 1, 0));
        mesh.makeFaceEdge(v3, v1);
        const planar = [...mesh.faces.values()][0];
        expect(planar.surface.kind).toBe('planar');

        // A free wire whose endpoints happen to sit on the triangle's
        // plane, carrying a trim that names the planar host.
        const vA = mesh.addVertex(new Vector3(0.2, 0.2, 0));
        const vB = mesh.addVertex(new Vector3(0.5, 0.1, 0));
        const trim: SurfaceTrim = {
            type: 'surface-trim',
            hostFaceId: planar.id,
            uvCurve: { type: 'uv-line', start: [0, 0], end: [1, 1] },
        };
        makeSurfaceTrimWire(mesh, vA, vB, trim);

        const errors = validateMesh(mesh);
        expect(
            errors.some((e) =>
                e.includes(planar.id) &&
                e.includes('exposes no') &&
                e.includes('rail pair'),
            ),
        ).toBe(true);
    });

    it("flags a surface-trim edge whose endpoints don't land on the host at its vertices", () => {
        const { mesh, sideFace } = makeCylinderSideFace();
        // Vertices placed OFF the surface positions the trim implies:
        // the trim says (uv-line 0.1→0.4 at v=0.5) but we anchor the
        // wire at arbitrary points far from those surface points.
        const vA = mesh.addVertex(new Vector3(10, 10, 10));
        const vB = mesh.addVertex(new Vector3(-10, -10, -10));
        const trim: SurfaceTrim = {
            type: 'surface-trim',
            hostFaceId: sideFace.id,
            uvCurve: { type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5] },
        };
        makeSurfaceTrimWire(mesh, vA, vB, trim);

        const errors = validateMesh(mesh);
        expect(
            errors.some((e) =>
                e.includes('surface-trim endpoints do not land on the host'),
            ),
        ).toBe(true);
    });

    it('does not flag arc / line / bezier edges (rule 15 is surface-trim only)', () => {
        // A plain cylinder with no surface-trim edges validates clean,
        // and no rule-15 message appears.
        const { mesh } = makeCylinderSideFace();
        const errors = validateMesh(mesh);
        expect(errors.filter((e) => e.includes('surface-trim'))).toEqual([]);
    });
});

describe('deleteEntities — SurfaceTrim delete contract (ADR-026 Phase 3)', () => {
    it('cascade-deletes surface-trim edges (and twins) when their host face is deleted', () => {
        const { mesh, sideFace } = makeCylinderSideFace();
        const { he } = addValidSurfaceTrimWire(mesh, sideFace, {
            type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5],
        });
        const heId = he.id;
        const twinId = he.twin!.id;
        expect(mesh.halfEdges.has(heId)).toBe(true);
        expect(mesh.halfEdges.has(twinId)).toBe(true);

        // Delete the host (side) face.
        mesh.deleteEntities(new Set([sideFace.id]));

        // The host face is gone …
        expect(mesh.faces.has(sideFace.id)).toBe(false);
        // … AND so are the surface-trim edge and its twin (cascade) —
        // no dangling hostFaceId left behind.
        expect(mesh.halfEdges.has(heId)).toBe(false);
        expect(mesh.halfEdges.has(twinId)).toBe(false);

        // No surviving half-edge references the deleted host.
        for (const h of mesh.halfEdges.values()) {
            if (h.curve.type === 'surface-trim') {
                expect(h.curve.hostFaceId).not.toBe(sideFace.id);
            }
        }
        // Validator finds no dangling-host complaint.
        const errors = validateMesh(mesh);
        expect(
            errors.some((e) => e.includes('dangling host reference')),
        ).toBe(false);
    });

    it('leaves surface-trim edges intact when an UNRELATED face is deleted', () => {
        const { mesh, sideFace } = makeCylinderSideFace();
        const { he } = addValidSurfaceTrimWire(mesh, sideFace, {
            type: 'uv-line', start: [0.1, 0.5], end: [0.4, 0.5],
        });
        const heId = he.id;

        // Delete some OTHER face (a cap), not the trim's host.
        const otherFace = [...mesh.faces.values()].find(
            (f) => f.id !== sideFace.id,
        )!;
        mesh.deleteEntities(new Set([otherFace.id]));

        // The surface-trim edge (host = sideFace) survives.
        expect(mesh.halfEdges.has(heId)).toBe(true);
        expect(mesh.faces.has(sideFace.id)).toBe(true);
    });
});
