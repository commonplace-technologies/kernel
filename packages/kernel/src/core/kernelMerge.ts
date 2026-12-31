// The public three-way merge: one model from two copies of a save edited
// apart, the colleague's edits run again first, else record by record
// with conflicts gathered by region for the person merging to pick.
import { historyOf } from './commands/ModelHistory';
import { entityIdTag } from './half-edge/EntityId';
import { MODEL_DOCUMENT_FORMAT, type MergeConflict, type MergePicked, type ModelDocument, type MeshEdit, type MeshMerged } from './half-edge/MeshDocument';
import type { Model } from './Model';
import { meshOf } from './half-edge/ModelTable';
import { loadModel } from './modelApi';
import { diffSavedModels, type SavedMeshForm } from './verbs/ModelDiff';
import { mergeSavedModels, type ModelMergeConflict } from './verbs/ModelMerge';
import { rerunSavedModels } from './verbs/ModelRerun';

/**
 * Faces of the base joined edge to edge, and the conflicts on them (their
 * places in the result's `conflicts`): the person merging picks a
 * side once for each region.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MergeRegion {
    /** The faces of the base in the region. */
    readonly faces: readonly string[];
    /** The conflicts on them, as places in the result's `conflicts`. */
    readonly conflicts: readonly number[];
}

/**
 * The side picked for a region: the region's edits are taken whole from
 * that side, never mixed with the other's.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MergePick {
    /** A region from an earlier merge of the same three copies. */
    readonly region: MergeRegion;
    /** The side to take there. */
    readonly side: 'mine' | 'yours';
}

/**
 * How {@link reconcile} merges.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface MergeOptions {
    /** The side picked for each region of conflicts. */
    readonly picks?: readonly MergePick[];
    /**
     * First try running the colleague's edits again on the owner's copy
     * (when `yours` saved them). Default `true`; picks are for the merge
     * record by record, so with picks the edits are not run again.
     */
    readonly rerun?: boolean;
}

/**
 * What {@link reconcile} made: `{ ok: true, model }` when nothing is left to
 * pick, else `{ ok: false }` with the conflicts and their regions.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type MergeResult = ({
    /** The copies merged. */
    readonly ok: true;
    /** The merged model, to show before it is kept; its saves carry `merged`. */
    readonly model: Model;
} | {
    /** Conflicts are left to pick. */
    readonly ok: false;
}) & {
    /** Every place the copies disagree that no pick settled. */
    readonly conflicts: readonly MergeConflict[];
    /** The conflicts gathered by where they are on the base. */
    readonly regions: readonly MergeRegion[];
    /** Every conflict a pick settled, with the side it took. */
    readonly picked: readonly MergePicked[];
    /** The colleague's edits run again on the owner's copy, oldest first. */
    readonly ran: readonly MeshEdit[];
    /** Ids both sides drew for different things: the colleague's id, and the id it has in the merge. */
    readonly renamed: Readonly<Record<string, string>>;
};

function publicConflict(c: ModelMergeConflict): MergeConflict {
    const out: { -readonly [K in keyof MergeConflict]: MergeConflict[K] } = { kind: c.kind };
    if (c.id !== undefined) out.id = c.id;
    if (c.field !== undefined) out.field = c.field;
    if ('base' in c) out.base = c.base;
    if ('mine' in c) out.mine = c.mine;
    if ('yours' in c) out.yours = c.yours;
    return out;
}

/** The merged mesh as a model whose saves read from `mine` and say how the merge made it. */
function modelOf(mesh: SavedMeshForm, mine: ModelDocument, merged: MeshMerged): Model | null {
    const loaded = loadModel({ format: MODEL_DOCUMENT_FORMAT, formatVersion: mine.formatVersion, ...(mine.tolerances ? { tolerances: mine.tolerances } : {}), mesh });
    if (!loaded.ok) return null;
    const own = meshOf(loaded.model);
    const history = historyOf(own);
    const became = diffSavedModels(mine.mesh as SavedMeshForm, mesh).became;
    history.continueSince(own, merged.mine, became, merged.ran);
    history.setMergedAtBase(own, merged);
    return loaded.model;
}

/**
 * One model from two copies of `base` edited apart: `mine`, the owner's,
 * and `yours`, a colleague's. When `yours` saved its edits, they are run
 * again on `mine` first; else the copies merge record by record, and every
 * place they disagree is a conflict. Conflicts are gathered into regions;
 * merge again with `picks` to take one side in each. No conflict is
 * settled by itself, and every pick is kept in the merged model's saves,
 * with the version not taken.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export async function reconcile(base: ModelDocument, mine: ModelDocument, yours: ModelDocument, options: MergeOptions = {}): Promise<MergeResult> {
    const picks = options.picks ?? [];
    const record = (picked: readonly MergePicked[], ran: readonly MeshEdit[]): MeshMerged => ({
        base: base.version ?? '', mine: mine.version ?? '', yours: yours.version ?? '',
        by: entityIdTag(), at: new Date().toISOString(), picked, ran,
    });
    if (options.rerun !== false && picks.length === 0) {
        const rerun = await rerunSavedModels(base, mine, yours);
        if (rerun.mesh) {
            const model = modelOf(rerun.mesh, mine, record([], rerun.ran));
            if (model) return { ok: true, model, conflicts: [], regions: [], picked: [], ran: rerun.ran, renamed: {} };
        }
    }
    const m = mergeSavedModels(base, mine, yours, picks.map((p) => ({ faces: p.region.faces, side: p.side })));
    const picked: MergePicked[] = m.picked.map((c) => ({ ...publicConflict(c), side: c.side }));
    const out = {
        conflicts: m.conflicts.map(publicConflict),
        regions: m.regions.map((r) => ({ faces: r.faces, conflicts: r.conflicts })),
        picked, ran: [] as MeshEdit[], renamed: Object.fromEntries(m.renamed),
    };
    const model = m.mesh ? modelOf(m.mesh, mine, record(picked, [])) : null;
    return model ? { ok: true, model, ...out } : { ok: false, ...out };
}
