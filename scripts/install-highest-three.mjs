#!/usr/bin/env node
// Installs, without saving, the highest three the kernel's peer range
// allows, with the newest @types/three of that minor release. CI runs the
// checks and the tests once on the lock file's three (the lowest the range
// allows) and once after this, so the kernel is tested at both ends of the
// range it promises.
//
//   node scripts/install-highest-three.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npm = (args, opts = {}) => execFileSync('npm', args, { cwd: ROOT, encoding: 'utf8', ...opts });
const versions = (spec) => {
    const out = JSON.parse(npm(['view', spec, 'version', '--json']));
    return Array.isArray(out) ? out : [out];
};

const range = JSON.parse(readFileSync(join(ROOT, 'packages/kernel/package.json'), 'utf8')).peerDependencies.three;
const three = versions(`three@${range}`).at(-1);
const minor = three.split('.').slice(0, 2).join('.');
const types = versions(`@types/three@~${minor}.0`).at(-1);
if (!three || !types) throw new Error(`No three or @types/three for the range ${range}.`);

console.log(`three ${range}: installing three@${three} and @types/three@${types}`);
npm(['install', '--no-save', '--no-audit', '--no-fund', `three@${three}`, `@types/three@${types}`], { stdio: 'inherit' });
const installed = JSON.parse(readFileSync(join(ROOT, 'node_modules/three/package.json'), 'utf8')).version;
if (installed !== three) throw new Error(`Installed three ${installed}, not ${three}.`);
