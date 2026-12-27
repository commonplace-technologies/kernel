/**
 * ADR-126 D2 — the tolerance an imported edge or vertex carries, and the
 * rules it keeps.
 *
 * A tolerance is an exception, never a regime (D1): authored geometry has
 * none, and `undefined` means exact. An edge's is the radius of a tube
 * about its 3D curve within which each face at the edge lies; both halves
 * of the twin pair store the same number. A vertex stores one only where
 * its corner gap exceeds its edges'; otherwise it has the largest of its
 * edges' (`vertexTolerance`).
 *
 * The readers and writers (the one writer, `setEdgeTolerance`, keeps the
 * two halves equal) are in `ToleranceOps.ts`, which no module on the
 * first-paint path imports: a function a lazy chunk imports from a
 * first-paint module is bundled into first paint with it. Only what an
 * ordinary document needs at first paint stays here: reading a saved
 * tolerance, the scaling stub, and the lazy loaders. Validator rule 35 (`ToleranceRule.ts`, loaded off first
 * paint: under test, and with whatever makes a tolerance) checks what
 * they keep.
 *
 * Built so far (T1): the fields, save and load (a tolerance over the cap
 * loads clamped to it, D8), undo, copy, inheritance
 * on an edge split, and scaling by a transform (`ToleranceOps.ts`, lazy).
 * Not yet: the on-surface check of rule 35, and every reader (D4 to D7).
 *
 * @see ADR-126
 * @internal
 */
import { kernelPart } from '../kernelPart';
import type { Matrix4 } from '../math/linear';
import type { HalfEdgeMesh } from './HalfEdgeMesh';
import { TOLERANCE_CAP_REL } from '../math/tolerances/halfEdge';
import { hypot3 } from '../math/hypot';
import { scaleGlueGaps } from './GluedSeam';
import { scaleFaceSourceGaps } from './FaceSource';

/**
 * A stored tolerance worth keeping: a finite number above zero.
 * @internal
 */
export function usable(tol: unknown): tol is number {
    return typeof tol === 'number' && Number.isFinite(tol) && tol > 0;
}

/**
 * A tolerance read from a saved record: the number, or `undefined` for
 * anything that is not a finite number above zero. Reading one starts
 * the load of the operations on tolerances ({@link loadToleranceOps}).
 * @internal
 */
export function parseTolerance(value: unknown): number | undefined {
    if (!usable(value)) return undefined;
    void loadToleranceOps();
    return value;
}

/**
 * ADR-126 D8: after a load, clamp each tolerance over the cap
 * ({@link TOLERANCE_CAP_REL} of the mesh's bounding-box diagonal) to the
 * cap, and say so in one warning line per mesh (the load's ledger). A
 * saved tolerance over the cap came from a broken writer or a hand edit;
 * kept, it would let D4 call points coincident that are a visible
 * distance apart. Returns how many entities were clamped. Called only
 * when the load read a tolerance, so an ordinary document pays nothing.
 * @internal
 */
export function clampLoadedTolerances(mesh: HalfEdgeMesh): number {
    const cap = toleranceCap(mesh);
    let clamped = 0, worst = 0;
    const clamp = (e: { tol?: number }): void => {
        if (e.tol === undefined || e.tol <= cap) return;
        worst = Math.max(worst, e.tol);
        clamped++;
        if (cap > 0) e.tol = cap; else delete e.tol;
    };
    for (const v of mesh.vertices.values()) clamp(v);
    for (const h of mesh.halfEdges.values()) clamp(h);
    if (clamped > 0) {
        console.warn(`loadMesh: ${clamped} entity tolerance(s) over the cap ${cap} (largest ${worst}) clamped to the cap`);
    }
    return clamped;
}

/** The cap of the bodies {@link withToleranceCapOf} runs for; 0 outside one. */
let bodyCap = 0;

/**
 * Run `fn` with the tolerance cap of every mesh at least that of the
 * largest of `meshes`: the operands of one Boolean. A cutter made from a
 * face of a part carries the tolerances of the part's own edges, which
 * the part's size allows and the cutter's, a few times smaller, may not
 * (ABC 00065233: a cutter 8 mm across, cut from a part twice that). The
 * result is judged outside, at its own size.
 * @internal
 */
