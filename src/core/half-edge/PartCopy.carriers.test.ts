/**
 * A part copy carries the carriers of the part alone (`carriersOfPart`),
 * on both of `PartCopy.ts`'s paths: the copy from records and the clone
 * with the rest deleted. A model edited through a command has carriers;
 * before they were pruned on both paths, the self-check in `copyPart`
 * threw for every such model, and a self-crossing loft resolved through
 * it was reported instead.
 *
 * And a command step that writes nothing in a mesh never synced leaves
 * its saved bytes as they were (`watchCarriers`).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh, type Face } from './HalfEdgeMesh';
import { addCuboidShell } from './CuboidBuilder';
import { copyPart, copyPartOrClone } from './PartCopy';
import { syncedCarriers } from './CarrierSync';
import { NO_CARRIERS } from './CarrierTable';
import { loadCommitImprint } from './CommitImprintCore';
import { findSelfCrossings, resolveSelfCrossings } from './SelfCrossing';
import { loftFaceToProfile } from './Loft';
import { validateMesh } from './MeshValidator';
import { handFace } from '../math/CurveSurfaceIntersection.testutil';
import { MeshHistory } from '../commands/MeshHistory';
import { SnapshotCommand } from '../commands/MeshCommands';

beforeAll(async () => { await loadCommitImprint(); }, 600_000);

/** Give every flat face and line of `mesh` its carrier, as a command's sync would. */
function withCarriers(mesh: HalfEdgeMesh): void {
    mesh.records.carriers = syncedCarriers(mesh, NO_CARRIERS, null);
}

function closure(mesh: HalfEdgeMesh, faces: readonly Face[]): Set<string> {
    const keep = new Set<string>();
    for (const f of faces) {
        keep.add(f.id);
        for (const h of mesh.getFaceHalfEdges(f)) {
            keep.add(h.id);
            keep.add(h.vertex.id);
            if (h.twin) { keep.add(h.twin.id); keep.add(h.twin.vertex.id); }
        }
    }
    return keep;
}

describe('a part copy of a model with carriers', () => {
    it('carries the carriers of the part alone, on both paths', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const second = addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 2, 1) });
        withCarriers(mesh);
        expect(mesh.records.carriers.ofFace.size).toBe(12);
        const keep = closure(mesh, second);
        const copy = copyPart(mesh, keep);
        expect(copy).not.toBeNull();
        const t = copy!.records.carriers;
        expect([...t.ofFace.keys()].sort()).toEqual(second.map((f) => f.id).sort());
        for (const c of t.ofFace.values()) expect(t.plane(c)).toBeDefined();
        expect(t.carriers.size).toBe(6);
        // The source keeps its own.
        expect(mesh.records.carriers.ofFace.size).toBe(12);
        expect(JSON.stringify(copyPartOrClone(mesh, keep).toJSON())).toBe(JSON.stringify(copy!.toJSON()));
    });

    it('a loft whose corners pair the wrong way round still resolves as the solid its surface encloses', () => {
        const mesh = new HalfEdgeMesh();
        const src = handFace(mesh, [new Vector3(-1, -1, -1), new Vector3(1, -1, -1), new Vector3(1, 1, -1), new Vector3(-1, 1, -1)], () => ({ kind: 'planar' }));
        const loop = mesh.getFaceVertices(src).map((v) => v.position.clone());
        loftFaceToProfile(mesh, src, [loop[0], loop[3], loop[2], loop[1]].map((p) => p.clone().setZ(1)));
        withCarriers(mesh);
        expect(mesh.records.carriers.empty).toBe(false);
        expect(findSelfCrossings(mesh, [...mesh.faces.values()])).toHaveLength(2);
        const res = resolveSelfCrossings(mesh, [...mesh.faces.values()]);
        expect(res.reported).toEqual([]);
        expect(res.resolvedShells).toBe(1);
        expect(mesh.faces.size).toBe(10);
        expect(validateMesh(mesh)).toEqual([]);
    }, 600_000);
});

describe('a step that writes nothing', () => {
    it('leaves a mesh never synced byte for byte as it was; the next step that writes gives it carriers', () => {
        const mesh = new HalfEdgeMesh();
        addCuboidShell(mesh, { min: new Vector3(0, 0, 0), max: new Vector3(1, 1, 1) });
        const before = JSON.stringify(mesh.toJSON());
        const cmds = new MeshHistory();
        expect(cmds.execute(new SnapshotCommand(mesh, () => {}, 'Nothing'))).toBe(true);
        expect(JSON.stringify(mesh.toJSON())).toBe(before);
        expect(cmds.execute(new SnapshotCommand(mesh, () => {
            addCuboidShell(mesh, { min: new Vector3(3, 0, 0), max: new Vector3(4, 1, 1) });
        }, 'Box'))).toBe(true);
        expect(mesh.records.carriers.ofFace.size).toBe(12);
    });
});
