/**
 * A push whose new walls run through its own solid (#860). Pushing a face
 * moves it and stands walls on its edges; where the slab it sweeps runs
 * into another part of the same solid (a face tilted over the solid's own
 * side), those walls pass through that side, and the shell crossed
 * itself, unnoticed: the faces share no edge, so only rule 45 sees them.
 *
 * Such a push is read again as what it means: the solid at the start
 * joined with the slab the face sweeps (an outward push), or cut by it
 * (an inward one), by the exact Boolean. The slab is the face's own copy
 * pushed alone, the same verb on a face that bounds nothing. A Boolean
 * that declines leaves the push refused, as an invalid result is: a
 * shell through itself is never committed.
 *
 * Read only where the push swept (`facesThePushSwept`), and only when the
 * shell did not cross there before it (a mesh read from a file that
 * already ran through itself is pushed as it was).
 *
 * @module
 */
import type { Box3 } from '../math/linear';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { findSolidShells, solidPartOf } from '../half-edge/DisjointShells';
import { facesThePushSwept, putSolidsBack } from '../half-edge/PushJoinsSolids';
import { facesMeetImplOrNull } from '../half-edge/FacesMeetCore';
import { snapshotForRestore } from '../half-edge/RestoreInPlace';
import { faceIdsNamedInMesh, giveFaceIds } from '../half-edge/FaceIdKeep';
import { invalidResultRefusal } from '../half-edge/OffsetSelfCrossing';
import type { CarverOrLoading } from '../half-edge/ExactCarve';
import type { FaceOffsetApplied, FaceOffsetInput } from './OffsetCore';
import { restoreStart, type OffsetNoticeEnv } from './OffsetStepEnv';

/**
 * What {@link pushThroughItself} did.
 * @internal
 */
export type ThroughItself =
    | { kind: 'clear' }
    | { kind: 'rebuilt'; top: FaceOffsetApplied['top'] }
    | { kind: 'refused'; code: string; message: string; detail: string }
    | { kind: 'loading' };

/**
 * After the push of `input.faceId` (the mesh as the push left it, the face
 * now `topId`, `startBox` its box before): `clear` when no wall runs
 * through its own solid; else the mesh is rebuilt from the start as the
 * solid joined with or cut by the slab (`rebuilt`), or restored to the
 * start (`refused`, `loading`). `apply` is the push itself, run on the
 * face's lone copy for its slab.
 * @internal
 */
