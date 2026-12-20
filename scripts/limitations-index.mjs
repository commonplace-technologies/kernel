#!/usr/bin/env node
// Known Limitations index — generated from docs/limitations/{live,retired}/*.md.
//
// One file per limitation and one regression file per limitation
// (packages/kernel/src/core/half-edge/limitations/), so two PRs that add or retire different
// limitations never edit the same lines. Nothing hand-maintains a list of
// them: this script prints the index on demand. The one exception is the
// plain-language list at the top of docs/limitations/README.md, for readers
// who are not fixing the kernel; check 6 holds it to the live entries.
//
//   node scripts/limitations-index.mjs           # print the index (markdown)
//   node scripts/limitations-index.mjs --check   # validate; exit 1 on any problem
//
// --check (run by `npm run check:docs`) fails when:
//   1. a limitation file has no `# Title` first line or no first paragraph;
//   2. a live limitation names no regression under
//      packages/kernel/src/core/half-edge/limitations/ that exists (a test file with the same
//      slug as the limitation also counts);
//   3. any tracked markdown file, or a regression file's
//      `// Regression for docs/limitations/...` header, names a
//      docs/limitations/{live,retired}/*.md or a
//      packages/kernel/src/core/half-edge/limitations/*.test.ts path that does not exist
//      (a limitation moved from live/ to retired/, a test file renamed);
//   4. src/core/half-edge/KnownLimitations.test.ts exists again (the
//      regressions live one per file now);
//   5. one limitation is in both live/ and retired/ (a retirement that
//      copied the file instead of moving it);
//   6. docs/limitations/README.md's plain-language list ("What does not
//      work yet") does not link every live entry, or links a retired one.

import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = 'docs/limitations';
const TESTS = 'packages/kernel/src/core/half-edge/limitations';
const check = process.argv.includes('--check');
const problems = [];

const STATUS_MAX = 160;
const truncate = (s, n = STATUS_MAX) => (s.length <= n ? s : s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…');
// Plain text for a one-line status: drop markdown emphasis and links.
const plain = (s) =>
  s
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\*\*|__/g, '')
    .replace(/(^|[^*])\*([^*]+)\*/g, '$1$2')
    .replace(/\s+/g, ' ')
    .trim();

function readEntry(kind, file) {
  const rel = `${DOCS}/${kind}/${file}`;
  const text = readFileSync(join(repoRoot, rel), 'utf8');
  const lines = text.split('\n');
  const titleMatch = /^# (.+)$/.exec(lines[0] ?? '');
  if (!titleMatch) problems.push(`${rel}: first line must be "# Title"`);
  const body = lines.slice(1).join('\n').trim();
  const para = body.split(/\n\s*\n/)[0]?.trim() ?? '';
  if (!para) problems.push(`${rel}: no first paragraph after the title`);
  const title = titleMatch ? titleMatch[1].trim() : file;
  return { kind, file, rel, slug: file.replace(/\.md$/, ''), title, para, text };
}

// The paragraph after its bold lead-in (`**Title** — …` or `**Title.** …`).
function afterLead(para) {
  const m = /^\*\*[\s\S]+?\*\*\s*(?:[—–-]\s*)?/.exec(para);
  return m ? para.slice(m[0].length) : para;
}

