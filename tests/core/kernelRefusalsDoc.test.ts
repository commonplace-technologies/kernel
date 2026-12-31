// docs/kernel/REFUSALS.md lists each verb's own refusal codes for a host
// developer. The list is part of the contract, so the page is held to the
// code here: a code added to or removed from a verb fails this test until
// the page says so.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { refusalCodes, type KernelVerbName } from '../../packages/kernel/src/core/kernelCanRun';
import { GENERAL_REFUSALS } from '../../packages/kernel/src/core/verbs/VerbCore';

const PAGE = join(__dirname, '../../docs/kernel/REFUSALS.md');

function documented(): Map<string, string[]> {
    const page = readFileSync(PAGE, 'utf8');
    const block = page.split('<!-- refusal-codes:begin -->')[1]?.split('<!-- refusal-codes:end -->')[0] ?? '';
    const rows = new Map<string, string[]>();
    for (const line of block.split('\n')) {
        const m = /^\| `([^`]+)` \| (.*) \|$/.exec(line.trim());
        if (!m) continue;
        rows.set(m[1], [...m[2].matchAll(/`([^`]+)`/g)].map((c) => c[1]));
    }
    return rows;
}

describe('docs/kernel/REFUSALS.md: each verb\'s own codes', () => {
    const rows = documented();

    it('lists every verb canRun takes, and no other', () => {
        const general = new Set<string>(GENERAL_REFUSALS);
        const verbs = [...rows.keys()];
        expect(verbs.length).toBeGreaterThan(0);
        for (const verb of verbs) {
            const own = refusalCodes(verb as KernelVerbName).filter((c) => !general.has(c));
            expect(rows.get(verb), verb).toEqual(own);
        }
    });

    it('has a row for every verb name', () => {
        // A record over KernelVerbName: the type check fails when a verb is
        // added to the kernel and not here.
        const names = {
            'draw.line': true, 'draw.rectangle': true, 'draw.points': true, 'draw.circle': true,
            'draw.ellipse': true, 'draw.arc': true, 'draw.arcTwoPoint': true, 'draw.arcAbout': true, 'draw.arcCenterRadius': true,
            'draw.curve': true, 'draw.cuboid': true, loft: true, revolve: true, skin: true, sweep: true,
            imprint: true, merge: true, erase: true, unite: true, subtract: true, intersect: true, move: true, transformEntities: true,
            offset: true, develop: true, regrain: true, markCrease: true, fold: true, foldCurvedCrease: true, foldLayers: true, layOutNet: true,
            foldUpNet: true, fillet: true, patch: true,
        } satisfies Record<KernelVerbName, true>;
        expect([...rows.keys()].sort()).toEqual(Object.keys(names).sort());
    });
});
