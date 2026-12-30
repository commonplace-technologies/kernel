#!/usr/bin/env node
// Read what the push-depths check wrote (scripts/corpus/push-depths.ts,
// one JSON line a face and direction) and report it:
//
//   node scripts/corpus/push-depths-report.mjs <file or folder> … [--summary <file>] [--issues] [--max-new <n>] [--run-url <url>]
//
// A `jump` is a wrong answer: the volume changes by an amount that does
// not shrink as the step between two depths is halved, so some depth in
// that step gives the wrong solid. The summary (Markdown, to --summary or
// standard output) counts what was checked and lists every jump, with the
// command that repeats it. With --issues (GITHUB_REPOSITORY and GH_TOKEN
// set) each jump keeps one GitHub issue, found again by a marker in its
// body: a new jump opens one (at most --max-new a run, default 5), a
// jump seen again on an open issue adds the date to it, and one seen
// again on an issue closed as fixed reopens it. An issue closed as not
// planned stays closed.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const opt = (name) => { const k = argv.indexOf(name); return k < 0 ? undefined : argv.splice(k, 2)[1]; };
const summaryPath = opt('--summary');
const maxNew = Number(opt('--max-new') ?? 5);
const runUrl = opt('--run-url') ?? '';
const fileIssues = argv.includes('--issues') && (argv.splice(argv.indexOf('--issues'), 1), true);

/** Every line of every `.jsonl` file named, or found in a folder named. */
function readLines(paths) {
    const out = [];
    for (const p of paths) {
        if (statSync(p).isDirectory()) { out.push(...readLines(readdirSync(p).map((f) => join(p, f)).filter((f) => statSync(f).isDirectory() || f.endsWith('.jsonl')))); continue; }
        for (const line of readFileSync(p, 'utf8').split('\n')) {
            if (!line.trim()) continue;
            try { out.push(JSON.parse(line)); } catch { /* a line cut off when its process was stopped */ }
        }
    }
    return out;
}

const lines = readLines(argv);
const faces = lines.filter((l) => l.key && Array.isArray(l.pts));
const parts = new Map();
for (const l of lines) if (l.id) parts.set(`${l.suite}/${l.id}`, l);
const count = (status) => lines.filter((l) => l.status === status).length;

const jumps = [];
for (const l of faces) {
    for (const f of l.flags ?? []) if (f.kind === 'jump') jumps.push({ ...l, flag: f });
}
// One jump a face and direction: the first, which is the shallowest.
const byMarker = new Map();
for (const j of jumps) {
    const marker = markerOf(j);
    if (!byMarker.has(marker)) byMarker.set(marker, j);
}

function markerOf(j) {
    const solid = j.key.split('.')[0];
    const sign = j.key.endsWith('+') ? '+' : '-';
    return `${j.suite}/${j.id}/${solid}.${j.face ?? j.key.split('.')[1].slice(0, -1)}${sign}`;
}

/** The command that runs this face and direction again, alone. */
function repeatCommand(j) {
    const [solid] = j.key.split('.');
    const depths = j.pts.length - 1;
    const reach = Math.max(...j.pts.map((p) => Math.abs(p[0])));
    const face = j.face === undefined ? `PD_FACE=${j.key.slice(0, -1)}` : `PD_SOLIDS=${Number(solid) + 1} PD_FACE=${solid}.0 PD_FACE_INDEX=${j.face}`;
    return `CORPUS_ONLY=${j.id} ${face} PD_SIGN=${j.key.endsWith('+') ? 1 : -1} PD_DEPTHS=${depths} PD_T_MAX=${reach} `
        + `TSX_TSCONFIG_PATH=config/tsconfig.app.json node --import tsx scripts/corpus/push-depths.ts ${j.suite}`;
}

const fmt = (x) => (typeof x === 'number' ? x.toPrecision(6) : String(x));

function depthTable(j) {
    const rows = j.pts.map((p) => `| ${fmt(Math.abs(p[0]))} | ${typeof p[1] === 'number' ? fmt(p[1]) : `refused: ${p[1]}`} |`);
    return ['| Depth | Volume |', '| --- | --- |', ...rows].join('\n');
}

function issueTitle(j) {
    const direction = j.key.endsWith('+') ? 'out' : 'in';
    return `Push ${direction} gives a volume that jumps: ${j.suite} ${j.id}, face ${j.face ?? j.key.slice(0, -1)}`;
}

function issueBody(j, marker) {
    const [solid] = j.key.split('.');
    const direction = j.key.endsWith('+') ? 'out (away from the solid)' : 'in (into the solid)';
    return [
        `Pushing one face of the ${j.suite} model \`${j.id}\` ${direction} gives volumes that cannot all be right.`,
        '',
        `The face is number ${j.face ?? '(see the key)'} of solid ${solid}, in the order \`faceIds()\` lists them, and it is ${j.curved ? 'curved' : 'flat'}. Lengths and volumes are in the model's units (meters for STEP and STL).`,
        '',
        'As a face is pushed deeper, the volume changes by the area of the moved face times the depth. It can bend where the face meets something, but it cannot jump: a step between two depths, halved again and again, must change the volume less each time. Here it does not.',
        '',
        `Between depths ${fmt(Math.abs(j.flag.from))} and ${fmt(Math.abs(j.flag.to))} the volume changes by a step that keeps its size when halved:`,
        '',
        `> ${j.flag.detail}`,
        '',
        'The volumes at each depth:',
        '',
        depthTable(j),
        '',
        'To run it again from a checkout with the corpus models fetched:',
        '',
        '```sh',
        repeatCommand(j),
        '```',
        '',
        `Found by the push-depths check${runUrl ? ` in ${runUrl}` : ''}.`,
        '',
        `<!-- push-depths: ${marker} -->`,
    ].join('\n');
}

