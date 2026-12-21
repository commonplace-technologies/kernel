/**
 * ADR-080 Phase 3, W0 — the arrangement's rejection channel.
 *
 * Until Phase 3, every gate on the arrangement route returned `null` and
 * the gesture went to the legacy `detectFace` cascade. Once the cascade is
 * gone there is nothing to fall to, so each decline becomes a handled
 * case or a refusal (plan 080, the
 * disposition column). A refusal is an {@link ArrangementRejection}: a
 * typed error carrying the plan row it comes from, a stable tag to grep
 * for, and a toast-ready message (the ADR-034 `NonManifoldRejection`
 * precedent). The route's gates all run before the mesh is written, and
 * the tools draw inside a `SnapshotCommand`, so a refusal rolls back the
 * whole gesture (edge splits at its ends included) and the command
 * manager shows the message.
 *
 * Only rows the plan marks **R** are refused, and only those no real
 * gesture reaches: every one below is either damaged input (an edge with
 * a face on one side only, a face loop that does not close) or an
 * invariant of the arrangement's own bookkeeping. A row a gesture does
 * reach, and that legacy completes, is handled instead (measured
 * 2026-10-17 across the arrangement, tool, kernel and fuzz suites).
 * @internal
 */
import { say, sentences, type MessageKey } from '../messages/say';

/**
 * Why the arrangement refused, by kind.
 * @internal
 */
export type ArrangementRejectionKind = 'damaged-input' | 'internal';

interface RefusalRow {
    readonly kind: ArrangementRejectionKind;
    /** What failed, for the console and the census. */
    readonly reason: string;
}

/**
 * The plan rows that refuse. A `Record`, so `refuse` takes only these
 * codes, and a host test checks each is an **R** row of the
 * plan.
 * @internal
 */
export const REFUSALS = {
    C3: { kind: 'internal', reason: /* internal */ 'an arrangement fragment has no vertex position' },
    C8: { kind: 'damaged-input', reason: /* internal */ 'an edge in the plane has a face on one side only' },
    C9: { kind: 'damaged-input', reason: /* internal */ 'a face loop in the plane does not close, or leaves the plane' },
    C11: { kind: 'damaged-input', reason: /* internal */ "a wire in the face cluster is threaded into a loop outside it" },
    C12: { kind: 'internal', reason: /* internal */ 'the arrangement has fewer cells than the cluster has faces' },
    E1: { kind: 'internal', reason: /* internal */ 'a cell the draw made has no interior point' },
    E3d: { kind: 'internal', reason: /* internal */ 'a boundary edge split by the draw has no consistent lineage' },
    E6: { kind: 'internal', reason: /* internal */ 'a face cell recruited a half-edge from outside the cluster' },
    E7: { kind: 'internal', reason: /* internal */ "a boundary edge's halves are threaded inconsistently" },
    E8: { kind: 'internal', reason: /* internal */ 'a split boundary edge does not have exactly one threaded child' },
} as const satisfies Record<string, RefusalRow>;

/**
 * A plan row that refuses.
 * @internal
 */
export type RefusalCode = keyof typeof REFUSALS;

const MESSAGES: Record<ArrangementRejectionKind, MessageKey> = {
    'damaged-input': 'arrangement.damaged-input',
    'internal': 'arrangement.internal',
};

/**
 * A gesture the arrangement refuses. `message` is the toast; `tag` is
 * stable (`arrangement-<code>`) for logs and tests.
 * @internal
 */
export class ArrangementRejection extends Error {
    readonly code: RefusalCode;
    readonly kind: ArrangementRejectionKind;
    readonly reason: string;
    readonly tag: string;
    constructor(code: RefusalCode) {
        const row: RefusalRow = REFUSALS[code];
        super(sentences(say(MESSAGES[row.kind])));
        this.name = 'ArrangementRejection';
        this.code = code;
        this.kind = row.kind;
        this.reason = row.reason;
        this.tag = `arrangement-${code}`;
    }
}

/**
 * Refuse the gesture: throws an {@link ArrangementRejection}. Written
 * `return refuse('C8')` at a gate, so the census can read the code off
 * the line.
 * @internal
 */
export function refuse(code: RefusalCode): never {
    throw new ArrangementRejection(code);
}
