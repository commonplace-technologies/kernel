/**
 * What became of a model's faces, half-edges and bodies over many edits:
 * the `became` of each edit, chained (design note: diff and three-way
 * merge, phase 1).
 *
 * One edit's `became` maps the ids before it to the ids after it. Chaining
 * two is the composition of those two relations: a face cut from the top
 * and then cut again is a piece of the top. The chain keeps, for each id
 * the edits touched, the ids from before the first edit it is a piece of
 * and the ones it was built from, and reads them back into the same five
 * kinds an edit reports. Nothing is matched after the fact: an id an edit
 * left alone has no line, as in one edit's answer.
 * @internal
 */
import type { BodyBecame, FaceBecame, FaceBecameKind, HalfEdgeBecame, VerbBecame, VertexBecame } from './VerbBecame';

/** One line of any kind of entity, by the entity's id. */
interface AnyLine {
    readonly id: string;
    readonly kind: FaceBecameKind;
    readonly from: readonly string[];
    readonly fromOther?: readonly string[];
}

/** What the chain knows of one id the edits touched. */
interface Origin {
    /** Ids from before the first edit (or another solid's) this one is a piece of. */
    readonly pieceOf: ReadonlySet<string>;
    /** Ids from before the first edit (or another solid's) this one was built from. */
    readonly builtFrom: ReadonlySet<string>;
    /** Whether this id goes on the entity of the one it came from under a new id (a body renamed). */
    readonly renamed: boolean;
}

/**
 * The chain of one kind of entity. `origins` holds every id the edits
 * touched that the model still has; `ended` every touched id it no longer
 * has; `other` every id that came from another solid (a Boolean's).
 */
interface Chain {
    readonly origins: Map<string, Origin>;
    readonly ended: Set<string>;
    readonly other: Set<string>;
    /** Ids from before the first edit that some edit touched, in the order first touched. */
    readonly touched: string[];
    readonly touchedSet: Set<string>;
}

function emptyChain(): Chain {
    return { origins: new Map(), ended: new Set(), other: new Set(), touched: [], touchedSet: new Set() };
}

function cloneChain(c: Chain): Chain {
    return {
        origins: new Map(c.origins),
        ended: new Set(c.ended),
        other: new Set(c.other),
        touched: [...c.touched],
        touchedSet: new Set(c.touchedSet),
    };
}

/**
 * The model's ids since a base, edit after edit: each edit's `became`
 * goes in with {@link BecameChain.add}, and {@link BecameChain.read} gives
 * the lines from the base to now.
 * @internal
 */
export class BecameChain {
    private readonly faces: Chain;
    private readonly halfEdges: Chain;
    private readonly vertices: Chain;
    private readonly bodies: Chain;

    constructor(from?: BecameChain) {
        this.faces = from ? cloneChain(from.faces) : emptyChain();
        this.halfEdges = from ? cloneChain(from.halfEdges) : emptyChain();
        this.vertices = from ? cloneChain(from.vertices) : emptyChain();
        this.bodies = from ? cloneChain(from.bodies) : emptyChain();
    }

    /** Chain one more edit. */
    add(became: VerbBecame): this {
        addLines(this.faces, became.faces.map((l: FaceBecame) => ({ id: l.face, kind: l.kind, from: l.from, fromOther: l.fromOther })));
        addLines(this.halfEdges, became.halfEdges.map((l: HalfEdgeBecame) => ({ id: l.halfEdge, kind: l.kind, from: l.from, fromOther: l.fromOther })));
        addLines(this.vertices, became.vertices.map((l: VertexBecame) => ({ id: l.vertex, kind: l.kind, from: l.from, fromOther: l.fromOther })));
        addLines(this.bodies, became.bodies.map((l: BodyBecame) => ({ id: l.body, kind: l.kind, from: l.from })));
        return this;
    }