function gh(args, input) {
    return execFileSync('gh', args, { encoding: 'utf-8', input, stdio: ['pipe', 'pipe', 'inherit'] });
}
function ghJSON(path, method = 'GET', fields) {
    const args = ['api', '-X', method, path];
    if (fields) args.push('--input', '-');
    const out = gh(args, fields ? JSON.stringify(fields) : undefined);
    return out.trim() ? JSON.parse(out) : null;
}

function existingIssues(repo) {
    const byMarker = new Map();
    for (let page = 1; ; page++) {
        const items = ghJSON(`repos/${repo}/issues?labels=push-depths&state=all&per_page=100&page=${page}`);
        for (const it of items) {
            if (it.pull_request) continue;
            for (const m of (it.body ?? '').matchAll(/<!-- push-depths: (\S+) -->/g)) byMarker.set(m[1], it);
        }
        if (items.length < 100) break;
    }
    return byMarker;
}

function syncIssues() {
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('push-depths-report --issues: GITHUB_REPOSITORY is not set');
    try { ghJSON(`repos/${repo}/labels`, 'POST', { name: 'push-depths', color: '5319E7', description: 'A wrong push volume the push-depths check found' }); } catch { /* exists */ }
    const issues = existingIssues(repo);
    const today = new Date().toISOString().slice(0, 10);
    const result = { opened: [], seen: [], reopened: [], waiting: [] };
    for (const [marker, j] of byMarker) {
        const issue = issues.get(marker);
        if (!issue) {
            if (result.opened.length >= maxNew) { result.waiting.push(marker); continue; }
            const made = ghJSON(`repos/${repo}/issues`, 'POST', { title: issueTitle(j), body: issueBody(j, marker), labels: ['bug', 'hunt:wrong-result', 'push-depths'] });
            result.opened.push({ marker, url: made.html_url });
            continue;
        }
        if (issue.state === 'closed' && issue.state_reason === 'not_planned') continue;
        const seen = `Seen again ${today}${runUrl ? ` in ${runUrl}` : ''}.`;
        if (issue.state === 'closed') {
            ghJSON(`repos/${repo}/issues/${issue.number}/comments`, 'POST', { body: `This came back after the issue was closed. ${seen}\n\n${depthTable(j)}` });
            ghJSON(`repos/${repo}/issues/${issue.number}`, 'PATCH', { state: 'open' });
            result.reopened.push({ marker, url: issue.html_url });
        } else {
            const body = (issue.body ?? '').replace(/\n*<!-- push-depths-seen -->[\s\S]*$/, '').replace(/(<!-- push-depths: \S+ -->)\s*$/, `$1\n\n<!-- push-depths-seen -->\n${seen}`);
            if (body !== issue.body) ghJSON(`repos/${repo}/issues/${issue.number}`, 'PATCH', { body });
            result.seen.push({ marker, url: issue.html_url });
        }
    }
    return result;
}

const synced = fileIssues ? syncIssues() : null;

const bySuite = new Map();
for (const l of faces) {
    const s = bySuite.get(l.suite) ?? { parts: new Set(), faces: 0, ms: 0 };
    s.parts.add(l.id); s.faces++; s.ms += l.ms ?? 0;
    bySuite.set(l.suite, s);
}
const summary = [
    '## Push depths',
    '',
    `${faces.length} faces and directions on ${parts.size} parts; ${byMarker.size} jump${byMarker.size === 1 ? '' : 's'}. `
        + `Parts stopped for time or memory: ${count('stopped')}; cut short by their own budget: ${count('out-of-time')}; threw: ${count('threw')}; models missing: ${count('missing')}.`,
    '',
    '| Suite | Parts | Faces × directions | CPU minutes |',
    '| --- | ---: | ---: | ---: |',
    ...[...bySuite].map(([suite, s]) => `| ${suite} | ${s.parts.size} | ${s.faces} | ${(s.ms / 60000).toFixed(1)} |`),
    '',
    ...(byMarker.size ? ['### Jumps', '', ...[...byMarker].map(([marker, j]) => `- \`${marker}\`: ${j.flag.detail}\n  \`${repeatCommand(j)}\``), ''] : []),
    ...(synced ? [
        '### Issues', '',
        ...synced.opened.map((x) => `- opened ${x.url} (\`${x.marker}\`)`),
        ...synced.reopened.map((x) => `- reopened ${x.url} (\`${x.marker}\`)`),
        ...synced.seen.map((x) => `- seen again ${x.url} (\`${x.marker}\`)`),
        ...(synced.waiting.length ? [`- waiting for a later run (more than ${maxNew} new): ${synced.waiting.map((m) => `\`${m}\``).join(', ')}`] : []),
        '',
    ] : []),
].join('\n');

if (summaryPath) writeFileSync(summaryPath, summary); else process.stdout.write(summary);
