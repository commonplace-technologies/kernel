/**
 * Stamping a committed operation's lineage onto the topology it produced.
 * Moved from host code (which
 * re-exports it) so core verbs can stamp without importing from the tools
 * (Make Geometry stamps what it draws from guides).
 * @internal
 */
import { randomUuid } from './EntityId';
import { WORLD_AUTHORING_CAMERA, type EntityLineage } from '../lineage';
import type { Face, HalfEdge, HalfEdgeMesh } from './HalfEdgeMesh';
import { facesAroundEdge } from './RadialRingCore';
import type { IdsBefore } from './PresenceMark';

/**
 * Mint the {@link EntityLineage} for one committed modeling operation:
 * a fresh `operationId`, the given authoring camera, and the
 * deduplicated union of the gesture points' traced ids (omitted when
 * empty). Call once per commit; every entity the commit produces shares
 * the record. Moved from host code (which re-exports it)
 * for the draw verbs.
 * @internal
 */
export function makeTracedLineage(
    authoringCamera: string,
    tracedIdGroups: readonly (readonly string[])[],
): EntityLineage {
    const union: string[] = [];
    for (const group of tracedIdGroups) {
        for (const id of group) {
            if (!union.includes(id)) union.push(id);
        }
    }
    return {
        authoringCamera,
        operationId: randomUuid(),
        ...(union.length > 0 ? { tracedFrom: union } : {}),
    };
}

/**
 * The authoring camera a commit stamps: the active
 * saved drawing-plane camera's id, or {@link WORLD_AUTHORING_CAMERA} on
 * the transient screen camera or with no scene graph.
 * @internal
 */
export function activeAuthoringCamera(
    // Structural, not the scene graph: the kernel does not import the scene (ADR-037).
    sceneGraph: { activeCamera?(): { id: string; persistence?: string } | undefined; getActiveCamera?(): { id: string; persistence?: string } | undefined } | null | undefined,
): string {
    const cam = sceneGraph?.activeCamera ? sceneGraph.activeCamera() : sceneGraph?.getActiveCamera?.();
    return cam && cam.persistence === 'saved' ? cam.id : WORLD_AUTHORING_CAMERA;
}

/**
 * Stamp one committed modeling operation's lineage onto the topology it
 * produced — call INSIDE the tool's command
 * closure, after the kernel mutation, so the `SnapshotCommand`
 * after-state (and therefore redo, save, and load) carries it:
 *
 * - every produced half-edge AND its twin receive the operation's
 *   {@link EntityLineage} (the record is treated as immutable and
 *   shared);
 * - every face **created by this operation** (absent from
 *   `preFaceIds`, adjacent to a produced half-edge — loop-close
 *   detection and face splits both leave the new face adjacent to the
 *   drawn topology) receives the operation's authoring
 *   camera/operation id with `tracedFrom` widened to the union over the
 *   face's outer-boundary edges — so a pentagon face closed by the
 *   fifth traced segment records ALL the construction entities its five
 *   edges were traced from, not only the closing segment's.
 *
 * Pre-existing faces (e.g. the surviving half of a split) keep their
 * own lineage untouched.
 * @internal
 */
export function stampTracedTopology(
    mesh: HalfEdgeMesh,
    segments: readonly HalfEdge[],
    preFaceIds: IdsBefore,
    lineage: EntityLineage,
): void {
    for (const seg of segments) {
        seg.lineage = lineage;
        if (seg.twin) seg.twin.lineage = lineage;
    }
    const stamped = new Set<string>();
    for (const seg of segments) {
        // Every face on the traced segment (ADR-110 phase 2).
        for (const face of facesAroundEdge(seg)) {
            if (preFaceIds.has(face.id) || stamped.has(face.id)) continue;
            stamped.add(face.id);
            if (face.lineage) continue;
            face.lineage = {
                authoringCamera: lineage.authoringCamera,
                operationId: lineage.operationId,
                ...(() => {
                    const union = collectBoundaryTracedFrom(mesh, face, lineage);
                    return union.length > 0 ? { tracedFrom: union } : {};
                })(),
            };
        }
    }
}

/**
 * {@link stampTracedTopology} over everything a mutation created: every
 * half-edge of `mesh` whose id is not in `pre.edgeIds`, and every face not
 * in `pre.faceIds` that one of them bounds. For an operation that builds
 * more than a drawn chain (a cuboid's shell, an offset's walls), where the
 * produced half-edges are not handed back one by one.
 * @internal
 */
export function stampNewTopology(
    mesh: HalfEdgeMesh,
    pre: { edgeIds: ReadonlySet<string>; faceIds: ReadonlySet<string> },
    lineage: EntityLineage,
): void {
    const fresh: HalfEdge[] = [];
    for (const he of mesh.halfEdges.values()) if (!pre.edgeIds.has(he.id)) fresh.push(he);
    stampTracedTopology(mesh, fresh, pre.faceIds, lineage);
}

/**
 * Union of `tracedFrom` ids over a face's outer-boundary edges plus the
 * closing operation's own ids — the face-level provenance derivation
 * used by {@link stampTracedTopology}. Topological (boundary walk), not
 * geometric matching.
 */
function collectBoundaryTracedFrom(
    mesh: HalfEdgeMesh,
    face: Face,
    opLineage: EntityLineage,
): string[] {
    const union: string[] = [];
    const add = (ids?: readonly string[]) => {
        for (const id of ids ?? []) {
            if (!union.includes(id)) union.push(id);
        }
    };
    add(opLineage.tracedFrom);
    for (const he of mesh.getFaceEdges(face, 'outer')) {
        add(he.lineage?.tracedFrom);
        add(he.twin?.lineage?.tracedFrom);
    }
    return union;
}
