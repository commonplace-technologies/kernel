/**
 * A three-way merge of two saves of one model, record by record (phase 2
 * of the diff and three-way merge design: tier 1).
 *
 * Two copies of one saved version (`base`), each edited apart (`ours`,
 * `theirs`), are merged by id: every record either side left as it was
 * takes the other side's version, and a record both changed merges field
 * by field. That is a three-way merge of the saved records, the merge a
 * version-control system does line by line, done on records keyed by id.
 *
 * Records that merge cleanly can still make a wrong model: one person
 * lowers a box's top while another draws a line across it, and the line's
 * new corners stay at the old height, a ridge the validator accepts. So
 * the merge is kept only when three checks pass as well:
 *
 * - **Cut by both.** No face of `base` may be cut, joined or removed on
 *   both sides (read from each side's `became` since `base`). Such a face
 *   needs one side's edit run again on the other's result (tier 2), not
 *   its records. A face one side cut and the other only moved or reshaped
 *   is left to the next two checks.
 * - **On its carriers.** Every corner of a face on a plane carrier lies on
 *   that plane, and every corner of an edge on a line carrier on that
 *   line, within the carrier band (`carrierBand`).
 * - **Valid.** The merged records load as a mesh the validator accepts.
 *
 * Ids made on both sides that name different records (two sessions that
 * drew one tag) are renamed on `theirs`' side first, and the merge says so.
 * Nothing here changes `base`, `ours` or `theirs`.
 * @internal
 */
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { newEntityId, reserveEntityIds } from '../half-edge/EntityId';
import { carrierBand } from '../half-edge/CarrierSync';
import { hypot3 } from '../math/hypot';
import { validateMesh } from '../half-edge/MeshValidator';
import { parseBecame } from './BecameSince';
import { diffSavedModels, type SavedMeshForm } from './ModelDiff';
import type { VerbBecame } from './VerbBecame';

/** A saved model as `saveModel` writes it, or its bare `mesh`. */
type SavedModelForm = SavedMeshForm | {
    readonly mesh: SavedMeshForm;
    readonly version?: string;
    readonly since?: { readonly version?: unknown; readonly became?: unknown };
};

type SavedRecord = { readonly id: string } & Record<string, unknown>;
type Form = Record<string, unknown>;

/**
 * Why a merge did not keep its records.
 * - `changed-both`: one field of one record, changed to different values
 *   on the two sides.
 * - `changed-removed`: a record one side changed and the other removed.
 * - `edited-both`: a face of `base` both sides cut, joined or removed.
 * - `off-carrier`: a corner off the plane of its face's carrier, or off
 *   the line of its edge's.
 * - `invalid`: the merged records do not make a valid mesh.
 * @internal
 */
export type ModelMergeConflictKind = 'changed-both' | 'changed-removed' | 'edited-both' | 'off-carrier' | 'invalid';

/**
 * One conflict, with what each side holds, so the person merging can see
 * both versions and pick.
 * @internal
 */
export interface ModelMergeConflict {
    readonly kind: ModelMergeConflictKind;
    /** The record's collection (`vertices`, `faces`, …), or the key of a saved value. */
    readonly collection?: string;
    /** The record's id: for `edited-both` the face of `base`; for `off-carrier` the face. */
    readonly id?: string;
    /** For `changed-both`, the field. */
    readonly field?: string;
    readonly base?: unknown;
    readonly ours?: unknown;
    readonly theirs?: unknown;
    /** For `off-carrier`, how far the corner lies off its carrier, and the band it should lie within. */
    readonly distance?: number;
    readonly band?: number;
    /** For `invalid`, the reader's or the validator's own words. */
    readonly detail?: string;
}

/**
 * A merge, and its record: what became of `base`'s ids on each side, the
 * ids renamed on `theirs`' side, and every conflict. `mesh` is the merged
 * saved form when there is no conflict, else `null`.
 * @internal
 */
export interface ModelMerge {
    readonly mesh: SavedMeshForm | null;
    readonly conflicts: readonly ModelMergeConflict[];
    /** Ids made on both sides for different records: `theirs`' id → the id it has in the merge. */
    readonly renamed: ReadonlyMap<string, string>;
    /** What became of `base`'s ids in `ours`, and in `theirs`. */
    readonly ours: VerbBecame;
    readonly theirs: VerbBecame;
    /**
     * The conflicts gathered by where they are on `base`: each region is a
     * set of faces of `base` joined edge to edge, and the conflicts (their
     * places in {@link conflicts}) that lie on them, so the person merging
     * picks a side once for each region. A conflict with no place (the
     * validator's) is in no region.
     */
    readonly regions: readonly ModelMergeRegion[];
    /**
     * Every conflict a pick settled, and the side it took: the record of
     * what was chosen. The version not taken is the other side's value in
     * the conflict.
     */
    readonly picked: readonly (ModelMergeConflict & { readonly side: 'ours' | 'theirs' })[];
}

