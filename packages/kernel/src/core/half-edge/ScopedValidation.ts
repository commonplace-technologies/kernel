/**
 * Validation of the part of a mesh an edit touched (2026-10-31).
 *
 * `validateMesh` walks every entity, about 10 µs a vertex: 650 ms at 48k
 * faces. The write-time gate (`MeshPostconditionGate`) therefore turned
 * itself off on large models, and the idle-time watchdog froze the page
 * for that long after every command. Most of its rules are about one
 * entity and its neighbors (twins, loops, rings, curves, a face's
 * flatness), so an edit can only break them where it wrote.
 *
 * {@link trackWrites} opens a reader on the mesh's change journal
 * (ADR-120); {@link scopeOf} takes the entities written since and closes
 * them over their neighbors (a half-edge's twin, faces and vertices; a
 * face's loops; a vertex's ring); {@link validateScope} runs
 * `validateMesh` itself on a view of the mesh whose entity maps iterate
 * only the scope while their lookups and sizes are the whole mesh's, so
 * every rule reads as it always does and reports in the same words. A
 * scope's violations are the full run's violations about those entities.
 *
 * What a scoped run cannot see is a rule over the whole mesh: the
 * Euler–Poincaré count, the signed volume, the component count. The
 * gate's scoped check ({@link checkWrites}) adds the first two as its
 * whole check runs them (rules 10 and 14, `solidViolations`), and reads
 * the vertex ring (rule 25) and the complex's counts (rule 30) of what the
 * edit touched (`ringViolations`, `countViolations`).
 * @internal
 */
import type { Face, HalfEdge, HalfEdgeMesh, Vertex } from './HalfEdgeMesh';
import { JournalMap, JournaledFace, JournaledHalfEdge, JournaledVertex, type JournalReader } from './KernelJournal';
import { eulerPoincareViolation, signedVolumeViolation, validateMesh } from './MeshValidator';
import { everyHalfEdgeTwoFaced, markScopedView } from './ValidatorRuleScope';
import { keptSolidChecks } from './KeptSolidChecks';
import { byId, partView } from './PartView';
import { meshStoresRadialRing, radialEdgeOpsOrNull } from './RadialRingCore';
import { isDetachedWire, threadedSuccessor } from './VertexRing';

/**
 * The entities a scoped run validates.
 * @internal
 */
export interface ValidationScope {
    readonly vertices: ReadonlySet<Vertex>;
    readonly halfEdges: ReadonlySet<HalfEdge>;
    readonly faces: ReadonlySet<Face>;
}

/**
 * What {@link WriteTracker.take} read: whether it can say, and what was written.
 * @internal
 */
export interface Writes {
    /** The journal cannot say what was written (first read, a reload, an overflow). */
    readonly untracked: boolean;
    readonly entities: readonly unknown[];
}

/**
 * A reader of a mesh's writes.
 * @internal
 */
export interface WriteTracker {
    /** The writes since the last take. */
    take(): Writes;
    close(): void;
}

/**
 * A reader of `mesh`'s writes from now on, or `null` when the mesh keeps
 * no change journal. The first take reads untracked.
 * @internal
 */
export function trackWrites(mesh: HalfEdgeMesh): WriteTracker | null {
    if (!(mesh.halfEdges instanceof JournalMap)) return null;
    const reader: JournalReader = mesh.journal.listen();
    return { take: () => reader.read(), close: () => reader.close() };
}

/**
 * The scope of `written` in `mesh`: each entity still in the mesh, and its
 * neighbors. A half-edge brings its twin, the faces on both sides and
 * both vertices; a face brings every half-edge of its loops; a vertex
 * brings the half-edges of its ring (and their twins). Every face so
 * reached brings its loops in turn, without going further.
 * @internal
 */
