/**
 * ADR-026 §G — the eager core's fallbacks while the lazily-loaded
 * `trimmed-rail` implementation is not yet registered. Nothing in this
 * file awaits the load, so every assertion runs before it lands.
 */
import { describe, it, expect } from 'vitest';
import { Ray, Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { validateMesh } from './MeshValidator';
import { halfEdgeToMeshGL } from './MeshGLConverter';
import { analyzeEditOnFace } from './FaceKindInvariantPolicy';
import { raycastFace } from './RuledSurface';
import { meshNeedsGridFill } from './HostPatchCore';
import { trimmedRailImplOrNull, meshHasTrimmedRail } from './TrimmedRailCore';
import { railHostOf, isRailView } from './RailHostView';
import { pointInFaceTrimmedTriState } from './PointLocation';

describe('TrimmedRailCore — before the implementation loads', () => {
    function fixture(): { mesh: HalfEdgeMesh; face: Face } {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        const face = [...mesh.faces.values()][0];
        // Any face will do: the point is the kind, not the geometry.
        face.surface = {
            kind: 'trimmed-rail',
            sourceKind: 'ruled',
            rails: {
                railA: { type: 'segment', a: new Vector3(0, 0, 0), b: new Vector3(2, 0, 0) },
                railB: { type: 'segment', a: new Vector3(0, 2, 0), b: new Vector3(2, 2, 0) },
            },
        };
        return { mesh, face };
    }

    // One synchronous test: the first `trimmedRailImplOrNull()` starts the
    // (async) load, so a later test could see it landed.
    it('reports, refuses, fills the planar way and does not pick while loading', () => {
        const { mesh, face } = fixture();
        expect(trimmedRailImplOrNull()).toBeNull();
        expect(meshHasTrimmedRail(mesh)).toBe(true);
        // The viewport knows to wait for the grid fill.
        expect(meshNeedsGridFill(mesh)).toBe(true);
        // Rule 21 reports rather than passes an unchecked face.
        expect(validateMesh(mesh).join('\n')).toMatch(/trimmed-rail not loaded/);
        // The ADR-043 policy refuses every edit on it.
        const v = mesh.getFaceVertices(face)[0];
        const a = analyzeEditOnFace(face, { kind: 'translate-vertex', vertex: v, delta: new Vector3() }, mesh);
        expect(a.permitted).toBe('reject');
        expect(a.resultKind).toBe('trimmed-rail');
        // No rail view, so it hosts nothing, and point-in-face cannot say
        // (ADR-026 §G slice 3): neither throws.
        expect(railHostOf(face)).toBeNull();
        expect(isRailView(face)).toBe(false);
        expect(pointInFaceTrimmedTriState(mesh, new Vector3(1, 1, 0), face)).toBe('indeterminate');
        expect(mesh.pointInFaceTrimmed(new Vector3(1, 1, 0), face)).toBe(false);
        expect(mesh.surfaceTrimForChord(new Vector3(0.5, 0.5, 0), new Vector3(1.5, 1.5, 0), face)).toBeNull();
        // Not pickable yet; nothing throws.
        const verts = mesh.getFaceVertices(face);
        const c = verts.reduce((s, x) => s.add(x.position), new Vector3()).divideScalar(verts.length);
        expect(raycastFace(face, verts, new Ray(c.clone().add(new Vector3(7, 9, 11)), new Vector3(-7, -9, -11).normalize()), new Vector3())).toBe(false);
        // The converter emits it exactly as it emitted a planar face.
        const asTrimmed = halfEdgeToMeshGL(mesh, 0).triVerts.length;
        face.surface = { kind: 'planar' };
        expect(halfEdgeToMeshGL(mesh, 0).triVerts.length).toBe(asTrimmed);
    });

    it('save / load carries the rails by value, and corrupt rails fall back to planar', () => {
        const { mesh, face } = fixture();
        const json = mesh.toJSON();
        const loaded = new HalfEdgeMesh();
        loaded.fromJSON(JSON.parse(JSON.stringify(json)));
        const s = loaded.faces.get(face.id)!.surface;
        expect(s.kind).toBe('trimmed-rail');
        if (s.kind === 'trimmed-rail' && s.rails.railB.type === 'segment') {
            expect(s.rails.railB.b.toArray()).toEqual([2, 2, 0]);
        }
        const bad = JSON.parse(JSON.stringify(json));
        for (const f of bad.faces) if (f.surface?.kind === 'trimmed-rail') f.surface.railA = { type: 'nonsense' };
        const fallback = new HalfEdgeMesh();
        fallback.fromJSON(bad);
        expect(fallback.faces.get(face.id)!.surface.kind).toBe('planar');
    });
});