export function pushThroughItself(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    topId: string,
    startBox: Box3,
    carver: () => CarverOrLoading,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
): ThroughItself {
    const meet = facesMeetImplOrNull();
    const swept = meet && facesThePushSwept(mesh, topId, startBox);
    if (!meet || !swept) return { kind: 'clear' };
    const crossings = meet.checkFacesMeet(mesh, { faces: swept });
    if (crossings.length === 0) return { kind: 'clear' };
    const zz = (...a: unknown[]) => { if (globalThis.process?.env?.ZZ860) console.error('ZZ860', ...a); };
    zz('crossings', crossings.length, crossings.slice(0, 4).join(' ; '));
    for (const c of crossings.slice(0, 4)) for (const id of c.match(/Faces (\S+) and (\S+):/)!.slice(1)) { const f = mesh.faces.get(id); if (f) zz('face', id, f.surface.kind, mesh.getFaceVertices(f).length, JSON.stringify(mesh.getFaceVertices(f).slice(0, 8).map((v) => v.position.toArray().map((x) => +x.toPrecision(6))))); }
    const after = snapshotForRestore(mesh);
    restoreStart(mesh, input.startState);
    // Faces that crossed before the push: not this push's doing.
    const before = new Set([...swept].filter((id) => mesh.faces.has(id)));
    zz('before', meet.checkFacesMeet(mesh, { faces: before }).length, 'distance', input.distance, 'face', input.faceId, mesh.faces.get(input.faceId)?.surface.kind);
    if (meet.checkFacesMeet(mesh, { faces: before }).length > 0) {
        restoreStart(mesh, after);
        return { kind: 'clear' };
    }
    const refused = (): ThroughItself => {
        const why = invalidResultRefusal(mesh, input.faceId, crossings);
        zz('refused', why.code, 'faces', mesh.faces.size);
        if (mesh.faces.size < 400) { const zlib = globalThis.process.getBuiltinModule('node:zlib'); const b = zlib.gzipSync(JSON.stringify(mesh.toJSON())).toString('base64'); for (let i = 0; i < b.length; i += 20000) zz('dump', i, b.slice(i, i + 20000)); zz('dumpend', input.faceId, input.distance, JSON.stringify(input.shear)); }
        return { kind: 'refused', code: why.code, message: why.message, detail: `(${crossings[0]})` };
    };
    const drill = carver();
    if (drill === 'loading') return { kind: 'loading' };
    const split = findSolidShells(mesh);
    const shell = split.solids.find((s) => s.has(input.faceId));
    const face = mesh.faces.get(input.faceId);
    const slab = face && slabOf(mesh, input, apply);
    if (!drill || !shell || !face || !slab) { zz('noslab', !!drill, !!shell, !!face, !!slab); return refused(); }
    const solid = solidPartOf(mesh, [shell]);
    const refusal = input.distance > 0 ? drill.fuseSolidExactly(solid, slab.mesh) : drill.carveCutterExactly(solid, slab.mesh);
    const post = refusal ? [] : meet.checkFacesMeet(solid);
    zz('slab', slab ? slab.mesh.faces.size : null, 'refusal', JSON.stringify(refusal), 'post', post.length, post.slice(0, 3).join(' ; '));
    if (refusal || post.length > 0) return refused();
    // The slab's far cap stands for the pushed face: its id and its color.
    const top = solid.faces.get(slab.topId);
    if (top) {
        if (face.color !== undefined) top.color = face.color;
        if (slab.topId !== input.faceId) giveFaceIds(solid, new Map([[top, input.faceId]]), faceIdsNamedInMesh(solid));
    }
    putSolidsBack(mesh, split, split.solids.filter((s) => s !== shell), solid);
    return { kind: 'rebuilt', top: mesh.faces.get(input.faceId) };
}

/**
 * The slab the push of `input.faceId` sweeps: the face's lone copy (its
 * vertices duplicated, then everything else removed), pushed as `input`
 * says. `null` when the copy holds more than the face (another face or a
 * wire on its corners) or its push is refused.
 */
function slabOf(
    mesh: HalfEdgeMesh,
    input: FaceOffsetInput,
    apply: (sheet: HalfEdgeMesh, input: FaceOffsetInput, env: OffsetNoticeEnv) => FaceOffsetApplied,
): { mesh: HalfEdgeMesh; topId: string } | null {
    const sheet = new (mesh.constructor as new () => HalfEdgeMesh)();
    sheet.fromJSON(mesh.toJSON());
    const face = sheet.faces.get(input.faceId)!;
    const map = sheet.duplicateEntitiesMapped(new Set(sheet.getFaceVertices(face).map((v) => v.id)));
    const copyId = map.faces.get(input.faceId);
    sheet.deleteEntities(new Set([...mesh.faces.keys(), ...mesh.halfEdges.keys(), ...mesh.vertices.keys()]));
    const copy = copyId ? sheet.faces.get(copyId) : undefined;
    if (!copy || sheet.faces.size !== 1) return null;
    for (const h of sheet.halfEdges.values()) if (h.face !== copy && h.twin?.face !== copy) return null;
    const quiet: OffsetNoticeEnv = { notify: () => undefined, warn: () => undefined, formatDistance: String };
    const r = apply(sheet, { ...input, faceId: copyId!, startState: snapshotForRestore(sheet) }, quiet);
    if (!r.applied || !r.executed || !r.top) return null;
    return { mesh: sheet, topId: r.top.id };
}