export function scopeOf(mesh: HalfEdgeMesh, written: Iterable<unknown>): ValidationScope {
    const vertices = new Set<Vertex>();
    const halfEdges = new Set<HalfEdge>();
    const faces = new Set<Face>();
    const live = <E extends { id: string }>(map: ReadonlyMap<string, E>, e: E): boolean => map.get(e.id) === e;
    const addEdge = (h: HalfEdge | null | undefined): void => {
        if (!h || halfEdges.has(h)) return;
        halfEdges.add(h);
        vertices.add(h.vertex);
        if (h.face) faces.add(h.face);
    };
    // A vertex's ring stops after the mesh's walk bound (a corrupt ring that does not close).
    const ringBound = mesh.loopWalkBound();
    const addVertex = (v: Vertex): void => {
        vertices.add(v);
        const first = v.halfEdge;
        if (!first) return;
        let r: HalfEdge | null = first;
        let steps = 0;
        do {
            addEdge(r);
            addEdge(r.twin);
            r = r.rotationNext;
        } while (r && r !== first && ++steps < ringBound);
    };
    // An entity removed brings the live entities it still points at: a
    // neighbor left pointing at it was not necessarily written.
    const liveEdge = (h: HalfEdge | null | undefined): void => { if (h && live(mesh.halfEdges, h)) addEdge(h); };
    const liveFace = (f: Face | null | undefined): void => { if (f && live(mesh.faces, f)) faces.add(f); };
    const liveVertex = (v: Vertex | null | undefined): void => { if (v && live(mesh.vertices, v)) addVertex(v); };
    for (const e of written) {
        if (e instanceof JournaledHalfEdge) {
            if (!live(mesh.halfEdges, e)) {
                liveEdge(e.twin); liveEdge(e.next); liveEdge(e.prev); liveFace(e.face); liveVertex(e.vertex);
                continue;
            }
            addEdge(e);
            addEdge(e.twin);
            if (e.twin) vertices.add(e.twin.vertex);
        } else if (e instanceof JournaledFace) {
            if (live(mesh.faces, e)) faces.add(e);
            else { liveEdge(e.outerLoop); for (const l of e.innerLoops) liveEdge(l); }
        } else if (e instanceof JournaledVertex) {
            if (live(mesh.vertices, e)) addVertex(e);
            else liveEdge(e.halfEdge);
        }
    }
    // Every face reached: its loops.
    const bound = mesh.halfEdges.size + 1;
    for (const f of [...faces]) {
        for (const root of [f.outerLoop, ...f.innerLoops]) {
            let h: HalfEdge | null = root;
            let steps = 0;
            while (h && steps++ < bound) {
                if (!halfEdges.has(h)) {
                    halfEdges.add(h);
                    vertices.add(h.vertex);
                }
                h = h.next;
                if (h === root) break;
            }
        }
    }
    return { vertices, halfEdges, faces };
}

/**
 * A map that iterates `part` and answers lookups and its size from `all`:
 * a rule iterating the map visits the scope; a rule asking whether an id
 * is in the mesh, or bounding a walk by the mesh's size, reads the mesh.
 */
class ScopedMap<V> extends Map<string, V> {
    private readonly all: ReadonlyMap<string, V>;
    private readonly part: ReadonlyMap<string, V>;

    constructor(all: ReadonlyMap<string, V>, part: ReadonlyMap<string, V>) {
        super();
        this.all = all;
        this.part = part;
    }
    override get size(): number { return this.all.size; }
    override get(key: string): V | undefined { return this.all.get(key); }
    override has(key: string): boolean { return this.all.has(key); }
    override keys(): MapIterator<string> { return this.part.keys(); }
    override values(): MapIterator<V> { return this.part.values(); }
    override entries(): MapIterator<[string, V]> { return this.part.entries(); }
    override [Symbol.iterator](): MapIterator<[string, V]> { return this.part.entries(); }
    override forEach(fn: (value: V, key: string, map: Map<string, V>) => void, self?: unknown): void {
        for (const [k, v] of this.part) fn.call(self, v, k, this);
    }
}

/**
 * `validateMesh`'s violations about `scope`: the same rules, the same
 * words, run over the scope's entities only (see the module doc).
 * @internal
 */
export function validateScope(mesh: HalfEdgeMesh, scope: ValidationScope): string[] {
    const view = Object.create(mesh) as HalfEdgeMesh;
    Object.defineProperty(view, 'vertices', { value: new ScopedMap(mesh.vertices, byId(scope.vertices)) });
    Object.defineProperty(view, 'halfEdges', { value: new ScopedMap(mesh.halfEdges, byId(scope.halfEdges)) });
    Object.defineProperty(view, 'faces', { value: new ScopedMap(mesh.faces, byId(scope.faces)) });
    markScopedView(view, mesh);
    return validateMesh(view, undefined, ENTITY_OPTIONS);
}

