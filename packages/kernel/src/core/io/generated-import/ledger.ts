/**
 * The import ledger: what an import did to the person's model, in their
 * terms.
 *
 * There is no universal representation of geometry. Every import
 * translates, and a translation keeps some things, changes some, loses
 * some, assumes some and adds some. Being honest about that matters as
 * much as getting the match right (2026-10-15). So every stage
 * of the pipeline writes entries here instead of only logging: the
 * adapter (what the source format means that the kernel cannot hold), the
 * oracle (what could and could not be checked), the builder (what it
 * converted, merged, flipped or refused), and later the person's profile
 * (what it assumed from their habits).
 *
 * Each entry says how reversible it is:
 * - `exact`: undoable in the document itself (a unit conversion, a placement);
 * - `from-source`: gone from the document, but a re-import of the same
 *   source with another choice brings it back; lineage keeps the source's
 *   hash so it can be found;
 * - `none`: the source never carried it, or the translation is one way.
 *
 * Entries that a person could decide differently carry a `choice`: the
 * hook a preview UI shows before the import is committed, and the record
 * a replay needs afterwards.
 *
 * This extends ADR-102 D3 (read / inferred / left out / measured) with
 * the two questions D3 leaves implicit: what changed, and can it be undone.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LedgerEffect = 'kept' | 'changed' | 'lost' | 'assumed' | 'gained';
/**
 * Whether a ledger entry's change can be undone: `exact` (losslessly),
 * `from-source` (by reading the source again), or `none`.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type Reversibility = 'exact' | 'from-source' | 'none';
/**
 * The stage that wrote a ledger entry: a stage of an import, or `write`
 * for a file writer's entries.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export type LedgerStage = 'gate' | 'adapter' | 'oracle' | 'build' | 'profile' | 'write';

/**
 * A decision a person could make differently, recorded on a ledger entry:
 * the options, and the one taken.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface LedgerChoice {
    /** Stable id, so a replay can apply the same decision. */
    readonly id: string;
    /** The options the person could choose from. */
    readonly options: readonly string[];
    /** The option taken. */
    readonly chosen: string;
}

/**
 * One line of an import's ledger: what an import stage kept, changed,
 * lost, assumed or gained, and whether it can be undone.
 *
 * @since 2026-Q4
 * @stability experimental
 * @experimental — stable-by target: 2027-Q2
 */
export interface LedgerEntry {
    /** The stage of the import that wrote the entry. */
    readonly stage: LedgerStage;
    /** What the stage did: kept, changed, lost, assumed or gained. */
    readonly effect: LedgerEffect;
    /** What it is about, in the person's nouns: "faces", "materials", "units". */
    readonly subject: string;
    /** How many of `subject` the entry is about, when it counts them. */
    readonly count?: number;
    /** One plain sentence. Shown to the person as written. */
    readonly detail: string;
    /** Whether the change can be undone, and how. */
    readonly reversible: Reversibility;
    /** The decision taken, when a person could have chosen differently. */
    readonly choice?: LedgerChoice;
}

/**
 * What an adapter may write: everything but the stage, which the pipeline sets.
 * @internal
 */
export type AdapterLedgerEntry = Omit<LedgerEntry, 'stage'>;

const ORDER: LedgerEffect[] = ['lost', 'changed', 'assumed', 'gained', 'kept'];
const HEADINGS: Record<LedgerEffect, string> = {
    lost: /* internal */ 'Not carried over',
    changed: /* internal */ 'Changed on the way in',
    assumed: /* internal */ 'Assumed (check these)',
    gained: 'Gained',
    kept: /* internal */ 'Kept as it was',
};
const REVERSIBLE: Record<Reversibility, string> = {
    exact: /* internal */ 'undoable here',
    'from-source': /* internal */ 'recoverable by re-importing the source',
    none: /* internal */ 'one way',
};

