import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { KERNEL_VERSION } from '@commonplace-technologies/kernel';

describe('KERNEL_VERSION', () => {
    it('is the version in the kernel package manifest (npm run version:set writes both)', () => {
        const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as { version: string };
        expect(KERNEL_VERSION).toBe(manifest.version);
    });
});