/**
 * Rule 25 (the vertex ring) reports one count over the whole mesh, which
 * a scope cannot reproduce, so a scoped run leaves it out (a whole check
 * runs it, in a shipped build too since 2026-11-25). Rule 30
 * (the complex's counts) is a count of the whole mesh too: on a scope its
 * χ and Betti numbers are of a piece cut out of the mesh, which no rule
 * holds, so a scoped run leaves it out as well. The gate reads both of
 * what an edit touched ({@link ringViolations}, {@link countViolations}).
 */
const SCOPED_OPTIONS = { checkRotationRing: false, checkComplexCounts: false } as const;

/**
 * The per-entity run: a scope is part of a solid, not one, so the
 * whole-solid rules (10, 14) are not inferred from its closure; they run
 * on the touched components when the caller asks ({@link openEditCheck}).
 */
const ENTITY_OPTIONS = { ...SCOPED_OPTIONS, inferClosedSolid: false } as const;

/**
 * The full run a scoped one is compared with: the same options.
 * @internal
 */
export function validateWhole(mesh: HalfEdgeMesh): string[] {
    return validateMesh(mesh, undefined, ENTITY_OPTIONS);
}

/**
 * The ids of a scope, to find the same entities in another copy of the
 * mesh ({@link scopeOfIds}).
 * @internal
 */
export function scopeIds(scope: ValidationScope): { vertices: string[]; halfEdges: string[]; faces: string[] } {
    return {
        vertices: [...scope.vertices].map((v) => v.id),
        halfEdges: [...scope.halfEdges].map((h) => h.id),
        faces: [...scope.faces].map((f) => f.id),
    };
}

/**
 * The entities of `mesh` with these ids (those it holds), as a scope:
 * the same part of another copy of the mesh, such as its state before an
 * edit, so a violation found after the edit can be looked for before it.
 * @internal
 */
export function scopeOfIds(
    mesh: HalfEdgeMesh, ids: { vertices: readonly string[]; halfEdges: readonly string[]; faces: readonly string[] },
): ValidationScope {
    const pick = <E>(map: ReadonlyMap<string, E>, list: readonly string[]): Set<E> => {
        const out = new Set<E>();
        for (const id of list) {
            const e = map.get(id);
            if (e) out.add(e);
        }
        return out;
    };
    return {
        vertices: pick(mesh.vertices, ids.vertices),
        halfEdges: pick(mesh.halfEdges, ids.halfEdges),
        faces: pick(mesh.faces, ids.faces),
    };
}

/**
 * {@link validateScope} and the gate's whole-solid rules, with a mesh too
 * corrupt to walk reported as one violation (as the gate reports a whole
 * check that throws).
 */
function violationsIn(mesh: HalfEdgeMesh, scope: ValidationScope): string[] {
    try {
        const errors = [...validateScope(mesh, scope), ...ringViolations(mesh, scope)];
        return errors.length > 0 ? errors : [...solidViolations(mesh, scope), ...countViolations(mesh, scope)];
    } catch (e) {
        return [`validateMesh itself threw — topology too corrupt to walk: ${e instanceof Error ? e.message : String(e)}`];
    }
}

/**
 * The whole-solid rules the gate's whole check runs (`validateMesh(mesh,
 * '+1')`), which a per-entity run leaves out (found in review:
 * a large model's scoped check let a step turn a solid inside out or
 * break its Euler count). Rule 10 reads the whole mesh's signed volume,
 * as the whole check does, kept from the journal (`KeptSolidChecks`: an
 * edit costs what it wrote, and the answer is the whole run's). Rule 14 runs
 * when the whole mesh reads as a closed solid, as the whole check infers
 * it, on the components the step touched: the count adds up over
 * components, and an untouched one is as the accepted baseline had it.
 * Only when the per-entity rules pass, as the whole check counts only a
 * mesh they passed.
 */
