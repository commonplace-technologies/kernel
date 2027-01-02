/**
 * A two-way diff of two saved forms of one model (design note: diff and
 * three-way merge, phase 1): what became of the faces and half-edges of
 * `before` in `after`, in the five kinds of an edit's `became`.
 *
 * Ids say which entity is which: a save keeps every id, so nothing is
 * matched by shape. What the ids alone cannot say is where a new id came
 * from, a piece cut from an old face or one built from nothing. The
 * chained `became` of the edits between the two (`BecameSince.ts`) says
 * that; without it a new id reads `made` and an id gone reads `removed`.
 * @internal
 */
import type { BodyBecame, FaceBecame, FaceBecameKind, HalfEdgeBecame, VerbBecame, VertexBecame } from './VerbBecame';

/** A saved record, keyed by id. */
type SavedRecord = { readonly id: string; readonly [key: string]: unknown };

/**
 * The part of a saved model the diff reads: `toJSON()`, or a document's `mesh`.
 * @internal
 */
export interface SavedMeshForm {
    readonly vertices: readonly unknown[];
    readonly halfEdges: readonly unknown[];
    readonly faces: readonly unknown[];
}

/**
 * What became of `before`'s faces, half-edges and bodies in `after`.
 * `origins`: `recorded` when the lines of new and gone ids came from the
 * chained `became` of the edits between; `ids` when only the ids were
 * compared (a new id reads `made`, a gone one `removed`, and bodies have
 * no lines).
 * @internal
 */
export interface ModelDiff {
    readonly became: VerbBecame;
    readonly origins: 'recorded' | 'ids';
}

/** The saved model inside `form`: a document's `mesh`, or the form itself. */
function meshForm(form: SavedMeshForm | { readonly mesh: SavedMeshForm }): SavedMeshForm {
    return 'mesh' in form ? form.mesh : form;
}

function byId(records: readonly unknown[]): Map<string, SavedRecord> {
    const out = new Map<string, SavedRecord>();
    for (const r of records) {
        if (r && typeof r === 'object' && typeof (r as SavedRecord).id === 'string') out.set((r as SavedRecord).id, r as SavedRecord);
    }
    return out;
}

function same(a: unknown, b: unknown): boolean {
    return JSON.stringify(a) === JSON.stringify(b);
}

/** Whether two versions of a record differ in a field other than `skip`. */
function differs(a: SavedRecord, b: SavedRecord, skip: readonly string[] = []): boolean {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if (!skip.includes(k) && !same(a[k], b[k])) return true;
    return false;
}

/**
 * The diff of `before` and `after`, two saved forms of one model.
 * `since`, the chained `became` of the edits from `before` to `after`
 * (`MeshHistory.becameSince`), gives the origin of each new id; without
 * it, origins are read from ids alone.
 * @internal
 */
