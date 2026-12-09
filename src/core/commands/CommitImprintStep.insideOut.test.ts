/**
 * The commit imprint does not keep a cut that closes part of an open
 * surface into a shell wound inside out with a sheet still attached
 * (Thingi10K 50108, 2026-11-21: a face of a sheet pushed in, its walls cut
 * where they cross the sheet). No orientation pass can turn that shell
 * alone; the operation's own result stands, with a note.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Vector3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import type { CommitImprintImpl, CommitImprintReport } from '../half-edge/CommitImprintCore';
import { RADIAL_FRAMES, addQuadSheet, boxWithFin } from '../half-edge/RadialFixtures.testutil';
import { MeshHistory } from './MeshHistory';
import { SnapshotCommand } from './MeshCommands';
import { runCommitImprint } from './CommitImprintStep';
import { setShellSignResolver } from './ShellOrientationNormalizer';
import type { VerbNotice } from '../verbs/VerbNotice';

afterEach(() => setShellSignResolver(null));

/** An imprint that "cuts" by turning the mesh into a box with a fin. */
function closingImpl(): CommitImprintImpl {
    const impl: Partial<CommitImprintImpl> = {
        subjectSince: () => ({}),
        hasCandidates: () => true,
        imprintCommitted: (mesh: HalfEdgeMesh): CommitImprintReport => {
            mesh.fromJSON(boxWithFin(RADIAL_FRAMES['axis-aligned']).mesh.toJSON());
            return { pierces: 0, cutFaces: 1, notes: [] };
        },
        findSelfCrossings: () => [],
    };
    return impl as CommitImprintImpl;
}

function run(sign: '+1' | '-1') {
    setShellSignResolver(() => sign);
    const mesh = new HalfEdgeMesh();
    const cm = new MeshHistory();
    let faceId = '';
    const op = new SnapshotCommand(mesh, () => {
        faceId = addQuadSheet(mesh, [new Vector3(5, 0, 0), new Vector3(6, 0, 0), new Vector3(6, 1, 0), new Vector3(5, 1, 0)]).face.id;
    }, 'Offset');
    expect(cm.execute(op)).toBe(true);
    const afterOp = JSON.stringify(mesh.toJSON());
    const notices: VerbNotice[] = [];
    const merged = runCommitImprint(closingImpl(), cm, mesh, op, { name: 'Offset', subject: { faceIds: [faceId] } }, {
        notify: (n) => notices.push(n), formatDistance: String,
    });
    return { mesh, afterOp, notices, merged };
}

describe('commit imprint closing a shell inside out beside a sheet', () => {
    it('is undone: the operation stands, with a note', () => {
        const { mesh, afterOp, notices, merged } = run('-1'); // the fin box's outward winding is the wrong one
        expect(merged).not.toBeNull();
        expect(JSON.stringify(mesh.toJSON())).toBe(afterOp);
        expect(notices.map((n) => n.code)).toEqual(['imprint.closes-inside-out']);
    });

    it('a shell closed right side out is kept', () => {
        const { mesh, notices } = run('+1');
        expect(mesh.faces.size).toBe(7);
        expect(notices).toEqual([]);
    });
});