function solidViolations(mesh: HalfEdgeMesh, scope: ValidationScope): string[] {
    const out: string[] = [];
    // Kept from the journal (`KeptSolidChecks`): what the whole walks read, an edit at a time.
    const kept = keptSolidChecks(mesh);
    const volume = kept ? kept.signedVolumeViolation() : signedVolumeViolation(mesh, '+1');
    if (volume) out.push(volume);
    if (mesh.faces.size > 0 && (kept ? kept.everyHalfEdgeTwoFaced : everyHalfEdgeTwoFaced(mesh))) {
        const part = componentsOf(scope);
        if (part.faces.size > 0) {
            const euler = eulerPoincareViolation(partView(mesh, part));
            if (euler) out.push(euler);
        }
    }
    return out;
}

/**
 * Rule 25 at the half-edges of `scope`: the stored successors lead round
 * the half-edge's own vertex and back to it, and the face loops follow
 * them. A successor written wrong is in the scope, and so is the ring it
 * leaves or enters, so the rings of the scope closing is the whole rule's
 * "each half-edge is the successor of one".
 */
function ringViolations(mesh: HalfEdgeMesh, scope: ValidationScope): string[] {
    const out: string[] = [];
    const bound = mesh.loopWalkBound();
    const closed = new Set<HalfEdge>();
    for (const h of scope.halfEdges) {
        const twin = h.twin;
        if (!twin) continue; // rule 1 reports
        if (!closed.has(h)) {
            const ring: HalfEdge[] = [];
            let r: HalfEdge | null | undefined = h;
            do {
                ring.push(r);
                r = r.rotationNext;
            } while (r && r !== h && r.twin?.vertex === twin.vertex && mesh.halfEdges.get(r.id) === r && ring.length <= bound);
            if (r !== h) {
                out.push(`Vertex ring: half-edge ${h.id} is not in a ring of its vertex`);
                continue;
            }
            for (const x of ring) closed.add(x);
        }
        if (!isDetachedWire(h) && threadedSuccessor(h) !== twin.next) {
            out.push(`Vertex ring: half-edge ${h.id} stores a rotationNext that differs from twin.next (the face loops do not follow the ring)`);
        }
    }
    return out;
}

/**
 * Rule 30 on the connected parts `scope` reaches, as the whole check reads
 * it (`ComplexParts.ts`). As there, only when the mesh has an edge with
 * more than one use, and only a part that has one is counted.
 */
function countViolations(mesh: HalfEdgeMesh, scope: ValidationScope): string[] {
    const stores = keptSolidChecks(mesh)?.storesRadialRing ?? meshStoresRadialRing(mesh);
    if (!stores) return [];
    const ops = radialEdgeOpsOrNull();
    return ops ? ops.partCountViolations(mesh, scope.halfEdges) : ['Complex counts: rule 30 is not loaded yet'];
}

/**
 * The write-time gate's scoped check (`MeshPostconditionGate`): the
 * violations about what `written` touched that `known` (the accepted
 * baseline) does not hold, and `confirmFresh`, to call once the mesh is
 * rolled back to its before-state. It checks the same entities there and
 * answers whether any of those violations is the command's: one found
 * there too is not, nor is one about an entity already in violation there
 * (rebuilt from its saved state by the rollback, a corrupt entity's faults
 * may be worded otherwise). The violations it clears join `known`.
 * @internal
 */
export function checkWrites(
    mesh: HalfEdgeMesh, written: Iterable<unknown>, known: Set<string>,
): { fresh: string[]; confirmFresh: () => boolean } {
    const scope = scopeOf(mesh, written);
    const fresh = violationsIn(mesh, scope).filter((v) => !known.has(v));
    const ids = scopeIds(scope);
    const confirmFresh = (): boolean => {
        const all = [...ids.vertices, ...ids.halfEdges, ...ids.faces];
        const before = violationsIn(mesh, scopeOfIds(mesh, ids));
        const brokenBefore = new Set<string>();
        for (const v of before) for (const id of namedIds(v, all)) brokenBefore.add(id);
        // (A part's counts change with every edit: one that was wrong before stays its own.)
        const countsBefore = before.some(isCount);
        const isNew = (v: string): boolean => {
            if (before.includes(v) || (countsBefore && isCount(v))) return false;
            const named = namedIds(v, all);
            return named.length === 0 || named.some((id) => !brokenBefore.has(id));
        };
        const still = fresh.filter(isNew);
        for (const v of fresh) if (!still.includes(v)) known.add(v);
        return still.length > 0;
    };
    return { fresh, confirmFresh };
}

