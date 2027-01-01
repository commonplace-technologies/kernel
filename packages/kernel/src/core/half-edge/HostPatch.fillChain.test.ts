/**
 * Kernel issue 1792: a fill drawn after an edit links the fill before it
 * (`changed.from`), so a frame can tell what the edit changed. The older
 * fill's own link is then read no more; kept, it made the newest fill hold
 * every fill of the session, and memory grew with every frame.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Model, draw, loadKernel, offset, query, redo, undo } from '../../kernel/core';
import { meshOf } from './ModelTable';
import { HOST_PATCH_IMPL } from './HostPatch';
import type { HostPatchViewportFill } from './HostPatchCore';

beforeAll(async () => { await loadKernel(); }, 60000);

describe('a fill after an edit links only the fill before it (kernel issue 1792)', () => {
    it('undo and redo of a push, each drawn after the last', async () => {
        const model = new Model();
        const q = query(model);
        const corners = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]] as const;
        await draw.cuboid(model, { base: { kind: 'rectangle', corners }, height: 1 });
        const top = q.faceIds().find((id) => (q.face(id)?.normal?.[2] ?? 0) > 0.9)!;
        await offset(model, { mode: 'push', faceIds: [top], distance: 1 });
        const mesh = meshOf(model);
        const reader = mesh.journal.listen();
        reader.read();
        let last = HOST_PATCH_IMPL.viewportFill(mesh) as HostPatchViewportFill;
        expect(last).not.toBeNull();
        const fills: HostPatchViewportFill[] = [last];
        for (let i = 0; i < 6; i++) {
            (i % 2 ? redo : undo)(model);
            const next = HOST_PATCH_IMPL.viewportFill(mesh, { written: reader.read().entities, last }) as HostPatchViewportFill;
            expect(next.changed?.from).toBe(last);
            fills.push(next);
            last = next;
        }
        // Only the newest keeps a link; every older fill is free.
        for (const fill of fills.slice(0, -1)) expect(fill.changed).toBeUndefined();
    }, 60000);
});