/**
 * The side the person merging picked for a region: every record of
 * `base` that touches one of `faces` (faces of `base`) takes `side`'s
 * version whole, so the other side's edits there are left out, not mixed in.
 * @internal
 */
export interface ModelMergePick {
    readonly faces: readonly string[];
    readonly side: 'ours' | 'theirs';
}

/**
 * Faces of `base` joined edge to edge, and the conflicts on them.
 * @internal
 */
export interface ModelMergeRegion {
    readonly faces: readonly string[];
    readonly conflicts: readonly number[];
}

/** Where an id lies on `base`: its faces, read through the sides' `became` for an id `base` does not hold. */
function placer(base: Form, sides: readonly VerbBecame[]): (id: string) => string[] {
    const faces = byId(base.faces), halfEdges = byId(base.halfEdges);
    const facesAtVertex = new Map<string, Set<string>>();
    for (const he of halfEdges.values()) {
        const v = he.vertex, f = he.face;
        if (typeof v !== 'string' || typeof f !== 'string') continue;
        let set = facesAtVertex.get(v);
        if (!set) facesAtVertex.set(v, set = new Set());
        set.add(f);
    }
    const sourcesOf = (id: string): string[] => {
        const out: string[] = [];
        for (const lines of sides) for (const l of [...lines.faces.map((x) => ({ id: x.face, from: x.from })), ...lines.halfEdges.map((x) => ({ id: x.halfEdge, from: x.from }))]) if (l.id === id) out.push(...l.from);
        return out;
    };
    const facesOf = (id: string, depth: number): string[] => {
        if (faces.has(id)) return [id];
        const he = halfEdges.get(id);
        if (he) {
            const twin = typeof he.twin === 'string' ? halfEdges.get(he.twin) : undefined;
            return [he.face, twin?.face].filter((f): f is string => typeof f === 'string');
        }
        const at = facesAtVertex.get(id);
        if (at) return [...at];
        return depth > 0 ? [] : sourcesOf(id).flatMap((src) => facesOf(src, 1)); // a new id: where it came from
    };
    return (id) => [...new Set(facesOf(id, 0))];
}

/** The faces of `base` each conflict lies on, gathered into regions joined edge to edge. */
function regionsOf(base: Form, conflicts: readonly ModelMergeConflict[], facesOf: (id: string) => string[]): ModelMergeRegion[] {
    const halfEdges = byId(base.halfEdges);
    const parent = new Map<string, string>();
    const find = (f: string): string => {
        let r = f;
        while (parent.get(r) !== r) r = parent.get(r)!;
        parent.set(f, r);
        return r;
    };
    const onFaces: string[][] = conflicts.map((c) => (c.id ? facesOf(c.id) : []));
    for (const fs of onFaces) for (const f of fs) if (!parent.has(f)) parent.set(f, f);
    const join = (a: string, b: string) => { const ra = find(a), rb = find(b); if (ra !== rb) parent.set(ra, rb); };
    for (const fs of onFaces) for (let i = 1; i < fs.length; i++) join(fs[0], fs[i]);
    for (const he of halfEdges.values()) {
        const twin = typeof he.twin === 'string' ? halfEdges.get(he.twin) : undefined;
        const a = he.face, b = twin?.face;
        if (typeof a === 'string' && typeof b === 'string' && parent.has(a) && parent.has(b)) join(a, b);
    }
    const regions = new Map<string, { faces: Set<string>; conflicts: number[] }>();
    onFaces.forEach((fs, i) => {
        if (fs.length === 0) return;
        const root = find(fs[0]);
        let r = regions.get(root);
        if (!r) regions.set(root, r = { faces: new Set(), conflicts: [] });
        for (const f of fs) r.faces.add(f);
        r.conflicts.push(i);
    });
    for (const f of parent.keys()) regions.get(find(f))?.faces.add(f);
    return [...regions.values()].map((r) => ({ faces: [...r.faces].sort(), conflicts: r.conflicts }));
}

function meshOfForm(form: SavedModelForm): Form {
    return ('mesh' in form ? form.mesh : form) as unknown as Form;
}

