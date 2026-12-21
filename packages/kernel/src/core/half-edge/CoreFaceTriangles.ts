/**
 * One face's triangles from the tessellation core, for the readers of a
 * face's fill (area, flux, a highlight, a pick): the triangles the
 * viewport draws the face with (`HostPatch.viewportFill`), before its rim
 * closing (which moves no point off the face).
 *
 * A flat face among flat faces is drawn from its corners alone
 * ({@link isLocalFace}), as the viewport draws it. Any other face is drawn
 * off a rim sampler over the whole mesh, kept per mesh and chord rule
 * while the mesh's change journal reads no write (a mesh the journal
 * cannot follow builds one each call).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { isTrimRailWall } from './HostPatchCore';
import { routesToStrip } from './RimSamplerFrames';
import { halfEdgesOfEdge } from './RadialRingCore';
import { RimSampler } from './RimSampler';
import { meshRule } from './SamplingRule';
import { sampleCoreFace } from './MeshGLEmit';
import { samplePlanarCorners } from './FaceSamplers';
import { OWN_SIZE_DEVIATION, type ChordDeviation } from './RenderDeviation';
import type { JournalReader } from './KernelJournal';

/**
 * A face drawn as a plane from its boundary alone (`faceRoute`'s planar
 * way): a planar face, or a ruled face that is flat (not a strip, not an
 * Offset bump's wall).
 * @internal
 */
export function isFlatFace(mesh: HalfEdgeMesh, face: Face): boolean {
    const kind = face.surface.kind;
    if (kind === 'planar') return true;
    if (kind !== 'ruled' && kind !== 'developable-bezier') return false;
    return !isTrimRailWall(face) && !routesToStrip(mesh, face);
}

/**
 * A face whose drawing reads only its own corners: flat, every edge
 * straight, and every face across its edges flat (no strip or grid
 * splits the rims it shares).
 * @internal
 */
export function isLocalFace(mesh: HalfEdgeMesh, face: Face, loops: readonly (readonly HalfEdge[])[]): boolean {
    if (!isFlatFace(mesh, face)) return false;
    for (const loop of loops) {
        for (const he of loop) {
            if (he.curve.type !== 'line') return false;
            for (const x of halfEdgesOfEdge(he)) if (x.face && x.face !== face && !isFlatFace(mesh, x.face)) return false;
        }
    }
    return true;
}

/**
 * Each loop of `face`, outer first, as `getFaceEdges` reads it.
 * @internal
 */
export function faceLoops(mesh: HalfEdgeMesh, face: Face): HalfEdge[][] {
    const loops = [mesh.getFaceEdges(face, 'outer')];
    for (let li = 0; li < face.innerLoops.length; li++) loops.push(mesh.getFaceEdges(face, li));
    return loops;
}

/** The rim samplers kept per mesh, by chord rule, and the journal as they last read it. */
const kept = new WeakMap<HalfEdgeMesh, { reader: JournalReader; samplers: Map<string, RimSampler> }>();

function ruleKey(deviation: ChordDeviation): string {
    return typeof deviation === 'number' ? String(deviation) : `${deviation.cap},${deviation.fraction ?? 1}`;
}

/** The rim sampler over `mesh` at `deviation`, kept while the journal reads no write. */
function samplerOf(mesh: HalfEdgeMesh, deviation: ChordDeviation): RimSampler {
    let k = kept.get(mesh);
    if (!k) kept.set(mesh, (k = { reader: mesh.journal.listen(), samplers: new Map() }));
    const read = k.reader.read();
    if (read.untracked || read.entities.length > 0) k.samplers.clear();
    const key = ruleKey(deviation);
    let s = k.samplers.get(key);
    if (!s) k.samplers.set(key, (s = new RimSampler(mesh, meshRule(deviation))));
    return s;
}

/**
 * `face`'s triangles as a flat `[x, y, z, …]` buffer, three points a
 * triangle, and whether they are already wound by the face's loops
 * (`wound`: a flat face's are; a curved face's are wound as its surface
 * runs, and the caller turns them to the loops). `filled`: a holed strip
 * whose holes would not trim, drawn whole (the viewport keeps its own
 * path for it). `null` when the core draws nothing for the face.
 * @internal
 */
export function coreFaceTriangles(
    mesh: HalfEdgeMesh,
    face: Face,
    deviation: ChordDeviation = OWN_SIZE_DEVIATION,
): { positions: number[]; wound: boolean; filled: boolean } | null {
    const loops = faceLoops(mesh, face);
    if (isLocalFace(mesh, face, loops)) {
        const one = samplePlanarCorners(mesh, face);
        if (one && one.triangles.length > 0) return { positions: flatten(one.positions, one.triangles), wound: true, filled: false };
    }
    const one = sampleCoreFace(mesh, face, samplerOf(mesh, deviation));
    if (!one || one.sampled.triangles.length === 0) return null;
    return { positions: flatten(one.sampled.positions, one.sampled.triangles), wound: one.route === 'planar', filled: one.holeFilled };
}

function flatten(P: ReadonlyArray<{ x: number; y: number; z: number }>, T: readonly number[]): number[] {
    const out: number[] = [];
    for (const i of T) out.push(P[i].x, P[i].y, P[i].z);
    return out;
}
