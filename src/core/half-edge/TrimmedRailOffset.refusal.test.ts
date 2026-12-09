/**
 * A refused Offset of a `trimmed-rail` face leaves the mesh as it was
 * (found 2026-10-05 by the ADR-106 Q4 work). A wall is built above an arc
 * or a line only; an edge of another kind with a curved face across it
 * (here an ellipse rim, the face across standing in for a curved one) was
 * refused only after the split vertices and their pillars were made.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Matrix4, Vector3 } from '../math/linear';
import { HalfEdgeMesh } from './HalfEdgeMesh';
import type { TrimmedRailFaceSurface } from './FaceSurface';
import { loadDevelopedArcEvaluator } from './DevelopedArcCore';
import { trimmedRailImplOrNull } from './TrimmedRailCore';
import { addCuboidShell } from './CuboidBuilder';
import { bakeRigidTransform } from '../scene/bakeRigidTransform';
import { monogonHost } from '../bsp/TrimmedRailRefit.testutil';
import { meshDifference } from '../bsp/MeshBoolean';
import { emptyRefitReport } from '../bsp/TrimmedRailRefit';

beforeAll(async () => { await loadDevelopedArcEvaluator(); });

describe('a refused Offset of a trimmed-rail face', () => {
    it('leaves the mesh untouched when an edge cannot carry a wall', () => {
        const host = monogonHost('c', { radius: 5, height: 8 });
        // A box notch partway round the wall, turned 25° about y: its faces
        // cut the wall in rulings and ellipse arcs.
        const box = new HalfEdgeMesh();
        addCuboidShell(box, { min: new Vector3(3.5, -2, -1.5), max: new Vector3(12, 2, 1.5) });
        bakeRigidTransform(box, new Matrix4().makeRotationY(0.44).setPosition(0, 0, 4));
        const r = meshDifference(host.mesh, box, { refitCurvedFaces: true, refitReport: emptyRefitReport() });
        if (!r.ok) throw new Error('Boolean failed');
        const mesh = r.mesh;
        const wall = [...mesh.faces.values()].find((f) => f.surface.kind === 'trimmed-rail')!;
        const rim = mesh.getFaceHalfEdges(wall, 'all').find((h) => h.curve.type === 'ellipse')!;
        expect(rim).toBeDefined();
        // The face across the ellipse, made curved: a wall would have to stand on the ellipse.
        rim.twin!.face!.surface = { kind: 'trimmed-rail', rails: (wall.surface as TrimmedRailFaceSurface).rails, sourceKind: 'ruled' };
        const before = JSON.stringify(mesh.toJSON());
        expect(() => trimmedRailImplOrNull()!.offset.offset(mesh, wall, 0.3, undefined, { check: false })).toThrow();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
    }, 120_000);
});
