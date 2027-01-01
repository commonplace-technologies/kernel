/**
 * The stdio command's queue: messages are answered one at a time, in the
 * order they arrive, because an edit must see the edit before it. A
 * `notifications/cancelled` is read as it arrives, ahead of the queue: a
 * request it names that is still waiting is dropped, unanswered, as the
 * protocol asks. A request already running goes on to its end; a cancel
 * for one that is done, or was never sent, changes nothing.
 */

/** A request id as a key: `1` and `"1"` are different requests. */
const keyOf = (id: unknown): string => `${typeof id}:${String(id)}`;

/** The parts of a message the queue reads, or `null` when the line is not a JSON object. */
function peek(line: string): { id?: unknown; method?: unknown; params?: unknown } | null {
    try {
        const message: unknown = JSON.parse(line);
        return message && typeof message === 'object' && !Array.isArray(message) ? message : null;
    } catch {
        return null;
    }
}

/**
 * Make a queue that passes each line to `answer`, one at a time, in order,
 * and skips the requests canceled while they waited. `take` is called as
 * each line arrives; `idle` settles once every line taken so far is done.
 */
export function callQueue(answer: (line: string) => Promise<void>): { take: (line: string) => void; idle: () => Promise<void> } {
    let tail: Promise<void> = Promise.resolve();
    /** The requests waiting their turn, by id, and whether each was canceled. */
    const waiting = new Map<string, { canceled: boolean }>();
    return {
        take: (line) => {
            const message = peek(line);
            if (message?.method === 'notifications/cancelled' && message.id === undefined) {
                const requestId = (message.params as { requestId?: unknown } | undefined)?.requestId;
                const entry = requestId === undefined ? undefined : waiting.get(keyOf(requestId));
                if (entry) entry.canceled = true;
                return;
            }
            // `initialize` is never canceled (the protocol forbids it).
            const request = message && typeof message.method === 'string' && message.id !== undefined && message.method !== 'initialize'
                ? { key: keyOf(message.id), entry: { canceled: false } }
                : null;
            if (request) waiting.set(request.key, request.entry);
            tail = tail.then(async () => {
                if (request) {
                    if (waiting.get(request.key) === request.entry) waiting.delete(request.key);
                    if (request.entry.canceled) return;
                }
                await answer(line);
            });
        },
        idle: () => tail,
    };
}