export function withToleranceCapOf<T>(meshes: readonly HalfEdgeMesh[], fn: () => T): T {
    const outer = bodyCap;
    bodyCap = Math.max(outer, ...meshes.map(toleranceCap));
    try { return fn(); } finally { bodyCap = outer; }
}

/**
 * {@link TOLERANCE_CAP_REL} of the diagonal of the box around `mesh`'s
 * vertices, 0 when it has none; inside {@link withToleranceCapOf}, no
 * less than its bodies'.
 * @internal
 */
export function toleranceCap(mesh: HalfEdgeMesh): number {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (const v of mesh.vertices.values()) {
        const p = v.position;
        if (p.x < x0) x0 = p.x; if (p.x > x1) x1 = p.x;
        if (p.y < y0) y0 = p.y; if (p.y > y1) y1 = p.y;
        if (p.z < z0) z0 = p.z; if (p.z > z1) z1 = p.z;
    }
    return Math.max(bodyCap, x0 <= x1 ? TOLERANCE_CAP_REL * hypot3(x1 - x0, y1 - y0, z1 - z0) : 0);
}

/**
 * Whether {@link clampLoadedTolerances} would clamp anything in `mesh`:
 * whether a load of its state would differ from it. Reads the mesh only.
 * @internal
 */
export function hasToleranceOverCap(mesh: HalfEdgeMesh): boolean {
    let any = false;
    for (const v of mesh.vertices.values()) if (v.tol !== undefined) { any = true; break; }
    if (!any) for (const h of mesh.halfEdges.values()) if (h.tol !== undefined) { any = true; break; }
    if (!any) return false;
    const cap = toleranceCap(mesh);
    for (const v of mesh.vertices.values()) if (v.tol !== undefined && v.tol > cap) return true;
    for (const h of mesh.halfEdges.values()) if (h.tol !== undefined && h.tol > cap) return true;
    return false;
}

// ─── Operations on tolerances, loaded on demand ──────────────────────

let ops: typeof import('./ToleranceOps') | null = null;

/**
 * Load the operations on tolerances (`ToleranceOps.ts`) off the
 * first-paint path. The contract (as `DevelopedArcCore`'s): code that
 * MAKES a tolerance awaits this first, and reading one from a saved
 * record ({@link parseTolerance}) starts it, so the operations are there
 * before anything can transform a tolerant entity.
 * @internal
 */
export function loadToleranceOps(): Promise<void> {
    return toleranceOpsPart();
}

const toleranceOpsPart = kernelPart('tolerance-ops', async () => {
    ops = await import('./ToleranceOps');
});

/**
 * ADR-126 D7: the tolerances a transform `m` gives the entities it moves
 * (`ToleranceOps.ts`). Nothing until the operations have loaded, which
 * by the contract above is before any entity has a tolerance.
 * @internal
 */
export function scaleTolerances(mesh: HalfEdgeMesh, m: Matrix4, moved?: ReadonlySet<string>): void {
    ops?.scaleTolerances(mesh, m, moved);
    scaleGlueGaps(mesh, m, moved); // ADR-308: a glued seam's gap scales with the model
    scaleFaceSourceGaps(mesh, m, moved); // so does a fitted face's gap (`FaceSource.ts`)
}

// ─── Validator rule 35, loaded on demand ─────────────────────────────

let rule: ((mesh: HalfEdgeMesh) => string[]) | null = null;

/**
 * `ToleranceRule.ts` registers rule 35 here as it loads.
 * @internal
 */
export function registerToleranceRule(impl: ((mesh: HalfEdgeMesh) => string[]) | null): void {
    rule = impl;
}

/**
 * Load validator rule 35. Until it has loaded, the validator reports
 * nothing for tolerances (ADR-126 D8: on under vitest, off in a shipped
 * build until something that makes a tolerance loads it).
 * @internal
 */
export function loadToleranceRule(): Promise<void> {
    return toleranceRulePart();
}

const toleranceRulePart = kernelPart('tolerance-rule', async () => {
    await import('./ToleranceRule');
}, () => rule !== null);

/**
 * Rule 35's problems on a mesh, none while the rule has not loaded.
 * @internal
 */
export function toleranceProblems(mesh: HalfEdgeMesh): string[] {
    return rule ? rule(mesh) : [];
}
