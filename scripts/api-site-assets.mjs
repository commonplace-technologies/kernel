#!/usr/bin/env node
// Copies the house design system's tokens and font beside the API
// reference's custom stylesheet, which imports them from assets/house/,
// and writes assets/house/highlight-roles.css, which points each of the
// generator's numbered code colors at a house code role.
//
//   node scripts/api-site-assets.mjs docs/api/kernel-reference
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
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

// The generator numbers the colors of its default light theme in the order
// it first meets them, so a number means a different role from one build to
// the next. Its light color names the role. Colors not listed here (plain
// text, variables, constants) stay ink.
const ROLE_BY_LIGHT_COLOR = {
    '#AF00DB': 'keyword', // import, from, await, if, return
    '#0000FF': 'keyword', // const, new, function, true, interface
    '#A31515': 'string',
    '#0451A5': 'string', // a JSON value
    '#098658': 'number',
    '#795E26': 'call',
    '#267F99': 'type',
    '#008000': 'comment',
};
const highlight = readFileSync(path.join(site, 'assets', 'highlight.css'), 'utf8');
const rules = [];
for (const [, n, color] of highlight.matchAll(/--light-hl-(\d+):\s*(#[0-9A-Fa-f]{6})/g)) {
    const role = ROLE_BY_LIGHT_COLOR[color.toUpperCase()];
    const value = role ? `var(--syn-${role})` : 'var(--text-color)';
    rules.push(`    --light-hl-${n}: ${value}; --dark-hl-${n}: ${value};`);
}
if (rules.length === 0) {
    console.error('api-site-assets: no code colors found in assets/highlight.css');
    process.exit(1);
}
writeFileSync(
    path.join(site, 'assets', 'house', 'highlight-roles.css'),
    `/* Written by scripts/api-site-assets.mjs: the generator's code colors, by role. */\n:root {\n${rules.join('\n')}\n}\n`,
);