/**
 * The ledger as plain text, grouped by effect, losses first, each line
 * with its reversibility: the full record, for a log or a test. The
 * import dialog shows {@link summarizeLedger} instead.
 * @internal
 */
export function describeLedger(entries: LedgerEntry[]): string {
    const out: string[] = [];
    for (const effect of ORDER) {
        const group = entries.filter((e) => e.effect === effect);
        if (!group.length) continue;
        out.push(`${HEADINGS[effect]}:`);
        for (const e of group) {
            const n = e.count !== undefined ? `${e.count} ` : '';
            const pick = e.choice ? ` [choice: ${e.choice.chosen} of ${e.choice.options.join(' / ')}]` : '';
            // Reversibility answers "can I get it back?": it means nothing for what was kept or gained.
            const rev = effect === 'kept' || effect === 'gained' ? '' : ` (${REVERSIBLE[e.reversible]})`;
            out.push(`  - ${n}${e.subject}: ${e.detail}${rev}${pick}`);
        }
    }
    return out.join('\n');
}

/** At most this many losses are named in the dialog's one line; the rest are counted. */
const NAMED_LOSSES = 4;

/** @internal */
export interface LedgerSummary {
    /**
     * One line naming what did not come in, or null when nothing was
     * lost: "Not carried over: arcs and circles, 155 hidden edge flags and 3 more."
     */
    lost: string | null;
    /** One line counting the changes and assumptions, or null when there are none. */
    rest: string | null;
    /** Every entry, losses first, under its heading: "subject: detail", no reversibility. */
    groups: { heading: string; lines: string[] }[];
    /** Whether something lost or changed comes back from the source file. */
    fromSource: boolean;
}

/** "155 hidden edge flags", without the subject's own aside. */
function named(e: LedgerEntry): string {
    const subject = e.subject.replace(/\s*\([^)]*\)\s*$/, '');
    return e.count !== undefined ? `${e.count} ${subject}` : subject;
}

function plural(n: number, one: string, many: string): string {
    return `${n} ${n === 1 ? one : many}`;
}

/**
 * The ledger as the import dialog shows it (2026-11-07: the full
 * ledger was a wall of text). Following the import reports of other
 * modelers, a short summary comes first and the notes sit behind a
 * disclosure: one line naming what was not carried over, one counting
 * what changed or was assumed, and the full notes grouped as
 * {@link describeLedger} groups them but without the reversibility on
 * every line, which the dialog says once. Units are left out of the
 * counts: the dialog shows them as a control of their own.
 * @internal
 */
export function summarizeLedger(entries: LedgerEntry[]): LedgerSummary {
    const of = (effect: LedgerEffect) => entries.filter((e) => e.effect === effect);
    const lost = of('lost');
    const names = lost.slice(0, NAMED_LOSSES).map(named);
    const more = lost.length - names.length;
    const changed = of('changed').filter((e) => e.subject !== 'units').length;
    const assumed = of('assumed').filter((e) => e.subject !== 'units').length;
    const rest = [
        changed ? plural(changed, /* internal */ 'change on the way in', /* internal */ 'changes on the way in') : '',
        assumed ? plural(assumed, /* internal */ 'assumption to check', /* internal */ 'assumptions to check') : '',
    ].filter(Boolean);
    return {
        lost: lost.length
            ? `Not carried over: ${names.join(', ')}${more ? ` and ${more} more` : ''}.`
            : null,
        rest: rest.length ? `${lost.length ? 'Also ' : ''}${rest.join(' and ')}.` : null,
        groups: ORDER.map((effect) => ({
            heading: HEADINGS[effect],
            lines: of(effect).map((e) => `${e.count !== undefined ? `${e.count} ` : ''}${e.subject}: ${e.detail}`),
        })).filter((g) => g.lines.length > 0),
        fromSource: entries.some((e) => (e.effect === 'lost' || e.effect === 'changed') && e.reversible === 'from-source'),
    };
}
