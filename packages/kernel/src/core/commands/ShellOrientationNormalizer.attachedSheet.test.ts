/**
 * A closed shell carrying an attached sheet (ADR-110 D7) and wound against
 * its sign: the orientation pass cannot turn the shell alone, and must not
 * throw (Thingi10K 50108, 2026-11-21: it threw inside the command manager,
 * which left the half-done step in the mesh with no undo entry). It is
 * reported by `invertedShellBesideSheets` instead.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { addCuboidShell } from '../half-edge/CuboidBuilder';
import { isMeshClosed } from '../half-edge/MeshValidator';
import { RADIAL_FRAMES, boxWithFin } from '../half-edge/RadialFixtures.testutil';
import { invertedShellBesideSheets, normalizeShellOrientation, setShellSignResolver } from './ShellOrientationNormalizer';
import { Vector3 } from '../math/linear';

afterEach(() => setShellSignResolver(null));

describe('shell orientation beside an attached sheet', () => {
    it('leaves a box with a fin as it is when its sign says it is inside out, and names it', () => {
        const { mesh } = boxWithFin(RADIAL_FRAMES['axis-aligned']);
        expect(isMeshClosed(mesh)).toBe(true);
        expect(invertedShellBesideSheets(mesh)).toBe(false);
        setShellSignResolver(() => '-1'); // the box's outward winding is now the wrong one
        const before = JSON.stringify(mesh.toJSON());
        expect(() => normalizeShellOrientation(mesh)).not.toThrow();
        expect(normalizeShellOrientation(mesh)).toBeNull();
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(invertedShellBesideSheets(mesh)).toBe(true);
    });

    it('a shell with no sheet is the orientation pass\'s to turn, not reported', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(2, 2, 2) });
        setShellSignResolver(() => '-1');
        expect(invertedShellBesideSheets(mesh)).toBe(false);
        expect(normalizeShellOrientation(mesh)?.expectedSign).toBe('-1');
    });
});
