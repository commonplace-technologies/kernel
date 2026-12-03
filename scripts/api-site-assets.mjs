#!/usr/bin/env node
// Copies the house design system's tokens and font beside the API
// reference's custom stylesheet, which imports them from assets/house/,
// writes assets/house/highlight-roles.css, which points each of the
// generator's numbered code colors at a house code role, and gives every
// page the description and link-preview tags a shared link shows.
//
//   node scripts/api-site-assets.mjs docs/api/kernel-reference
import { cpSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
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

// The generator writes "Documentation for <name>" as every page's
// description and no link-preview tags, so a shared link shows only that.
// Each page gets the kernel's one-line description and Open Graph tags
// carrying its own title.
const DESCRIPTION =
    'A modeling kernel for architecture based on paper surfaces: flat, ruled and developable faces that can be cut from sheet and laid flat exactly.';
const escape = (s) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
function* pages(dir) {
    for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) {
            if (path.relative(site, p) !== 'assets') yield* pages(p);
        } else if (name.endsWith('.html')) yield p;
    }
}
let tagged = 0;
for (const file of pages(site)) {
    const html = readFileSync(file, 'utf8');
    const title = /<title>([^<]*)<\/title>/.exec(html)?.[1] ?? 'Commonplace kernel API';
    const tags = [
        `<meta name="description" content="${escape(DESCRIPTION)}"/>`,
        '<meta property="og:type" content="website"/>',
        '<meta property="og:site_name" content="Commonplace kernel"/>',
        `<meta property="og:title" content="${title}"/>`,
        `<meta property="og:description" content="${escape(DESCRIPTION)}"/>`,
        '<meta name="twitter:card" content="summary"/>',
    ].join('');
    const out = html.replace(/<meta name="description" content="[^"]*"\/?>/, tags);
    if (out === html) {
        console.error(`api-site-assets: no description tag in ${path.relative(site, file)}`);
        process.exit(1);
    }
    writeFileSync(file, out);
    tagged++;
}
console.log(`api-site-assets: link-preview tags on ${tagged} pages.`);
