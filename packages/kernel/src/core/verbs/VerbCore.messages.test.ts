/**
 * What a person reads when a verb is refused comes from the message
 * catalog (`packages/kernel/src/core/messages/`), written at the boundary with the
 * host's length writer; a failure no refusal names shows the catalog's
 * sentence and keeps the internal text in `cause` (John, 15 Dec 2026).
 */
import { describe, expect, it } from 'vitest';
import { meshVerbContext } from '../commands/MeshHistory';
import { HalfEdgeMesh } from '../half-edge/HalfEdgeMesh';
import { MESSAGES_EN } from '../messages/messagesEn';
import { say } from '../messages/say';
import { runMeshVerb, VerbOperandError } from './VerbCore';

describe('verb refusal messages', () => {
    it('shows the catalog sentence for an internal failure, the internal text in cause', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const r = await runMeshVerb(ctx, {
            name: 'Test',
            mesh,
            mutate: () => { throw new Error('ring walk did not close at v12'); },
        });
        expect(r.ok).toBe(false);
        expect(r.error).toMatchObject({ code: 'threw', message: MESSAGES_EN.threw.message, cause: 'ring walk did not close at v12' });
    });

    it('writes a refusal raised from the catalog with its values', async () => {
        const mesh = new HalfEdgeMesh();
        const ctx = meshVerbContext(mesh);
        const r = await runMeshVerb(ctx, {
            name: 'Test',
            mesh,
            mutate: () => { throw new VerbOperandError(say('not-committed', { verb: 'Test' })); },
        });
        expect(r.error).toMatchObject({ code: 'not-committed', message: 'Test did not change the model.' });
    });
});