/**
 * The changed records of a command's before/after snapshots, as
 * `diffMeshJSON` gives them (`commands/MeshDelta.ts`; only what is read
 * here).
 * @internal
 */
export interface SnapshotChanges {
    readonly collections: Readonly<Record<string, {
        readonly changes: readonly { readonly id: string; readonly before?: object; readonly after?: object }[];
    }>>;
}

/** The fields of a saved vertex, half-edge or face record that name another entity. */
const REFERENCE_FIELDS = ['vertex', 'twin', 'next', 'prev', 'face', 'rotationNext', 'radialNext', 'outerLoop', 'halfEdge'] as const;

/**
 * What a command wrote, read off the delta between its before- and
 * after-state, for a mesh whose journal cannot say (the command reloaded
 * it: `fromJSON` clears the entity maps): each live entity whose record
 * it added or changed, and each live entity a record it added or removed
 * names (a removed entity's neighbors, as {@link scopeOf} takes them
 * from the journal).
 * @internal
 */
export function writtenByDelta(mesh: HalfEdgeMesh, delta: SnapshotChanges): unknown[] {
    const ids = new Set<string>();
    for (const key of ['vertices', 'halfEdges', 'faces']) {
        for (const c of delta.collections[key]?.changes ?? []) {
            ids.add(c.id);
            for (const rec of [c.before, c.after]) {
                if (!rec) continue;
                const r = rec as Record<string, unknown>;
                for (const f of REFERENCE_FIELDS) if (typeof r[f] === 'string') ids.add(r[f] as string);
                if (Array.isArray(r.innerLoops)) for (const id of r.innerLoops) if (typeof id === 'string') ids.add(id);
            }
        }
    }
    const out: unknown[] = [];
    for (const id of ids) {
        const e = mesh.vertices.get(id) ?? mesh.halfEdges.get(id) ?? mesh.faces.get(id);
        if (e) out.push(e);
    }
    return out;
}

/**
 * {@link checkWrites} over the whole mesh, for a command whose writes
 * cannot be read at all (no journal entry and no snapshots): every
 * violation `known` does not hold, and `confirmFresh`, which runs the
 * whole check again on the rolled-back mesh. Two whole runs on a mesh
 * too large for one, but a step is never let through unchecked.
 * @internal
 */
export function checkWhole(mesh: HalfEdgeMesh, known: Set<string>): { fresh: string[]; confirmFresh: () => boolean } {
    const whole = (): string[] => {
        try {
            // As the gate's whole check runs it ('+1': rules 10 and 14 too).
            return validateMesh(mesh, '+1');
        } catch (e) {
            return [`validateMesh itself threw — topology too corrupt to walk: ${e instanceof Error ? e.message : String(e)}`];
        }
    };
    const fresh = whole().filter((v) => !known.has(v));
    const confirmFresh = (): boolean => {
        const before = new Set(whole());
        const countsBefore = [...before].some(isCount);
        const still = fresh.filter((v) => !before.has(v) && !(countsBefore && isCount(v)));
        for (const v of fresh) if (!still.includes(v)) known.add(v);
        return still.length > 0;
    };
    return { fresh, confirmFresh };
}

/** Whether `v` is a violation of rule 30, which names no entity. */
const isCount = (v: string): boolean => v.startsWith('Complex');

/** The ids among `ids` that the violation message `v` names (as whole words). */
function namedIds(v: string, ids: readonly string[]): string[] {
    const out: string[] = [];
    for (const id of ids) {
        let at = v.indexOf(id);
        while (at >= 0) {
            const before = at > 0 ? v.charCodeAt(at - 1) : 32;
            if (!isIdChar(before) && !isIdChar(v.charCodeAt(at + id.length))) { out.push(id); break; }
            at = v.indexOf(id, at + 1);
        }
    }
    return out;
}

