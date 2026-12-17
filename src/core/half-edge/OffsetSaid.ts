/**
 * Offset's sentences from the message catalog: a short one for the
 * host's status slot and the full one behind it. Its own module so the
 * wall builders can use it without importing the refusal text (a cycle).
 */
import type { MessageValue } from '../messages/MessageFormat';
import { sentences, type MessageKey, type Said } from '../messages/say';

/**
 * A short sentence (`key#short`, or `shortKey`) and the full one behind it
 * (`key`), from the message catalog, with lengths written by `format`.
 * @internal
 */
export function offsetSaid(
    key: MessageKey,
    params: Readonly<Record<string, MessageValue>>,
    format: (distance: number) => string,
    shortKey: MessageKey = `${key}#short` as MessageKey,
): { message: string; detail: string } {
    const opts = { formatDistance: format };
    const raise = (k: MessageKey): Said => ({ code: k, key: k, params });
    return { message: sentences(raise(shortKey), opts), detail: sentences(raise(key), opts) };
}

/**
 * The internal text of a rejection that a planned range answers before
 * anything runs; never shown (the sentence comes from its reason).
 * @internal
 */
export const OUT_OF_RANGE = 'out of range.';