    /** Whether no edit touched anything. */
    isEmpty(): boolean {
        return [this.faces, this.halfEdges, this.vertices, this.bodies].every((c) => c.touched.length === 0 && c.origins.size === 0);
    }

    /** What became of each id from the base, in the five kinds of one edit's answer. */
    read(): VerbBecame {
        return {
            faces: readChain(this.faces).map(({ id, kind, from, fromOther }): FaceBecame => (fromOther ? { face: id, kind, from, fromOther } : { face: id, kind, from })),
            halfEdges: readChain(this.halfEdges).map(({ id, kind, from, fromOther }): HalfEdgeBecame => (fromOther ? { halfEdge: id, kind, from, fromOther } : { halfEdge: id, kind, from })),
            vertices: readChain(this.vertices).map(({ id, kind, from, fromOther }): VertexBecame => (fromOther ? { vertex: id, kind, from, fromOther } : { vertex: id, kind, from })),
            bodies: readChain(this.bodies).map(({ id, kind, from }): BodyBecame => ({ body: id, kind, from })),
        };
    }
}

/**
 * The `became` of the edits in order, chained: what became of the ids
 * before the first.
 * @internal
 */
export function chainBecame(edits: Iterable<VerbBecame>): VerbBecame {
    const chain = new BecameChain();
    for (const b of edits) chain.add(b);
    return chain.read();
}

function addLines(chain: Chain, lines: readonly AnyLine[]): void {
    // What each id named before this edit stands for, read before any line
    // of this edit changes the chain.
    const originOf = (id: string): Origin => {
        const known = chain.origins.get(id);
        if (known) return known;
        if (!chain.touchedSet.has(id) && !chain.ended.has(id)) {
            chain.touched.push(id);
            chain.touchedSet.add(id);
        }
        return { pieceOf: new Set([id]), builtFrom: new Set(), renamed: false };
    };
    const next = new Map<string, Origin>();
    const ends = new Set<string>();
    for (const line of lines) {
        for (const f of line.fromOther ?? []) chain.other.add(f);
        if (line.kind === 'removed') {
            originOf(line.id);
            ends.add(line.id);
            continue;
        }
        const pieceOf = new Set<string>();
        const builtFrom = new Set<string>();
        for (const f of line.from) {
            const o = originOf(f);
            if (line.kind === 'made') {
                for (const b of o.pieceOf) builtFrom.add(b);
                for (const b of o.builtFrom) builtFrom.add(b);
            } else {
                for (const b of o.pieceOf) pieceOf.add(b);
                for (const b of o.builtFrom) builtFrom.add(b);
            }
            // An id a merge absorbed, or a body that went on under a new id, is gone.
            if (f !== line.id && (line.kind === 'merged' || line.kind === 'kept')) ends.add(f);
        }
        // A `kept` line under a new id (a body whose naming face went) carries the entity on.
        const source = line.kind === 'kept' && line.from.length === 1 ? line.from[0] : null;
        const renamed = source !== null && (source !== line.id || (chain.origins.get(source)?.renamed ?? false));
        next.set(line.id, { pieceOf, builtFrom, renamed });
    }
    for (const id of ends) {
        if (next.has(id)) continue;
        chain.origins.delete(id);
        chain.ended.add(id);
    }
    for (const [id, o] of next) {
        chain.origins.set(id, o);
        chain.ended.delete(id);
    }
}

