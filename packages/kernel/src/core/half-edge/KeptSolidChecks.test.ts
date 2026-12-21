/**
 * The gate's whole-solid rules kept from the journal (`KeptSolidChecks`):
 * the same answers as the whole walks, in the same words, after each kind
 * of edit, at the cost of what the edit wrote.
 */
import { describe, it, expect } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { _keptShareMeasures, keptSolidChecks } from './KeptSolidChecks';
import { signedVolumeViolation } from './MeshValidator';
import { everyHalfEdgeTwoFaced } from './ValidatorRuleScope';
import { reindexMovedVertices } from './ReindexMovedVertices';
import { checkWrites, trackWrites } from './ScopedValidation';

function field(n: number, at = new Vector3()): HalfEdgeMesh {
    const mesh = new HalfEdgeMesh();
    for (let i = 0; i < n; i++) addCuboidShell(mesh, { min: new Vector3(at.x + i * 3, at.y, at.z), max: new Vector3(at.x + i * 3 + 2, at.y + 2, at.z + 1) });
    return mesh;
}

/** The kept answers, checked against the whole walks. */
function agree(mesh: HalfEdgeMesh): { volume: string | null; twoFaced: boolean } {
    const kept = keptSolidChecks(mesh)!;
    const volume = kept.signedVolumeViolation();
    expect(volume).toBe(signedVolumeViolation(mesh, '+1'));
    expect(kept.everyHalfEdgeTwoFaced).toBe(everyHalfEdgeTwoFaced(mesh));
    return { volume, twoFaced: kept.everyHalfEdgeTwoFaced };
}

const topOf = (mesh: HalfEdgeMesh, x: number): Face =>
    [...mesh.faces.values()].find((f) => mesh.getFaceVertices(f).every((v) => v.position.z > 0.5 && v.position.x >= x && v.position.x <= x + 2))!;

/** Mirror the shell whose corners lie in `[x, x + 2]` across its own middle in x: it turns inside out. */
function mirrorShell(mesh: HalfEdgeMesh, x: number): void {
    const moved = [...mesh.vertices.values()].filter((v) => v.halfEdge && v.position.x >= x && v.position.x <= x + 2);
    for (const v of moved) v.position.x = 2 * x + 2 - v.position.x;
    reindexMovedVertices(mesh, new Set(moved.map((v) => v.id)));
}

describe('KeptSolidChecks', () => {
    it('answers as the whole walks after a push, a new shell, a move and a reload', () => {
        const mesh = field(30);
        expect(agree(mesh)).toEqual({ volume: null, twoFaced: true });
        mesh.extrudeFace(topOf(mesh, 6), 0.5);
        agree(mesh);
        addCuboidShell(mesh, { min: new Vector3(-50, -50, -50), max: new Vector3(-49, -49, -49) });
        agree(mesh);
        const v = [...mesh.vertices.values()].find((x) => x.position.x === -50 && x.position.z === -49)!;
        v.position.z = -48.5;
        reindexMovedVertices(mesh, new Set([v.id]));
        agree(mesh);
        mesh.fromJSON(mesh.toJSON());
        expect(agree(mesh).volume).toBeNull();
    });

    it('measures again only the faces an edit wrote', () => {
        const mesh = field(200);
        agree(mesh);
        const before = _keptShareMeasures();
        mesh.extrudeFace(topOf(mesh, 300), 0.25);
        agree(mesh);
        const measured = _keptShareMeasures() - before;
        expect(measured).toBeGreaterThan(0);
        expect(measured).toBeLessThan(20);
    });

    it('a shell turned inside out among others passes, as the whole sum does', () => {
        const mesh = field(10);
        agree(mesh);
        mirrorShell(mesh, 9);
        expect(agree(mesh).volume).toBeNull();
    });

    it('a model turned inside out is the whole run\'s violation, in its words', () => {
        const mesh = field(10);
        agree(mesh);
        const all = [...mesh.vertices.values()].filter((v) => v.halfEdge);
        for (const v of all) v.position.x = -v.position.x;
        reindexMovedVertices(mesh, new Set(all.map((v) => v.id)));
        expect(agree(mesh).volume).toMatch(/^Mesh: signed volume is -/);
        // And back.
        for (const v of all) v.position.x = -v.position.x;
        reindexMovedVertices(mesh, new Set(all.map((v) => v.id)));
        expect(agree(mesh).volume).toBeNull();
    });

    it('an opened face is the whole run\'s, and closing it again is kept', () => {
        const mesh = field(10);
        agree(mesh);
        const face = [...mesh.faces.values()][7];
        const loop = mesh.getFaceHalfEdges(face);
        for (const h of loop) h.face = null;
        mesh.faces.delete(face.id);
        expect(agree(mesh).twoFaced).toBe(false);
        mesh.faces.set(face.id, face);
        for (const h of loop) h.face = face;
        expect(agree(mesh)).toEqual({ volume: null, twoFaced: true });
    });

    it('a model far from the origin, and a model whose volume is small against its spread, answer as the whole run', () => {
        const far = field(20, new Vector3(1e6, -3e6, 2e5));
        agree(far);
        far.extrudeFace(topOf(far, 1e6 + 9), -0.5);
        agree(far);
        // Thin slivers far apart: the bounds do not settle it, the whole run does.
        const thin = new HalfEdgeMesh();
        for (let i = 0; i < 50; i++) addCuboidShell(thin, { min: new Vector3(i * 1e4, 0, 0), max: new Vector3(i * 1e4 + 1e-3, 1e-3, 1e-3) });
        agree(thin);
        mirrorShell(thin, 0);
        agree(thin);
    });

    it('the gate\'s scoped check reads it: a clean step adds nothing, an inverting one is fresh', () => {
        const mesh = field(40);
        const tracker = trackWrites(mesh)!;
        tracker.take();
        mesh.extrudeFace(topOf(mesh, 30), 0.5);
        expect(checkWrites(mesh, tracker.take().entities, new Set()).fresh).toEqual([]);
        const all = [...mesh.vertices.values()].filter((v) => v.halfEdge);
        for (const v of all) v.position.y = -v.position.y;
        reindexMovedVertices(mesh, new Set(all.map((v) => v.id)));
        const { fresh } = checkWrites(mesh, tracker.take().entities, new Set());
        expect(fresh).toContain(signedVolumeViolation(mesh, '+1'));
        tracker.close();
    });
});