/** JSON equality, insensitive to key order. */
function same(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) {
        const bb = b as unknown[];
        return a.length === bb.length && a.every((x, i) => same(x, bb[i]));
    }
    const ka = Object.keys(a).filter((k) => (a as Form)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => (b as Form)[k] !== undefined);
    return ka.length === kb.length && ka.every((k) => same((a as Form)[k], (b as Form)[k]));
}

function isRecordArray(x: unknown): x is SavedRecord[] {
    return Array.isArray(x) && x.length > 0 && x.every((r) => r !== null && typeof r === 'object' && typeof (r as SavedRecord).id === 'string');
}

function byId(x: unknown): Map<string, SavedRecord> {
    const out = new Map<string, SavedRecord>();
    if (Array.isArray(x)) for (const r of x) if (r && typeof r === 'object' && typeof (r as SavedRecord).id === 'string') out.set((r as SavedRecord).id, r as SavedRecord);
    return out;
}

/** Every record id in a saved form, in every collection. */
function idsOf(form: Form): Set<string> {
    const out = new Set<string>();
    for (const v of Object.values(form)) if (Array.isArray(v)) for (const r of v) if (r && typeof r === 'object' && typeof (r as SavedRecord).id === 'string') out.add((r as SavedRecord).id);
    return out;
}

/** `form` with every string equal to a key of `names` replaced by its value. */
function renameAll(x: unknown, names: ReadonlyMap<string, string>): unknown {
    if (typeof x === 'string') return names.get(x) ?? x;
    if (Array.isArray(x)) return x.map((y) => renameAll(y, names));
    if (x && typeof x === 'object') {
        const out: Form = {};
        for (const [k, v] of Object.entries(x)) out[k] = renameAll(v, names);
        return out;
    }
    return x;
}

/** Ids both sides made that name different records, renamed on `theirs`' side. */
function renameCollisions(base: Form, ours: Form, theirs: Form): { theirs: Form; renamed: Map<string, string> } {
    const baseIds = idsOf(base), ourIds = idsOf(ours), theirIds = idsOf(theirs);
    reserveEntityIds(baseIds);
    reserveEntityIds(ourIds);
    reserveEntityIds(theirIds);
    const recordsOf = (form: Form, id: string): unknown[] => Object.keys(form).sort().map((k) => byId(form[k]).get(id) ?? null);
    const renamed = new Map<string, string>();
    for (const id of theirIds) {
        if (baseIds.has(id) || !ourIds.has(id)) continue;
        if (same(recordsOf(ours, id), recordsOf(theirs, id))) continue;
        let fresh = newEntityId();
        while (baseIds.has(fresh) || ourIds.has(fresh) || theirIds.has(fresh)) fresh = newEntityId();
        renamed.set(id, fresh);
    }
    return { theirs: renamed.size > 0 ? (renameAll(theirs, renamed) as Form) : theirs, renamed };
}

/**
 * Where a merge's conflicts go: `settle` returns the side a pick chose
 * for a conflict (and records it as picked), or `null` after recording it
 * as a conflict.
 */
interface Outcome {
    settle(conflict: ModelMergeConflict): 'ours' | 'theirs' | null;
    /** The side picked for the region a record of `base` touches, if any. */
    pickFor(id: string): 'ours' | 'theirs' | undefined;
}

