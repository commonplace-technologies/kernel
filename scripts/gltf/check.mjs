// Independent check of the glTF files kernel-gltf writes, with the Khronos
// glTF validator (https://github.com/KhronosGroup/glTF-Validator, Apache-2.0),
// the reference checker of the glTF 2.0 specification, which shares no
// code with the kernel.
//
// `packages/kernel-gltf/src/gltfApi.test.ts`, run with GLTF_CHECK_DIR set,
// leaves each file it writes (NAME.glb). This validates every file and
// fails on any error or warning. The validator is not a dependency of the
// repository: the workflow installs it on its own, and GLTF_VALIDATOR_DIR
// names the folder it is installed in.
//
// Usage: GLTF_VALIDATOR_DIR=DIR node scripts/gltf/check.mjs FILES_DIR
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, resolve } from 'node:path';

const [dir] = process.argv.slice(2);
const from = process.env.GLTF_VALIDATOR_DIR;
if (!dir || !from) {
    console.error('Usage: GLTF_VALIDATOR_DIR=DIR node scripts/gltf/check.mjs FILES_DIR');
    process.exit(2);
}
const validator = createRequire(join(resolve(from), 'package.json'))('gltf-validator');
const files = readdirSync(dir).filter((f) => f.endsWith('.glb')).sort();
if (files.length === 0) {
    console.error(`gltf-check: no .glb files in ${dir}`);
    process.exit(1);
}
let bad = 0;
for (const f of files) {
    const report = await validator.validateBytes(new Uint8Array(readFileSync(join(dir, f))));
    const { numErrors, numWarnings } = report.issues;
    console.log(`gltf-check: ${f}: ${numErrors} errors, ${numWarnings} warnings (validator ${report.validatorVersion})`);
    for (const m of report.issues.messages) console.log(`  ${['error', 'warning', 'info', 'hint'][m.severity] ?? m.severity} ${m.code}: ${m.message} ${m.pointer ?? ''}`);
    if (numErrors > 0 || numWarnings > 0) bad++;
}
if (bad > 0) {
    console.error(`gltf-check: ${bad} of ${files.length} files have errors or warnings`);
    process.exit(1);
}
console.log(`gltf-check: all ${files.length} files valid`);
