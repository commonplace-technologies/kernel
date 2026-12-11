#!/usr/bin/env node
// Lists what has merged on main since the last release tag, one line per
// pull request, as the raw material for a release's notes (docs/RELEASING.md).
// It reads git only; fetch tags first (`git fetch --tags`).
//
//   node scripts/release-changes.mjs            since the newest v* tag
//   node scripts/release-changes.mjs v0.1.3     since a given tag
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

const since =
    process.argv[2] ??
    git('tag', '--list', 'v*', '--sort=-v:refname').split('\n').find(Boolean);
if (!since) {
    console.error('No v* tag found: fetch tags with `git fetch --tags`.');
    process.exit(1);
}

const lines = git('log', '--format=%s', `${since}..HEAD`).split('\n').filter(Boolean);
const version = JSON.parse(git('show', 'HEAD:package.json')).version;
console.log(`${lines.length} changes since ${since} (package.json says ${version}):\n`);
for (const line of lines) console.log(`- ${line}`);