function isIdChar(c: number): boolean {
    return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95 || c === 45;
}

// ─── An edit's own check ──────────────────────────────────────────────

/**
 * From this many vertices an edit's check ({@link openEditCheck}) is
 * scoped: under it the whole run is quick (about 50 ms at 5,000).
 * @internal
 */
export const EDIT_SCOPE_FROM_VERTICES = 5000;

/**
 * The check a kernel step runs on its own result (`validateMesh(mesh,
 * sign, opts)`), opened before the step writes.
 * @internal
 */
export interface EditCheck {
    /** The violations of the mesh as the step left it. Once; it closes the check. */
    validate(sign?: '+1' | '-1', opts?: { expectClosed?: boolean }): string[];
    /** Stop listening without checking. */
    close(): void;
}

/**
 * Open the check of an edit about to be made to `mesh`. On a mesh under
 * {@link EDIT_SCOPE_FROM_VERTICES}, or one without a journal, `validate`
 * is `validateMesh` itself. On a larger one it is, with the same words:
 *
 * - the per-entity rules over what the edit wrote and its neighbors
 *   ({@link validateScope});
 * - when `sign` or `expectClosed` is asked, the rules over a whole solid
 *   (the signed volume, the Euler–Poincaré count) run on the connected
 *   components the edit touched, as if they were the mesh. Those rules
 *   add up over components, and an untouched component is as it was.
 *
 * What it does not report that the whole run would: a violation in a
 * component the edit did not touch, which the edit did not cause.
 * @internal
 */
export function openEditCheck(mesh: HalfEdgeMesh): EditCheck {
    let tracker = mesh.vertices.size >= EDIT_SCOPE_FROM_VERTICES ? trackWrites(mesh) : null;
    tracker?.take();
    return {
        validate(sign, opts) {
            const t = tracker;
            tracker = null;
            if (!t) return validateMesh(mesh, sign, opts);
            try {
                const writes = t.take();
                if (writes.untracked) return validateMesh(mesh, sign, opts);
                return validateWrites(mesh, writes.entities, sign, opts);
            } finally {
                t.close();
            }
        },
        close() {
            tracker?.close();
            tracker = null;
        },
    };
}

function validateWrites(
    mesh: HalfEdgeMesh, written: readonly unknown[], sign?: '+1' | '-1', opts?: { expectClosed?: boolean },
): string[] {
    const scope = scopeOf(mesh, written);
    const errors = validateScope(mesh, scope);
    if (sign === undefined && !opts?.expectClosed) return errors;
    const view = partView(mesh, componentsOf(scope));
    const seen = new Set(errors);
    for (const e of validateMesh(view, sign, { ...opts, ...SCOPED_OPTIONS })) {
        if (!seen.has(e)) { seen.add(e); errors.push(e); }
    }
    return errors;
}

/**
 * Every entity of the connected components `scope` reaches: across twins,
 * along face loops and vertex rings, and from a face to each of its
 * loops (an island inside a face is part of the face's component).
 */
function componentsOf(scope: ValidationScope): ValidationScope {
    const vertices = new Set<Vertex>();
    const halfEdges = new Set<HalfEdge>();
    const faces = new Set<Face>();
    const stack: HalfEdge[] = [...scope.halfEdges];
    const addFace = (f: Face | null | undefined) => {
        if (!f || faces.has(f)) return;
        faces.add(f);
        if (f.outerLoop) stack.push(f.outerLoop);
        for (const s of f.innerLoops) stack.push(s);
    };
    for (const f of scope.faces) addFace(f);
    for (const v of scope.vertices) {
        vertices.add(v);
        if (v.halfEdge) stack.push(v.halfEdge);
    }
    while (stack.length > 0) {
        const h = stack.pop()!;
        if (halfEdges.has(h)) continue;
        halfEdges.add(h);
        vertices.add(h.vertex);
        addFace(h.face);
        for (const n of [h.twin, h.next, h.prev, h.rotationNext]) if (n && !halfEdges.has(n)) stack.push(n);
    }
    return { vertices, halfEdges, faces };
}