export function diffSavedModels(
    before: SavedMeshForm | { readonly mesh: SavedMeshForm },
    after: SavedMeshForm | { readonly mesh: SavedMeshForm },
    since: VerbBecame | null = null,
): ModelDiff {
    const a = meshForm(before);
    const b = meshForm(after);
    const va = byId(a.vertices), vb = byId(b.vertices);
    const ha = byId(a.halfEdges), hb = byId(b.halfEdges);
    const fa = byId(a.faces), fb = byId(b.faces);

    const moved = new Set<string>();
    for (const [id, v] of vb) {
        const old = va.get(id);
        if (old && !same(old.position, v.position)) moved.add(id);
    }
    // A half-edge is reshaped when an end of it moved or its curve changed.
    const originOf = (h: SavedRecord, map: Map<string, SavedRecord>): unknown => (typeof h.twin === 'string' ? map.get(h.twin)?.vertex : undefined);
    const reshapedHalves = new Set<string>();
    for (const [id, h] of hb) {
        const old = ha.get(id);
        if (!old) continue;
        const ends = [h.vertex, originOf(h, hb)].filter((v): v is string => typeof v === 'string');
        if (differs(old, h, ['twin', 'next', 'prev', 'face', 'lineage'])
            || !same(old.vertex, h.vertex) || !same(originOf(old, ha), originOf(h, hb))
            || ends.some((v) => moved.has(v))) reshapedHalves.add(id);
    }
    // A face is reshaped when its record changed (its surface record alone
    // is not read: an edit may describe the same surface anew), or a
    // half-edge of it is new, gone or reshaped.
    const reshapedFaces = new Set<string>();
    for (const [id, f] of fb) {
        const old = fa.get(id);
        if (old && differs(old, f, ['surface', 'outerLoop', 'innerLoops'])) reshapedFaces.add(id);
    }
    const faceOfHalf = (h: SavedRecord | undefined): string | null => (typeof h?.face === 'string' ? h.face : null);
    for (const [id, h] of hb) {
        const face = faceOfHalf(h);
        if (face && (!ha.has(id) || reshapedHalves.has(id) || faceOfHalf(ha.get(id)) !== face)) reshapedFaces.add(face);
    }
    for (const [id, h] of ha) {
        const face = faceOfHalf(h);
        if (face && !hb.has(id)) reshapedFaces.add(face);
    }

    const faces = linesOf(fa, fb, reshapedFaces, since?.faces.map((l: FaceBecame) => ({ id: l.face, kind: l.kind, from: l.from, fromOther: l.fromOther })) ?? null)
        .map(({ id, kind, from, fromOther }): FaceBecame => (fromOther ? { face: id, kind, from, fromOther } : { face: id, kind, from }));
    const halfEdges = linesOf(ha, hb, reshapedHalves, since?.halfEdges.map((l: HalfEdgeBecame) => ({ id: l.halfEdge, kind: l.kind, from: l.from, fromOther: l.fromOther })) ?? null)
        .map(({ id, kind, from, fromOther }): HalfEdgeBecame => (fromOther ? { halfEdge: id, kind, from, fromOther } : { halfEdge: id, kind, from }));
    const vertices = linesOf(va, vb, moved, since?.vertices.map((l: VertexBecame) => ({ id: l.vertex, kind: l.kind, from: l.from, fromOther: l.fromOther })) ?? null)
        .map(({ id, kind, from, fromOther }): VertexBecame => (fromOther ? { vertex: id, kind, from, fromOther } : { vertex: id, kind, from }));
    const bodies: BodyBecame[] = since ? since.bodies.map((l) => ({ ...l })) : [];
    return { became: { faces, halfEdges, vertices, bodies }, origins: since ? 'recorded' : 'ids' };
}

interface Line {
    readonly id: string;
    readonly kind: FaceBecameKind;
    readonly from: readonly string[];
    readonly fromOther?: readonly string[];
}

/**
 * The lines of one kind of entity. The ids decide which entities are new,
 * gone and changed; `recorded`, when given, says where each new one came
 * from and what absorbed each gone one. A recorded line for an id the two
 * forms disagree with (one that is in neither, or a `removed` id still
 * there) is left out: the saved forms are what the diff describes.
 */
function linesOf(
    before: Map<string, SavedRecord>,
    after: Map<string, SavedRecord>,
    reshaped: ReadonlySet<string>,
    recorded: readonly Line[] | null,
): Line[] {
    const lines: Line[] = [];
    const hasLine = new Set<string>();
    const accounted = new Set<string>();
    for (const l of recorded ?? []) {
        const present = after.has(l.id);
        if (l.kind === 'removed' ? present || !before.has(l.id) : !present) continue;
        lines.push(l);
        hasLine.add(l.id);
        for (const f of l.from) accounted.add(f);
    }
    for (const id of reshaped) {
        if (before.has(id) && after.has(id) && !hasLine.has(id)) { lines.push({ id, kind: 'kept', from: [id] }); hasLine.add(id); }
    }
    for (const id of after.keys()) {
        if (!before.has(id) && !hasLine.has(id)) { lines.push({ id, kind: 'made', from: [] }); hasLine.add(id); }
    }
    for (const id of before.keys()) {
        if (!after.has(id) && !hasLine.has(id) && !accounted.has(id)) lines.push({ id, kind: 'removed', from: [] });
    }
    const order = (l: Line): number => (l.kind === 'kept' ? 0 : l.kind === 'removed' ? 2 : 1);
    return lines.sort((x, y) => order(x) - order(y));
}
