/**
 * The signature-safe form of a fuzz failure's message: ids and numbers
 * dropped, so one class of failure is one signature. Both id forms go
 * whole before the numbers: a UUID, and the kernel's own
 * `<tag>_<counter>` (ADR-122 D4), whose per-process tag would leave a
 * run's random letters in the signature.
 * @internal
 */
import { ENTITY_ID_PATTERN } from '../../../../../packages/kernel/src/core/half-edge/EntityId';

/** @internal */
export function normalizeMessage(m: string): string {
    return m
        .replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/gi, '#')
        .replace(ENTITY_ID_PATTERN, '#')
        .replace(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, '#')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 100);
}