/** The three-way merge of one record collection, by id and field. */
function mergeRecords(key: string, base: unknown, ours: unknown, theirs: unknown, out$: Outcome): SavedRecord[] {
    const b = byId(base), o = byId(ours), t = byId(theirs);
    const out: SavedRecord[] = [];
    // Ours' order, then theirs' new records in theirs' order.
    for (const [id, or] of o) {
        const br = b.get(id), tr = t.get(id);
        if (!br) { out.push(or); continue; } // made on our side (a collision was renamed)
        const pick = out$.pickFor(id);
        if (pick) { // the picked side's version, whole, wherever the other side changed it
            const kept = pick === 'ours' ? or : tr;
            if (!same(or, br) && tr && !same(tr, br) && !same(or, tr)) out$.settle({ kind: 'changed-both', collection: key, id, base: br, ours: or, theirs: tr });
            else if (!tr && !same(or, br)) out$.settle({ kind: 'changed-removed', collection: key, id, base: br, ours: or, theirs: null });
            if (kept) out.push(kept);
            continue;
        }
        if (!tr) {
            if (same(or, br)) continue; // removed on theirs
            if (out$.settle({ kind: 'changed-removed', collection: key, id, base: br, ours: or, theirs: null }) !== 'theirs') out.push(or);
            continue;
        }
        if (same(tr, br) || same(tr, or)) { out.push(or); continue; }
        if (same(or, br)) { out.push(tr); continue; }
        const merged: Record<string, unknown> = { ...or };
        for (const f of new Set([...Object.keys(or), ...Object.keys(tr), ...Object.keys(br)])) {
            const bf = br[f], of = or[f], tf = tr[f];
            if (same(of, tf) || same(tf, bf)) continue;
            if (same(of, bf)) { if (tf === undefined) delete merged[f]; else merged[f] = tf; continue; }
            if (out$.settle({ kind: 'changed-both', collection: key, id, field: f, base: bf, ours: of, theirs: tf }) === 'theirs') {
                if (tf === undefined) delete merged[f]; else merged[f] = tf;
            }
        }
        out.push(merged as SavedRecord);
    }
    for (const [id, tr] of t) {
        if (o.has(id)) continue;
        const br = b.get(id);
        if (!br) { out.push(tr); continue; } // made on their side
        const pick = out$.pickFor(id);
        if (pick) {
            if (!same(tr, br)) out$.settle({ kind: 'changed-removed', collection: key, id, base: br, ours: null, theirs: tr });
            if (pick === 'theirs') out.push(tr);
            continue;
        }
        if (!same(tr, br) && out$.settle({ kind: 'changed-removed', collection: key, id, base: br, ours: null, theirs: tr }) === 'theirs') out.push(tr);
        // else: removed on ours, untouched on theirs
    }
    return out;
}

/** The record-by-record merge of three saved forms. */
function mergeForms(base: Form, ours: Form, theirs: Form, out$: Outcome): Form {
    const out: Form = {};
    for (const key of new Set([...Object.keys(ours), ...Object.keys(theirs), ...Object.keys(base)])) {
        const b = base[key], o = ours[key], t = theirs[key];
        if (isRecordArray(b) || isRecordArray(o) || isRecordArray(t)) {
            out[key] = mergeRecords(key, b, o, t, out$);
            continue;
        }
        if (same(o, t) || same(t, b)) { if (o !== undefined) out[key] = o; continue; }
        if (same(o, b)) { if (t !== undefined) out[key] = t; continue; }
        const side = out$.settle({ kind: 'changed-both', collection: key, base: b, ours: o, theirs: t });
        const v = side === 'theirs' ? t : o;
        if (v !== undefined) out[key] = v;
    }
    return out;
}

/** What became of `base`'s ids in `side`: its recorded `since` when it reads from `base`, else ids alone. */
function linesFrom(base: SavedModelForm, side: SavedModelForm): VerbBecame {
    const baseVersion = 'mesh' in base ? base.version : undefined;
    const since = 'mesh' in side ? side.since : undefined;
    const recorded = since && typeof baseVersion === 'string' && since.version === baseVersion ? parseBecame(since.became) : null;
    return diffSavedModels(meshOfForm(base) as unknown as SavedMeshForm, meshOfForm(side) as unknown as SavedMeshForm, recorded).became;
}

/**
 * The faces of `base` a side cut, joined or removed: every id of `base`
 * named by a face line other than a face kept under its own id.
 */
function facesCut(lines: VerbBecame, baseFaces: ReadonlySet<string>): Set<string> {
    const cut = new Set<string>();
    for (const l of lines.faces) {
        if (l.kind === 'kept' && l.from.length === 1 && l.from[0] === l.face) continue;
        for (const id of [l.face, ...l.from]) if (baseFaces.has(id)) cut.add(id);
    }
    return cut;
}

/**
 * Corners that lie off their carriers: a corner of a face on a plane
 * carrier off that plane, or an end of an edge on a line carrier off that
 * line, by more than the carrier band.
 */
