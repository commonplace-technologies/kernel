#!/usr/bin/env node
// Adds the visit counter to every page of the published site: the API
// reference, the testbed and the corpus results page, but not Kernel chat
// (/chat/), which holds the visitor's API key. It runs on the
// assembled site in site.yml, so local builds and pull request builds
// carry no counter.
//
//   node scripts/site-analytics.mjs _site
//
// The counter is Cloudflare Web Analytics: one deferred script on the page
// itself, which sets no cookies and stores nothing in the browser. It is
// never loaded into the testbed's run worker, which only the page starts.
// With TOKEN empty the script does nothing.
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** The site token from the Cloudflare Web Analytics dashboard. It is public: it appears in every page. */
const TOKEN = 'd2e56d45b1cc4645b065a4af4592ef7c';

const BEACON_ORIGIN = 'https://static.cloudflareinsights.com';
const BEACON_SRC = `${BEACON_ORIGIN}/beacon.min.js`;
const REPORT_ORIGIN = 'https://cloudflareinsights.com';

const root = process.argv[2];
if (!root) {
    console.error('usage: node scripts/site-analytics.mjs <site dir>');
    process.exit(2);
}
if (!TOKEN) {
    console.log('site-analytics: no token set, pages left as they are.');
    process.exit(0);
}

const tag = `<script defer src="${BEACON_SRC}" data-cf-beacon='${JSON.stringify({ token: TOKEN })}'></script>`;

/** A page with its own Content Security Policy (the testbed) must also allow the beacon's script and its report. */
function allowBeacon(html) {
    return html.replace(/(<meta http-equiv="Content-Security-Policy" content=")([^"]*)(")/, (_, open, policy, close) => {
        const directives = policy.split(';').map((d) => d.trim()).filter(Boolean);
        const extend = (name, source) => {
            const i = directives.findIndex((d) => d.split(/\s+/)[0] === name);
            if (i === -1) throw new Error(`site-analytics: the page's policy has no ${name}`);
            if (!directives[i].split(/\s+/).includes(source)) directives[i] += ` ${source}`;
        };
        extend('script-src', BEACON_ORIGIN);
        extend('connect-src', REPORT_ORIGIN);
        return open + directives.join('; ') + close;
    });
}

function* pages(dir) {
    for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) yield* pages(p);
        else if (name.endsWith('.html')) yield p;
    }
}

let count = 0;
for (const file of pages(root)) {
    // Kernel chat keeps the visitor's own API key in the page's storage and
    // promises that only api.anthropic.com is reached: no outside script there.
    if (path.relative(root, file).split(path.sep)[0] === 'chat') continue;
    const html = readFileSync(file, 'utf8');
    if (html.includes(BEACON_SRC) || !html.includes('</head>')) continue;
    writeFileSync(file, allowBeacon(html).replace('</head>', `${tag}\n</head>`));
    count++;
}
console.log(`site-analytics: counter added to ${count} pages.`);
