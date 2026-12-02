/**
 * ADR-134 S0 — the reader's tally of cylinder and cone faces by what each became: `ruled` / `cone-tip`, or why it
 * stayed a read-only `trimmed-patch`: `holes` (more than one loop), `loop` (one loop the band seaming could not
 * take), `shape` (one loop that is not two square coaxial circles and two rulings), `shared-rim` (of that shape, but
 * a rail is another curved face's edge). Keys are `cylinder:<outcome>` and `cone:<outcome>`.
 * @internal
 */
export function tallyCylinderCone(
    into: Record<string, number>,
    curved: readonly { index: number; face: { surface: { type: string }; loops: readonly unknown[] } }[],
    ruled: ReadonlyMap<number, { tip: boolean }>,
    why: ReadonlyMap<number, string>,
): void {
    for (const { index, face } of curved) {
        const t = face.surface.type;
        if (t !== 'CYLINDRICAL_SURFACE' && t !== 'CONICAL_SURFACE') continue;
        const r = ruled.get(index);
        const k = `${t === 'CONICAL_SURFACE' ? 'cone' : 'cylinder'}:${r ? (r.tip ? 'cone-tip' : 'ruled') : why.get(index) ?? (face.loops.length > 1 ? 'holes' : 'loop')}`;
        into[k] = (into[k] ?? 0) + 1;
    }
}
