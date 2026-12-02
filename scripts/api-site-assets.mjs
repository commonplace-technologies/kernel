#!/usr/bin/env node
// Copies the house design system's tokens and font beside the API
// reference's custom stylesheet, which imports them from assets/house/.
//
//   node scripts/api-site-assets.mjs docs/api/kernel-reference
import { cpSync } from 'node:fs';
import path from 'node:path';

const site = process.argv[2];
if (!site) {
    console.error('usage: node scripts/api-site-assets.mjs <site dir>');
    process.exit(2);
}
const from = new URL('../vendor/design-system/', import.meta.url);
for (const dir of ['tokens', 'fonts']) {
    cpSync(new URL(`${dir}/`, from), path.join(site, 'assets', 'house', dir), { recursive: true });
}
