/**
 * ADR-026 4c-3a — the eager core's fallbacks while the lazily-loaded
 * host-patch implementation is not yet registered. Nothing in this file
 * awaits the load, so every assertion runs before it lands (the kick is
 * async; each check below is synchronous).
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { analyzeEditOnFace } from './FaceKindInvariantPolicy';
import { hostPatchImplOrNull } from './HostPatchCore';

describe('HostPatchCore — before the implementation loads', () => {
    function fixture(): { mesh: HalfEdgeMesh; patch: Face } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        const faces = [...mesh.faces.values()];
        // Any face will do: the point is the kind, not the geometry.
        faces[0].surface = { kind: 'host-patch', hostFaceId: faces[1].id, offset: 0 };
        return { mesh, patch: faces[0] };
    }

    // One synchronous test: the first `hostPatchImplOrNull()` starts the
    // (async) load, so a later test could see it landed.
    it('reports, refuses, and emits the planar way while loading', () => {
        const { mesh, patch } = fixture();
        expect(hostPatchImplOrNull()).toBeNull();
        // Rule 18 reports rather than passes an unchecked patch.
        expect(validateMesh(mesh).join('\n')).toMatch(/host-patch not loaded/);
        // The ADR-043 policy refuses every edit on a patch.
        const v = mesh.getFaceVertices(patch)[0];
        const a = analyzeEditOnFace(patch, { kind: 'translate-vertex', vertex: v, delta: new Vector3() }, mesh);
        expect(a.permitted).toBe('reject');
        expect(a.resultKind).toBe('host-patch');
        // The converter emits the patch exactly as it emitted a planar face.
        const withPatch = halfEdgeToMeshGL(mesh, 0).triVerts.length;
        patch.surface = { kind: 'planar' };
        expect(halfEdgeToMeshGL(mesh, 0).triVerts.length).toBe(withPatch);
    });
});
