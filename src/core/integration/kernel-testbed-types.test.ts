// Every testbed preset type-checks as the editor checks it: JavaScript
// against the kernel's declarations (scripts/testbed-types.mjs) and the
// testbed's globals, with the editor's compiler options. A preset the
// editor would underline in red fails here.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { beforeAll, describe, expect, it } from 'vitest';
import { EXAMPLES } from '../../../examples/kernel/testbed/examples';
import { GLOBALS_PATH, SCRIPT_COMPILER_OPTIONS, TYPES_ROOT } from '../../../examples/kernel/testbed/script-options';

const ROOT = path.resolve(__dirname, '../../..');
const TESTBED = path.join(ROOT, 'examples/kernel/testbed');
const LIB_DIR = path.dirname(require.resolve('typescript/lib/lib.d.ts'));
const virtual = (uri: string): string => uri.replace(/^file:\/\//, '');

let files: Map<string, string>;

// The declaration build takes about 80 s on a quiet machine; a hosted runner running this suite four
// tests at a time took past 180 s (main, 2026-12-12), so the hook has room for three times that.
beforeAll(() => {
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/testbed-types.mjs')], { cwd: ROOT, stdio: 'pipe' });
    const types = JSON.parse(readFileSync(path.join(TESTBED, 'generated/kernel-types.json'), 'utf8')) as { files: Record<string, string> };
    files = new Map(Object.entries(types.files).map(([p, text]) => [virtual(`${TYPES_ROOT}${p}`), text]));
    files.set(virtual(GLOBALS_PATH), readFileSync(path.join(TESTBED, 'globals.d.ts.txt'), 'utf8'));
}, 600_000);

/** The script's own diagnostics, as `line: message`. */
function check(source: string): string[] {
    const options = { ...SCRIPT_COMPILER_OPTIONS, lib: [...SCRIPT_COMPILER_OPTIONS.lib], types: [] } as unknown as ts.CompilerOptions;
    const all = new Map(files);
    all.set('/script.js', source);
    const host = ts.createCompilerHost(options);
    const onDisk = (f: string): boolean => f.startsWith(LIB_DIR) && existsSync(f);
    host.getCurrentDirectory = () => '/';
    host.fileExists = (f) => all.has(f) || onDisk(f);
    host.readFile = (f) => all.get(f) ?? (onDisk(f) ? readFileSync(f, 'utf8') : undefined);
    host.directoryExists = (d) => d.startsWith(LIB_DIR) || [...all.keys()].some((k) => k.startsWith(d.endsWith('/') ? d : `${d}/`));
    const fromDisk = host.getSourceFile.bind(host);
    host.getSourceFile = (f, language) => (all.has(f) ? ts.createSourceFile(f, all.get(f)!, language) : fromDisk(f, language));
    const program = ts.createProgram(['/script.js', virtual(GLOBALS_PATH)], options, host);
    return ts.getPreEmitDiagnostics(program)
        .filter((d) => d.file?.fileName === '/script.js')
        .map((d) => `${d.file!.getLineAndCharacterOfPosition(d.start ?? 0).line + 1}: ${ts.flattenDiagnosticMessageText(d.messageText, ' ')}`);
}

describe('kernel testbed presets type-check', () => {
    for (const example of EXAMPLES) {
        it(`${example.id} has no type errors`, () => {
            expect(check(example.source)).toEqual([]);
        });
    }

    it('marks a misspelt verb and a page global the worker does not have', () => {
        const problems = check('await kernel.unfoldd();\ndocument.title;');
        expect(problems.some((p) => p.startsWith('1:') && /unfoldd/.test(p))).toBe(true);
        expect(problems.some((p) => p.startsWith('2:') && /document/.test(p))).toBe(true);
    });
});
