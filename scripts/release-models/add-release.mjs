// Save the release models of a published kernel release:
//   node scripts/release-models/add-release.mjs 0.2.1
// fetches @commonplace-technologies/kernel@<version> from npm into a
// scratch folder, installs its dependencies (and the three this repository
// tests with), and writes test-models/releases/<version>/ with make.mjs.
// Run it once after each release is published; commit the folder.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.argv[2];
if (!/^\d+\.\d+\.\d+$/.test(version ?? '')) throw new Error('usage: add-release.mjs <version>, such as 0.2.1');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const scratch = mkdtempSync(join(tmpdir(), 'release-models-'));
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
try {
    run('npm', ['pack', '--silent', `@commonplace-technologies/kernel@${version}`], scratch);
    const tgz = readdirSync(scratch).find((f) => f.endsWith('.tgz'));
    run('tar', ['xzf', tgz], scratch);
    const pkg = JSON.parse(readFileSync(join(scratch, 'package', 'package.json'), 'utf8'));
    const three = JSON.parse(readFileSync(join(root, 'node_modules/three/package.json'), 'utf8')).version;
    writeFileSync(join(scratch, 'package.json'), '{"private":true}\n');
    const deps = Object.entries(pkg.dependencies ?? {}).map(([n, v]) => `${n}@${v}`);
    run('npm', ['install', '--silent', '--no-audit', '--no-fund', `three@${three}`, ...deps], scratch);
    process.stdout.write(run('node', [join(root, 'scripts/release-models/make.mjs'), join(scratch, 'package'), join(root, 'test-models/releases', version)], scratch));
} finally {
    rmSync(scratch, { recursive: true, force: true });
}
