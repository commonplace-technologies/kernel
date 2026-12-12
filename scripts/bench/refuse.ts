/**
 * A case the kernel cannot build: thrown with the precise reason, as a
 * user would be told it. Graded `refused`, never `wrong`.
 * @internal
 */
export class Refused extends Error {
    constructor(reason: string) {
        super(reason);
        this.name = 'Refused';
    }
}

/** The value of a verb's result, or {@link Refused} with the verb's own reason. */
export function ok<T>(what: string, r: { ok: boolean; value?: T; error?: { code?: string; message?: string } }): T {
    if (!r.ok) throw new Refused(`${what}: ${r.error?.code ?? 'refused'}${r.error?.message ? ` (${r.error.message})` : ''}`);
    return r.value as T;
}