function readChain(chain: Chain): AnyLine[] {
    const lines: AnyLine[] = [];
    const descends = new Set<string>();
    const pieces = new Map<string, number>();
    for (const o of chain.origins.values()) {
        for (const b of o.pieceOf) { descends.add(b); pieces.set(b, (pieces.get(b) ?? 0) + 1); }
        for (const b of o.builtFrom) descends.add(b);
    }
    const withOther = (from: readonly string[]): readonly string[] | undefined => {
        const other = from.filter((f) => chain.other.has(f));
        return chain.other.size > 0 ? other : undefined;
    };
    const push = (id: string, kind: FaceBecameKind, from: readonly string[]): void => {
        const fromOther = withOther(from);
        lines.push(fromOther !== undefined ? { id, kind, from, fromOther } : { id, kind, from });
    };
    for (const [id, o] of chain.origins) {
        const pieceOf = [...o.pieceOf];
        const builtFrom = [...o.builtFrom].filter((b) => !o.pieceOf.has(b));
        if (pieceOf.length === 0) {
            push(id, 'made', builtFrom);
        } else if (pieceOf.length > 1) {
            push(id, 'merged', o.pieceOf.has(id) ? [id, ...pieceOf.filter((b) => b !== id)] : pieceOf);
        } else {
            const [b] = pieceOf;
            if (b === id) push(id, 'kept', [id]);
            else if (o.renamed && !chain.origins.has(b) && pieces.get(b) === 1) push(id, 'kept', [b]);
            else push(id, 'split', [b]);
        }
    }
    // A base id an edit ended, with nothing that came from it: removed.
    // One a line only names as a source is still there. One that came
    // from another solid is not the model's, so it is not removed.
    for (const b of chain.touched) {
        if (chain.ended.has(b) && !descends.has(b) && !chain.other.has(b)) lines.push({ id: b, kind: 'removed', from: [] });
    }
    // An id that pieces were cut from and that the model still has under
    // its own id reads `kept`, before its pieces, as one edit's answer does.
    const order = (l: AnyLine): number => (l.kind === 'kept' ? 0 : l.kind === 'removed' ? 2 : 1);
    return lines.sort((x, y) => order(x) - order(y));
}

const KINDS: ReadonlySet<string> = new Set(['kept', 'split', 'merged', 'made', 'removed']);

/**
 * `became` read back from a file, or `null` when it is not one: three
 * arrays of lines, each with a string id, one of the five kinds and string
 * sources. A hand-edited file's other keys are dropped.
 * @internal
 */
export function parseBecame(input: unknown): VerbBecame | null {
    if (!input || typeof input !== 'object') return null;
    const r = input as Record<string, unknown>;
    const strings = (x: unknown): string[] | null => (Array.isArray(x) && x.every((s) => typeof s === 'string') ? [...x] as string[] : null);
    const lines = <T>(x: unknown, key: string, make: (id: string, kind: FaceBecameKind, from: string[], other: string[] | null) => T): T[] | null => {
        if (!Array.isArray(x)) return null;
        const out: T[] = [];
        for (const l of x) {
            if (!l || typeof l !== 'object') return null;
            const line = l as Record<string, unknown>;
            const id = line[key], kind = line.kind, from = strings(line.from);
            if (typeof id !== 'string' || typeof kind !== 'string' || !KINDS.has(kind) || !from) return null;
            const other = line.fromOther === undefined ? null : strings(line.fromOther);
            if (line.fromOther !== undefined && !other) return null;
            out.push(make(id, kind as FaceBecameKind, from, other));
        }
        return out;
    };
    const faces = lines(r.faces, 'face', (face, kind, from, other): FaceBecame => (other ? { face, kind, from, fromOther: other } : { face, kind, from }));
    const halfEdges = lines(r.halfEdges, 'halfEdge', (halfEdge, kind, from, other): HalfEdgeBecame => (other ? { halfEdge, kind, from, fromOther: other } : { halfEdge, kind, from }));
    const bodies = lines(r.bodies, 'body', (body, kind, from): BodyBecame => ({ body, kind, from }));
    // A save from before corners had lines has none.
    const vertices = r.vertices === undefined ? [] : lines(r.vertices, 'vertex', (vertex, kind, from, other): VertexBecame => (other ? { vertex, kind, from, fromOther: other } : { vertex, kind, from }));
    return faces && halfEdges && vertices && bodies ? { faces, halfEdges, vertices, bodies } : null;
}
