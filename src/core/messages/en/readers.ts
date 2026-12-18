/**
 * English sentences for the ledger a file reader returns. Each follows a
 * count and a subject ("3 HATCH: …"), so it does not repeat them.
 * @internal
 */

/**
 * The reader ledger entries.
 * @internal
 */
export const READERS_EN = {
    'ledger.read.not-read': {
        message: 'Present in the file, not read by this importer.',
        note: 'The subject before it is the file\'s own name for what was left out (HATCH, DIMENSION, paper space), not translated.',
    },
} as const;