function statusOf(e) {
  const rest = afterLead(e.para);
  if (e.kind === 'retired') {
    // The italic status the entry opens with (`*fixed 2026-10-04, …*`), else
    // the first "retired / fixed / closed … YYYY-MM-DD" phrase.
    const italic = /^\*([^*]+)\*/.exec(rest);
    if (italic && /\d{4}-\d{2}-\d{2}/.test(italic[1])) return truncate(plain(italic[1]));
    const phrase = /\b(?:retired|fixed|closed|resolved)\b[^.;*]*?\d{4}-\d{2}-\d{2}[^.;*]*/i.exec(e.para);
    return phrase ? truncate(plain(phrase[0])) : 'retired';
  }
  const sentence = plain(rest).split(/(?<=[.!?])\s+(?=[A-Z(`])/)[0] ?? '';
  return truncate(sentence);
}

const dateOf = (s) => (/(\d{4}-\d{2}-\d{2})/.exec(s) ?? [, ''])[1];

const entries = { live: [], retired: [] };
for (const kind of ['live', 'retired']) {
  const dir = join(repoRoot, DOCS, kind);
  for (const f of readdirSync(dir).filter((f) => f.endsWith('.md')).sort()) {
    const e = readEntry(kind, f);
    e.status = statusOf(e);
    entries[kind].push(e);
  }
}

if (check) {
  const testFiles = new Set(
    existsSync(join(repoRoot, TESTS)) ? readdirSync(join(repoRoot, TESTS)).filter((f) => f.endsWith('.test.ts')) : [],
  );
  const testRefRe = /packages\/kernel\/src\/core\/half-edge\/limitations\/([A-Za-z0-9._-]+\.test\.ts)/g;
  const docRefRe = /docs\/limitations\/(live|retired)\/([A-Za-z0-9._-]+\.md)/g;
  const relDocRefRe = /\]\((?:\.\.\/)*(live|retired)\/([A-Za-z0-9._-]+\.md)\)/g;

  // 2. every live limitation names an existing regression.
  for (const e of entries.live) {
    const named = [...e.text.matchAll(testRefRe)].map((m) => m[1]);
    const ok = named.some((f) => testFiles.has(f)) || testFiles.has(`${e.slug}.test.ts`);
    if (!ok) problems.push(`${e.rel}: names no regression under ${TESTS}/ (add \`${TESTS}/<file>.test.ts > "…"\`)`);
  }

  // 3. references to limitation docs / regression files resolve.
  const tracked = execSync('git ls-files -- "*.md"', { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter(Boolean);
  const scan = (rel, text) => {
    text.split('\n').forEach((line, i) => {
      if (line.includes('check-docs-ignore')) return;
      for (const m of line.matchAll(testRefRe)) {
        if (!existsSync(join(repoRoot, TESTS, m[1]))) problems.push(`${rel}:${i + 1}: ${TESTS}/${m[1]} does not exist`);
      }
      for (const m of line.matchAll(docRefRe)) {
        if (!existsSync(join(repoRoot, DOCS, m[1], m[2]))) problems.push(`${rel}:${i + 1}: ${DOCS}/${m[1]}/${m[2]} does not exist (moved?)`);
      }
    });
  };
  for (const rel of tracked) {
    if (!existsSync(join(repoRoot, rel))) continue;
    scan(rel, readFileSync(join(repoRoot, rel), 'utf8'));
  }
  for (const f of testFiles) {
    const rel = `${TESTS}/${f}`;
    const head = readFileSync(join(repoRoot, rel), 'utf8').split('\n', 3).join('\n');
    scan(rel, head);
  }
  // Relative links inside docs/limitations/README.md (e.g. a link to an entry under `live/`).
  const readme = `${DOCS}/README.md`;
  if (existsSync(join(repoRoot, readme))) {
    for (const m of readFileSync(join(repoRoot, readme), 'utf8').matchAll(relDocRefRe)) {
      if (!existsSync(join(repoRoot, DOCS, m[1], m[2]))) problems.push(`${readme}: ${m[1]}/${m[2]} does not exist`);
    }
  }

  // 5. a limitation is live or retired, not both.
  const retiredFiles = new Set(entries.retired.map((e) => e.file));
  for (const e of entries.live) {
    if (retiredFiles.has(e.file)) problems.push(`${e.rel}: also in ${DOCS}/retired/ (git rm the live copy)`);
  }

  // 6. the README's plain-language list links every live entry and no other.
  if (existsSync(join(repoRoot, readme))) {
    const text = readFileSync(join(repoRoot, readme), 'utf8');
    const section = /## What does not work yet\n([\s\S]*?)\n## /.exec(text)?.[1] ?? '';
    if (!section) problems.push(`${readme}: no "## What does not work yet" section`);
    const listed = new Set([...section.matchAll(/\]\(live\/([A-Za-z0-9._-]+\.md)\)/g)].map((m) => m[1]));
    for (const e of entries.live) {
      if (!listed.has(e.file)) problems.push(`${readme}: "What does not work yet" does not list live/${e.file} (add a plain-language line for it)`);
    }
    const liveFiles = new Set(entries.live.map((e) => e.file));
    for (const f of listed) {
      if (!liveFiles.has(f)) problems.push(`${readme}: "What does not work yet" lists live/${f}, which is not live (retired? remove its line)`);
    }
  }

  // 4. the old single file stays gone.
  if (existsSync(join(repoRoot, 'src/core/half-edge/KnownLimitations.test.ts'))) {
    problems.push(
      'src/core/half-edge/KnownLimitations.test.ts exists: move each describe block into its own file under ' +
        `${TESTS}/ (shared helpers in shared.testutil.ts)`,
    );
  }

  if (problems.length) {
    console.error(`\nlimitations: FAIL — ${problems.length} issue(s):`);
    for (const p of problems) console.error(`  ${p}`);
    process.exit(1);
  }
  console.log(
    `limitations: OK — ${entries.live.length} live, ${entries.retired.length} retired, ${testFiles.size} regression files.`,
  );
  process.exit(0);
}

const line = (e) => `- [${e.title}](${DOCS}/${e.kind}/${e.file})${e.status ? ` — ${e.status}` : ''}`;
const retired = [...entries.retired].sort((a, b) => dateOf(b.status).localeCompare(dateOf(a.status)) || a.file.localeCompare(b.file));
const out = [
  '# Known Limitations',
  '',
  `Generated by \`npm run limitations\` from \`${DOCS}/\`. Regressions: \`${TESTS}/\`.`,
  '',
  `## Live (${entries.live.length})`,
  '',
  ...entries.live.map(line),
  '',
  `## Retired (${entries.retired.length})`,
  '',
  ...retired.map(line),
  '',
];
if (problems.length) {
  out.push('<!-- malformed entries — run with --check -->');
  for (const p of problems) out.push(`<!-- ${p} -->`);
}
process.stdout.write(out.join('\n'));
