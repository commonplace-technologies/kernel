/**
 * A cap on what one piece of work may build: points, triangles, curve
 * segments, entities. A time limit cannot bound memory (memory can run
 * out before the clock does, and a browser cannot limit a page's memory),
 * so the loops that allocate in proportion to a number read from a model
 * or a file spend from a budget, and the work ends with
 * {@link WorkTooLarge} once it is spent.
 *
 * A budget is opened around a piece of work whose size the caller
 * cannot know ahead (one face drawn, one file read); outside one,
 * spending is free and nothing stops. Budgets nest: an inner one spends
 * from the outer too.
 * @internal
 */

/**
 * What a spend throws past the budget. Not a kernel failure: the caller
 * that opened the budget reports it (a face left undrawn, a read
 * refused).
 * @internal
 */
export class WorkTooLarge extends Error {
    /** The budget that was spent, in its own units. */
    readonly limit: number;
    constructor(limit: number) {
        // Internal text only: the caller writes the refusal's sentence from the catalog.
        super(/* internal */ `work past a budget of ${limit}`);
        this.name = 'WorkTooLarge';
        this.limit = limit;
    }
}

interface Budget {
    readonly outer: Budget | null;
    readonly limit: number;
    left: number;
}

let budget: Budget | null = null;

/**
 * Run `fn` with a budget of `limit` units; the budget in force before
 * comes back after, charged with what `fn` spent.
 * @internal
 */
export function withWorkBudget<T>(limit: number, fn: () => T): T {
    const outer = budget;
    budget = { outer, limit, left: limit };
    try {
        return fn();
    } finally {
        budget = outer;
    }
}

/**
 * Spend `units` from every budget in force; throws {@link WorkTooLarge}
 * when one is spent. With none in force it reads one variable.
 * @internal
 */
export function spendWork(units: number): void {
    for (let b = budget; b !== null; b = b.outer) {
        b.left -= units;
        if (!(b.left >= 0)) throw new WorkTooLarge(b.limit);
    }
}

/**
 * Whether `units` more fit every budget in force, without spending them:
 * for a loop that would rather build less than stop.
 * @internal
 */
export function workFits(units: number): boolean {
    for (let b = budget; b !== null; b = b.outer) if (!(b.left >= units)) return false;
    return true;
}
