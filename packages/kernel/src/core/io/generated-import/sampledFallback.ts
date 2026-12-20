/**
 * A refused shell's fallback faces, each marked `sampled` where it stands
 * for geometry the kernel did not keep: a curved shell face (NURBS,
 * ruled, a cone's tip, rails), or a flat one with a curved edge. A flat
 * face bounded by straight edges comes in as it is, exact, and is left
 * unmarked. A fallback face that names no shell face is marked when the
 * shell has any curved face or edge. The builder turns the mark into the
 * built faces' `source` (`FaceSource.ts`).
 * @internal
 */
import type { ImportFace, ImportShell } from './ImportIR';
import type { HalfEdgeMesh } from '../../half-edge/HalfEdgeMesh';
import type { FaceSource } from '../../half-edge/FaceSource';

/**
 * `h.fallback`, with `sampled` set on the faces that stand for curved
 * geometry. Faces already marked, or needing no mark, are returned as
 * they are.
 * @internal
 */
export function sampledFallback(h: ImportShell): ImportFace[] {
    if (h.fallback.length === 0) return h.fallback;
    const curvedEdge = (e: number) => {
        const edge = h.edges[e < 0 ? -(e + 1) : e];
        return !!edge && (edge.bezier !== undefined || edge.arc !== undefined);
    };
    const curved = (k: number): boolean => {
        const f = h.faces[k];
        if (!f) return true;
        if (f.surface || f.ruled || f.tip || f.rails) return true;
        return f.loops.some((l) => l.some(curvedEdge));
    };
    const any = h.revolution !== undefined || h.faces.some((_, k) => curved(k));
    if (!any) return h.fallback;
    return h.fallback.map((f) => {
        if (f.sampled) return f;
        const mark = f.shellFace === undefined ? any : curved(f.shellFace);
        return mark ? { ...f, sampled: true as const } : f;
    });
}

/**
 * The faces of a shell its fallback holds nothing for: all of them when it
 * is empty, else those no fallback face names (`ImportFace.shellFace`). A
 * fallback that names no face is not counted.
 * @internal
 */
export function fallbackLost(h: ImportShell): number {
    if (h.fallback.length === 0) return h.faces.length;
    const named = new Set<number>();
    for (const f of h.fallback) if (f.shellFace !== undefined) named.add(f.shellFace);
    return named.size ? h.faces.length - named.size : 0;
}

/**
 * Follows which built faces came from `sampled` source faces through a
 * build from triangles: `input` and `options` go to `meshGLToHalfEdge`
 * (each triangle's face id is 1 when its source face is sampled, else 0),
 * and `mark` then marks those faces a mesh's facets. A build that tracks
 * triangles by index itself passes its own map (`byTriangle`: face id to
 * triangle indices) to `mark`. Null when no source face is sampled.
 * @internal
 */
export function facetTracker(sampled: ReadonlySet<number> | undefined, triFace: readonly number[]): {
    input: { faceID: Uint32Array };
    options: { composedFaceToInputFaceIds: Map<string, Set<number>> };
    mark: (mesh: HalfEdgeMesh, byTriangle?: ReadonlyMap<string, ReadonlySet<number>>) => void;
} | null {
    if (!sampled?.size) return null;
    const flags = Uint32Array.from(triFace, (f) => (sampled.has(f) ? 1 : 0));
    if (!flags.includes(1)) return null;
    const map = new Map<string, Set<number>>();
    return {
        input: { faceID: flags },
        options: { composedFaceToInputFaceIds: map },
        mark: (mesh, byTriangle) => {
            const isSampled = byTriangle ? (ts: ReadonlySet<number>) => [...ts].some((t) => flags[t] === 1) : (ids: ReadonlySet<number>) => ids.has(1);
            for (const [id, ids] of byTriangle ?? map) {
                const f = mesh.faces.get(id);
                if (f && isSampled(ids)) f.source = FACETED;
            }
        },
    };
}

const FACETED: FaceSource = { kind: 'faceted' };
