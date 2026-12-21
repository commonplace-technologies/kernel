/**
 * The entity lineage data model: an optional, static record of where an
 * entity came from. It holds the camera the entity was drawn through (or
 * `world`), the id of the operation that made it, and, for an entity
 * drawn along construction geometry, the ids of what it was drawn along.
 *
 * Model entities ({@link HalfEdge} / {@link Face} in `HalfEdgeMesh.ts`)
 * carry it as an optional `lineage?: EntityLineage`, serialized by
 * `HalfEdgeMeshIO` only when present, so meshes without it stay
 * byte-identical. The mesh's `toJSON`/`fromJSON` round-trip carries it, so
 * undo, redo, save and load keep it with no further machinery.
 *
 * Lineage is metadata only: nothing in the kernel reads it to infer,
 * constrain or replay anything.
 */

import type { Writable } from './math/Writable';

/**
 * The `authoringCamera` sentinel for entities authored directly in the
 * 3D world (no saved drawing-plane camera active).
 * @internal
 */
export const WORLD_AUTHORING_CAMERA = 'world';

/**
 * Provenance record on an authored entity.
 * @internal
 */
export interface EntityLineage {
    /**
     * The camera the entity was authored through — a saved `Camera` id
     * (a drawing plane), or
     * {@link WORLD_AUTHORING_CAMERA} for direct-3D authoring.
     */
    readonly authoringCamera: string;
    /**
     * Id of the authoring operation — one fresh UUID per committed tool
     * operation (one Line segment commit, one Arc commit, …), shared by
     * every entity that operation produced. Static metadata, not a
     * replayable command reference.
     */
    readonly operationId: string;
    /**
     * For traced entities: the ids of the
     * construction entities (scene 2D segment / arc ids) and/or
     * projected-entity SOURCE ids (the 3D model-entity id a
     * projected entity projects — not the derived `pe:` id) the entity
     * was traced from. Deduplicated; omitted when the entity was not
     * traced from anything.
     */
    readonly tracedFrom?: readonly string[];
}

/**
 * Parse a serialized lineage envelope into an {@link EntityLineage},
 * returning `undefined` for anything malformed (same defensive
 * forward-compat posture as the scene-graph parsers — one bad record
 * never poisons a load). Unknown extra keys are dropped; `tracedFrom`
 * keeps only its string members and is omitted when empty.
 * @internal
 */
export function parseEntityLineage(input: unknown): EntityLineage | undefined {
    if (!input || typeof input !== 'object' || Array.isArray(input)) return undefined;
    const r = input as Record<string, unknown>;
    if (typeof r.authoringCamera !== 'string' || r.authoringCamera.length === 0) return undefined;
    if (typeof r.operationId !== 'string' || r.operationId.length === 0) return undefined;
    const out: Writable<EntityLineage> = {
        authoringCamera: r.authoringCamera,
        operationId: r.operationId,
    };
    if (Array.isArray(r.tracedFrom)) {
        const ids = r.tracedFrom.filter(
            (v): v is string => typeof v === 'string' && v.length > 0,
        );
        if (ids.length > 0) out.tracedFrom = ids;
    }
    return out;
}

/**
 * Deep-clone an {@link EntityLineage} (fresh `tracedFrom` array), so a
 * derived entity's lineage never aliases its source's — the carry-forward
 * used by `extrudeFace` and the serializers.
 * @internal
 */
export function cloneEntityLineage(lineage: EntityLineage): EntityLineage {
    return {
        authoringCamera: lineage.authoringCamera,
        operationId: lineage.operationId,
        ...(lineage.tracedFrom && lineage.tracedFrom.length > 0
            ? { tracedFrom: [...lineage.tracedFrom] }
            : {}),
    };
}
