/**
 * A B-rep shell built without the faces the model checker names.
 *
 * One face of a shell that the kernel's checks refuse (a trimmed face whose
 * outline crosses itself at a sliver, ABC 0007 00072779: 2 of 126) sent the
 * whole shell to its facets. {@link withoutNamedFaces} builds the shell again
 * without the faces the errors name, open where they were, so only those
 * come in as facets and the rest stay exact.
 * @internal
 */
import type { BrepShellSpec } from '../../half-edge/BrepShellBuilder';
import { attemptShell, withoutFaces } from './emptyFacePairs';

/** Up to this share of a shell's faces may be left to facets to keep the rest exact; past it the whole shell is. */
const MAX_NAMED_SHARE = 0.5;
/** Builds of a shell, each leaving out the faces the last one's errors name. */
const MAX_NAMED_BUILDS = 4;

/** The faces (by their index in `ids`) that `errors` are about, each error naming one; `null` when one names none. */
function namedFaces(ids: readonly string[], errors: readonly string[]): number[] | null {
    const index = new Map(ids.map((id, i) => [id, i]));
    const out = errors.map((e) => index.get(/^Face (\S+?):/.exec(e)?.[1] ?? ''));
    return out.every((i): i is number => i !== undefined) ? out : null;
}

/**
 * `spec` without the faces its build's `errors` name (the built faces' ids
 * as `ids[i]`), and without those the builds after it name, once what is
 * left passes; `left` are the faces taken out, by their index in `spec`.
 * `null` when an error names no face, or more than half the faces go.
 * @internal
 */
export function withoutNamedFaces(spec: BrepShellSpec, ids: readonly string[], errors: readonly string[]): { spec: BrepShellSpec; left: Set<number> } | null {
    const left = new Set<number>();
    // The faces of the last build, by their index in `spec`.
    let at = spec.faces.map((_, i) => i);
    for (let n = 0; n < MAX_NAMED_BUILDS; n++) {
        const named = namedFaces(ids, errors);
        if (!named) return null;
        for (const i of named) left.add(at[i]);
        if (left.size > MAX_NAMED_SHARE * spec.faces.length) return null;
        const rest = withoutFaces(spec, left), a = attemptShell(rest);
        if (typeof a === 'string') return null;
        if (!a.errors.length) return { spec: rest, left };
        at = spec.faces.map((_, i) => i).filter((i) => !left.has(i));
        ids = a.r.faces.map((f) => f.id);
        errors = a.errors;
    }
    return null;
}
