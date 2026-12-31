/**
 * Loops of an assembled shell (`brepShell.assembleShell`): whether one closes, and a trimmed face's own seams
 * taken out. Split out of `brepShell.ts`.
 * @internal
 */
import type { ImportShell } from '../ImportIR';
import type { ShellFaceInput, ShellTrim } from './brepShell';
import type { TrimChain } from './rhino3dmTrims';
import { pushAll } from '../../../lists';

/**
 * Whether each use of a loop ends where the next starts (the shell builder refuses a loop that does not, the whole shell with it).
 * @internal
 */
export function loopCloses(shell: Pick<ImportShell, 'edges'>, loop: readonly number[]): boolean {
    const ends = (x: number) => { const e = shell.edges[x >= 0 ? x : -x - 1]; return x >= 0 ? [e.from, e.to] : [e.to, e.from]; };
    return loop.every((x, k) => ends(x)[1] === ends(loop[(k + 1) % loop.length])[0]);
}

/**
 * A trimmed face with the seam edges it runs both ways in one loop, on no
 * other face, taken out: each such loop parted in two along its seam, the
 * trims' chains with it; `null` when it has none, or a part would be empty.
 * @internal
 */
export function withoutOwnSeams(f: ShellFaceInput, edgeUses: Map<number, number>): { face: ShellFaceInput; seams: number[] } | null {
    const seams: number[] = [];
    type Loop = { outer: boolean; trims: ShellTrim[]; chains: TrimChain[] };
    const part = (l: Loop): Loop[] | null => {
        const t = l.trims;
        for (let i = 0; i < t.length; i++) {
            if (t[i].edge < 0 || edgeUses.get(t[i].edge) !== 2) continue;
            const j = t.findIndex((x, k) => k > i && x.edge === t[i].edge && x.rev !== t[i].rev);
            if (j < 0) continue;
            seams.push(t[i].edge);
            const a = { trims: t.slice(i + 1, j), chains: l.chains.slice(i + 1, j) };
            const b = { trims: [...t.slice(j + 1), ...t.slice(0, i)], chains: [...l.chains.slice(j + 1), ...l.chains.slice(0, i)] };
            if (!a.trims.length || !b.trims.length) return null;
            const pa = part({ outer: false, ...a }), pb = part({ outer: l.outer, ...b });
            return pa && pb ? [...pb, ...pa] : null;
        }
        return [l];
    };
    const loops: Loop[] = [];
    for (let li = 0; li < f.loops.length; li++) {
        const p = part({ ...f.loops[li], chains: f.trimChains![li] });
        if (!p) return null;
        pushAll(loops, p);
    }
    if (!seams.length) return null;
    return { face: { ...f, loops: loops.map(({ outer, trims }) => ({ outer, trims })), trimChains: loops.map((l) => l.chains) }, seams };
}