function offCarrier(mesh: HalfEdgeMesh): ModelMergeConflict[] {
    const table = mesh.records.carriers;
    if (!table || table.empty) return [];
    const band = carrierBand(mesh);
    const out: ModelMergeConflict[] = [];
    for (const [faceId, face] of mesh.faces) {
        const carrierId = table.ofFace.get(faceId);
        const plane = carrierId ? table.plane(carrierId) : undefined;
        if (!plane || plane.ghost) continue;
        const [nx, ny, nz] = plane.normal;
        let worst = 0;
        for (const v of mesh.getFaceVertices(face)) {
            const d = Math.abs(nx * v.position.x + ny * v.position.y + nz * v.position.z - plane.offset);
            if (d > worst) worst = d;
        }
        if (worst > band) out.push({ kind: 'off-carrier', collection: 'faces', id: faceId, distance: worst, band });
    }
    for (const [heId, he] of mesh.halfEdges) {
        const carrierId = table.ofHalfEdge.get(heId);
        const line = carrierId ? table.line(carrierId) : undefined;
        if (!line || line.ghost) continue;
        const [px, py, pz] = line.point, [dx, dy, dz] = line.direction;
        const dd = dx * dx + dy * dy + dz * dz;
        if (!(dd > 0)) continue;
        const p = he.vertex.position;
        const wx = p.x - px, wy = p.y - py, wz = p.z - pz;
        const t = (wx * dx + wy * dy + wz * dz) / dd;
        const d = hypot3(wx - t * dx, wy - t * dy, wz - t * dz);
        if (d > band) out.push({ kind: 'off-carrier', collection: 'halfEdges', id: heId, distance: d, band });
    }
    return out;
}

/**
 * The checks a merged mesh must pass besides its records': every corner
 * on its carriers, and the validator's rules.
 * @internal
 */
export function checkMergedMesh(mesh: HalfEdgeMesh): ModelMergeConflict[] {
    const out = offCarrier(mesh);
    for (const error of validateMesh(mesh)) out.push({ kind: 'invalid', detail: error });
    return out;
}

/**
 * Merge `ours` and `theirs`, two saves edited apart from `base`, record by
 * record, and check the result (see the module comment). Each may be a
 * saved document or its bare `mesh`; with documents whose `since` names
 * `base`'s version, the edited-by-both check reads what each edit cut and
 * joined, else it reads ids alone.
 * @internal
 */
export function mergeSavedModels(base: SavedModelForm, ours: SavedModelForm, theirs: SavedModelForm, picks: readonly ModelMergePick[] = []): ModelMerge {
    const b = meshOfForm(base), o = meshOfForm(ours);
    const { theirs: t, renamed } = renameCollisions(b, o, meshOfForm(theirs));
    const ourLines = linesFrom(base, ours);
    const theirSide: SavedModelForm = 'mesh' in theirs ? { ...theirs, mesh: t as unknown as SavedMeshForm, since: renamed.size > 0 && theirs.since ? { version: theirs.since.version, became: renameAll(theirs.since.became, renamed) } : theirs.since } : t as unknown as SavedMeshForm;
    const theirLines = linesFrom(base, theirSide);
    const conflicts: ModelMergeConflict[] = [];
    const picked: (ModelMergeConflict & { side: 'ours' | 'theirs' })[] = [];
    const facesOf = placer(b, [ourLines, theirLines]);
    const pickSets = picks.map((p) => ({ faces: new Set(p.faces), side: p.side }));
    // A record touching a picked region takes the pick (the first that holds one of its faces).
    const pickOf = (id: string): 'ours' | 'theirs' | undefined => {
        if (pickSets.length === 0) return undefined;
        const on = facesOf(id);
        return pickSets.find((p) => on.some((f) => p.faces.has(f)))?.side;
    };
    const outcome: Outcome = {
        settle(c) {
            const pick = c.id ? pickOf(c.id) : undefined;
            if (pick) { picked.push({ ...c, side: pick }); return pick; }
            conflicts.push(c);
            return null;
        },
        pickFor: (id) => pickOf(id),
    };

    const baseFaces = new Set(byId(b.faces).keys());
    const ourCuts = facesCut(ourLines, baseFaces), theirCuts = facesCut(theirLines, baseFaces);
    for (const id of baseFaces) {
        if (ourCuts.has(id) && theirCuts.has(id)) {
            outcome.settle({
                kind: 'edited-both', collection: 'faces', id,
                ours: ourLines.faces.filter((l) => l.face === id || l.from.includes(id)),
                theirs: theirLines.faces.filter((l) => l.face === id || l.from.includes(id)),
            });
        }
    }

    const merged = mergeForms(b, o, t, outcome);
    if (conflicts.length === 0) {
        const mesh = new HalfEdgeMesh();
        try {
            mesh.fromJSON(merged);
        } catch (e) {
            conflicts.push({ kind: 'invalid', detail: e instanceof Error ? e.message : String(e) });
        }
        if (conflicts.length === 0) conflicts.push(...checkMergedMesh(mesh));
    }
    return {
        mesh: conflicts.length === 0 ? (merged as unknown as SavedMeshForm) : null,
        conflicts, renamed, ours: ourLines, theirs: theirLines,
        regions: regionsOf(b, conflicts, facesOf),
        picked,
    };
}
